import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../../integrations/contracts/mockProvider.js';
import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import { REVIEW_TOOLS, ReviewsWebhookEvent } from '../../integrations/contracts/reviews.js';
import { realNowMs, setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listReviewsOutbox } from '../messaging/outbox.js';
import { createReviewsModule, NotConnectedError, REVIEW_KIND, simulateReview } from './module.js';
import type { MockReview } from './generate.js';

const TODAY = '2026-11-10';
const NOW = Date.parse(`${TODAY}T10:00:00-07:00`);

type Tools = typeof REVIEW_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

const running: RunningMocks[] = [];
const clients: Client[] = [];
const servers: Server[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
  for (const s of servers.splice(0)) await new Promise((resolve) => s.close(resolve));
});

async function boot(env: Record<string, string> = {}) {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: [dentrixModule, createReviewsModule({ pollMs: 20, retryDelaysMs: [20] })], env });
  running.push(m);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/reviews`), { requestInit: { headers: { authorization: `Bearer ${m.token('reviews')}` } } }));
  clients.push(client);
  const call = async <N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N>> => {
    const res = await client.callTool({ name, arguments: args as Record<string, unknown> });
    if (res.isError) throw new Error(JSON.stringify(res.structuredContent));
    return REVIEW_TOOLS[name].output.parse(res.structuredContent) as Out<N>;
  };
  return { m, call, reviews: () => m.store.list<MockReview>(REVIEW_KIND) };
}

describe('the mock review platforms', () => {
  it('seeds 799 reviews on four connected platforms at their own ratings', async () => {
    const { call, reviews, m } = await boot();
    const { platforms } = await call('list_platforms', {});
    expect(platforms.filter((p) => p.connected).map((p) => [p.key, p.review_count, p.rating])).toEqual([
      ['facebook', 140, 4.8],
      ['google', 520, 4.9],
      ['healthgrades', 51, 4.7],
      ['yelp', 88, 4.4],
    ]);
    expect(platforms.filter((p) => !p.connected).map((p) => p.review_count)).toEqual([0, 0, 0, 0, 0]);
    const all = reviews();
    expect(all).toHaveLength(799);
    for (const r of all) expect(r.author, r.id).toMatch(/^\p{L}+ \p{L}\.$/u);

    // The 3 of the last 3 days have no reply, and one is 2★; 95% of the rest carry one, and every unreplied one is over 30 days old.
    const cut3 = Date.parse(`${addDays(TODAY, -3)}T00:00:00-07:00`);
    const recent = all.filter((r) => Date.parse(r.posted_at) >= cut3);
    expect(recent.map((r) => [r.rating, r.reply])).toEqual(expect.arrayContaining([[2, null]]));
    expect(recent.every((r) => r.reply === null)).toBe(true);
    expect(recent).toHaveLength(3);
    const older = all.filter((r) => Date.parse(r.posted_at) < cut3);
    const replied = older.filter((r) => r.reply !== null).length / older.length;
    expect(replied).toBeGreaterThan(0.93);
    expect(replied).toBeLessThan(0.97);
    const cut30 = Date.parse(`${addDays(TODAY, -30)}T00:00:00-07:00`);
    expect(older.filter((r) => r.reply === null && Date.parse(r.posted_at) >= cut30)).toEqual([]);

    // Over the last 90 days, about one in three is named after an adult patient with a completed visit in the 14 days before.
    const patients = m.store.list<Patient>('patient');
    const visits = m.store.list<Appointment>('appointment').filter((a) => a.status === 'completed');
    const cut90 = Date.parse(`${addDays(TODAY, -90)}T00:00:00-07:00`);
    const last90 = all.filter((r) => Date.parse(r.posted_at) >= cut90);
    const named = last90.filter((r) => {
      const day = new Date(Date.parse(r.posted_at) - 7 * 3_600_000).toISOString().slice(0, 10);
      return patients.some(
        (p) => `${p.first_name} ${p.last_name.charAt(0)}.` === r.author && visits.some((v) => v.patient_id === p.id && v.date <= day && v.date >= addDays(day, -14)),
      );
    });
    expect(named.length / last90.length).toBeGreaterThan(0.25);
    expect(named.length / last90.length).toBeLessThan(0.45);
    // The same seed and date give the same reviews.
    const again = await boot();
    expect(again.reviews().map((r) => [r.id, r.author, r.rating, r.posted_at])).toEqual(all.map((r) => [r.id, r.author, r.rating, r.posted_at]));
  });

  it('list_reviews pages by sequence over connected platforms only, and a connect lists its reviews', async () => {
    const { call, m } = await boot();
    const seen = new Map<string, number>();
    let since = 0;
    for (let page = 0; page < 10; page++) {
      const res = await call('list_reviews', { since_seq: since, limit: 200 });
      for (const r of res.reviews) seen.set(r.id, r.seq);
      if (res.reviews.length === 0) break;
      expect(res.next_seq).toBeGreaterThan(since);
      since = res.next_seq;
    }
    expect(seen.size).toBe(799);
    expect((await call('list_reviews', { since_seq: since })).reviews).toEqual([]);

    // A review on a platform that is not connected is never listed; connecting it lists its reviews after the cursor.
    m.store.put<MockReview>(REVIEW_KIND, 'rv_zoc1', { id: 'rv_zoc1', platform: 'zocdoc', author: 'Pell T.', rating: 5, body: 'Great.', posted_at: new Date(NOW).toISOString(), reply: null });
    expect((await call('list_reviews', { since_seq: since })).reviews).toEqual([]);
    expect((await call('connect_platform', { platform: 'zocdoc' })).platform).toMatchObject({ key: 'zocdoc', connected: true, review_count: 1, rating: 5 });
    expect((await call('list_reviews', { since_seq: since })).reviews.map((r) => r.id)).toEqual(['rv_zoc1']);
    expect((await call('disconnect_platform', { platform: 'zocdoc' })).platform.connected).toBe(false);
  });

  it('post_reply stores the reply once per idempotency key and refuses a second reply', async () => {
    const { call, reviews } = await boot();
    const target = reviews().find((r) => r.reply === null && r.platform === 'google') as MockReview;
    const first = await call('post_reply', { platform: 'google', review_id: target.id, body: 'Thank you!', idempotency_key: `reply:1` });
    expect(await call('post_reply', { platform: 'google', review_id: target.id, body: 'Thank you!', idempotency_key: `reply:1` })).toEqual(first);
    expect(reviews().find((r) => r.id === target.id)?.reply).toEqual({ body: 'Thank you!', at: first.posted_at });
    await expect(call('post_reply', { platform: 'google', review_id: target.id, body: 'Again', idempotency_key: 'reply:2' })).rejects.toThrow('conflict');
    await expect(call('post_reply', { platform: 'yelp', review_id: target.id, body: 'x', idempotency_key: 'reply:3' })).rejects.toThrow('not_found');
  });

  it('a new review queues a signed webhook with ids only to the connector webhook path', async () => {
    const got: { path: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];
    const app = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        got.push({ path: req.url ?? '', headers: req.headers, body });
        res.writeHead(200).end('{}');
      });
    });
    servers.push(app);
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/webhooks`;
    const { m } = await boot({ MOCKS_APP_WEBHOOK_BASE: base });

    expect(() => simulateReview(m.ctx, { platform: 'zocdoc', author: 'Pell T.', rating: 2, body: 'Long wait.' })).toThrow(NotConnectedError);
    const review = simulateReview(m.ctx, { platform: 'google', author: 'Pell T.', rating: 2, body: 'Wobblesnatch waited an hour.' });
    // The receiver records a hit before its 200 reaches the mock, and only that 200 makes the outbox read delivered,
    // so wait for both inside the one bound.
    const delivered = () => listReviewsOutbox(m.ctx).map((e) => e.state).join() === 'delivered';
    for (let i = 0; i < 200 && (got.length === 0 || !delivered()); i++) await new Promise((r) => setTimeout(r, 10));
    expect(got).toHaveLength(1);
    const hit = got[0]!;
    expect(hit.path).toBe('/webhooks/connectors/reviews/mock');
    const headers = { signature: String(hit.headers[MOCK_SIGNATURE_HEADER]), timestamp: String(hit.headers[MOCK_TIMESTAMP_HEADER]) };
    expect(verifyMockWebhook(m.ctx.secret('MOCK_REVIEWS_WEBHOOK_SECRET'), headers, hit.body, realNowMs())).toEqual({ ok: true });
    const event = ReviewsWebhookEvent.parse(JSON.parse(hit.body));
    expect(event).toMatchObject({ id: review.id, type: 'review.created', platform: 'google' });
    expect(Object.keys(JSON.parse(hit.body) as object).sort()).toEqual(['at', 'event_id', 'id', 'platform', 'type']);
    expect(hit.body).not.toContain('Pell');
    expect(hit.body).not.toContain('Wobblesnatch');
    expect(listReviewsOutbox(m.ctx).map((e) => e.state)).toEqual(['delivered']);
  });

  it('reset clears the reviews posted since boot and every reply', async () => {
    const { call, reviews, m } = await boot();
    const before = reviews();
    const target = before.find((r) => r.reply === null) as MockReview;
    simulateReview(m.ctx, { platform: 'yelp', author: 'Pell T.', rating: 5, body: 'Lovely.' });
    await call('post_reply', { platform: target.platform, review_id: target.id, body: 'Thank you!', idempotency_key: 'reply:9' });
    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(reviews()).toEqual(before);
  });
});
