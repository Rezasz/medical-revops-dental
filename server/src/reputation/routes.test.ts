import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import { REVIEW_REPLY_APPROVAL_SEED } from '../exceptions/approvals.js';
import { getCheck } from '../exceptions/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createReviewsModule } from '../mocks/reviews/module.js';
import type { ReputationSummary, ReviewView } from '../contracts.js';
import { seedWorkflows } from '../workflows/store.js';
import { REGENERATE_PER_MINUTE, resetRegenerateLimitForTests } from './sync.js';

const T0 = '2026-11-10T17:00:00.000Z';
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
const apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
  resetRegenerateLimitForTests();
});

async function rig(opts: { connector?: boolean } = {}) {
  restore = freezeClock(T0);
  const mocks = await startMocks({ modules: [dentrixModule, createReviewsModule({ pollMs: 60_000 })] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_REVIEWS_TOKEN: opts.connector === false ? undefined : mocks.token('reviews') });
  const t = await buildTestApp({ env });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  t.deps.connectors.reload();
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(t.db, 'atlantic', [REVIEW_REPLY_APPROVAL_SEED]);
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'POST', url: string, who: keyof typeof cookies = 'staff', payload?: unknown) =>
    t.app.inject({ method, url, headers: { cookie: cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { t, mocks, call, staff };
}

describe('the reputation routes', () => {
  it('Sync now, the list with its filters and cursor, and the summary', async () => {
    const r = await rig();
    expect((await r.call('POST', '/api/reviews/sync', 'staff')).statusCode).toBe(403);
    const synced = await r.call('POST', '/api/reviews/sync', 'admin');
    expect([synced.statusCode, synced.json()]).toEqual([200, { ok: true }]);
    expect(r.t.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'review.sync'").pluck().get()).toBe(1);

    const first = (await r.call('GET', '/api/reviews?limit=50')).json() as { reviews: ReviewView[]; next: string };
    expect(first.reviews).toHaveLength(50);
    const second = (await r.call('GET', `/api/reviews?limit=50&cursor=${first.next}`)).json() as { reviews: ReviewView[] };
    expect(second.reviews[0]!.posted_at <= first.reviews[49]!.posted_at).toBe(true);
    expect(new Set([...first.reviews, ...second.reviews].map((v) => v.id)).size).toBe(100);
    const low = (await r.call('GET', '/api/reviews?filter=low&limit=100')).json() as { reviews: ReviewView[] };
    expect(low.reviews.every((v) => v.rating <= 3 && v.low_rating)).toBe(true);
    const needs = (await r.call('GET', '/api/reviews?filter=needs_reply&platform=google&limit=100')).json() as { reviews: ReviewView[] };
    expect(needs.reviews.every((v) => v.reply === null && v.platform === 'google')).toBe(true);
    expect(needs.reviews[0]).toMatchObject({ state: 'drafted', platform_name: 'Google', follow_up_id: null, linked: false });
    for (const bad of ['?filter=nope', '?platform=myspace', '?cursor=abc', '?limit=0', '?other=1']) {
      const res = await r.call('GET', `/api/reviews${bad}`);
      expect(res.statusCode, bad).toBe(400);
    }

    const summary = (await r.call('GET', '/api/reviews/summary', 'owner')).json() as ReputationSummary;
    expect(summary).toMatchObject({ connector: true, average: 4.8, total: 799 });
    expect(summary.platforms).toHaveLength(4);
    expect(summary.needs_reply).toBe(r.t.db.prepare('SELECT COUNT(*) FROM reviews WHERE reply_body IS NULL').pluck().get());
  });

  it('the check answers hits by rule with labels; Regenerate replaces the draft and stops at its limits', async () => {
    const r = await rig();
    await r.call('POST', '/api/reviews/sync', 'admin');
    const check = await r.call('POST', '/api/reviews/check', 'owner', { text: 'Odo will fix your crown for $90.', greet_name: 'Jen' });
    expect(check.json()).toEqual({
      hits: expect.arrayContaining([
        { key: 'treatment', label: 'Mentions treatment', match: 'crown' },
        { key: 'staff_name', label: 'Names a staff member', match: 'odo' },
        expect.objectContaining({ key: 'amount', label: 'Mentions a price' }),
      ]),
    });
    expect((await r.call('POST', '/api/reviews/check', 'staff', { text: "We'd love to hear more." })).json()).toEqual({ hits: [] });
    expect((await r.call('POST', '/api/reviews/check', 'staff', { text: 5 })).statusCode).toBe(400);

    const id = r.t.db.prepare("SELECT id FROM reviews WHERE reply_body IS NULL AND draft_body IS NOT NULL ORDER BY posted_at DESC LIMIT 1").pluck().get() as number;
    r.t.deps.chatModel.complete = async () => ({ content: 'Thank you for sharing this with us.', tool_calls: [] });
    for (let i = 0; i < 5; i++) {
      const res = await r.call('POST', `/api/reviews/${id}/regenerate`, 'owner');
      expect(res.statusCode).toBe(200);
      expect((res.json() as { review: ReviewView }).review.draft).toMatchObject({ body: 'Thank you for sharing this with us.', source: 'model' });
    }
    const item = getCheck(r.t.db, 'review_reply_approval', `review_reply:${id}`)!;
    expect(item.data.preview).toContainEqual({ label: 'Draft reply', value: 'Thank you for sharing this with us.' });
    const sixth = await r.call('POST', `/api/reviews/${id}/regenerate`);
    expect([sixth.statusCode, sixth.json()]).toEqual([429, { error: 'regenerate_limit' }]);

    // 30 a minute across the install.
    const others = r.t.db.prepare('SELECT id FROM reviews WHERE reply_body IS NULL AND id != ? LIMIT 30').pluck().all(id) as number[];
    let limited = 0;
    for (const other of others) if ((await r.call('POST', `/api/reviews/${other}/regenerate`)).statusCode === 429) limited += 1;
    expect(limited).toBe(5 + others.length - REGENERATE_PER_MINUTE);
    expect((await r.call('POST', `/api/reviews/${others.at(-1)}/regenerate`)).json()).toEqual({ error: 'rate_limited' });
  });

  it('dismiss, suggestions and follow-up are staff only; a replied review is not regenerated', async () => {
    const r = await rig();
    await r.call('POST', '/api/reviews/sync', 'admin');
    const id = r.t.db.prepare('SELECT id FROM reviews WHERE reply_body IS NULL ORDER BY posted_at DESC LIMIT 1').pluck().get() as number;
    for (const path of ['dismiss', 'suggestions', 'follow-up']) {
      expect((await r.call('POST', `/api/reviews/${id}/${path}`, 'owner', { patient_id: null })).statusCode, path).toBe(403);
    }
    const suggestions = await r.call('POST', `/api/reviews/${id}/suggestions`);
    expect(suggestions.statusCode).toBe(200);
    expect(Array.isArray((suggestions.json() as { suggestions: unknown[] }).suggestions)).toBe(true);
    const follow = await r.call('POST', `/api/reviews/${id}/follow-up`, 'staff', { patient_id: null });
    expect(follow.statusCode).toBe(200);
    const conv = (follow.json() as { conversation_id: number }).conversation_id;
    expect((await r.call('POST', `/api/reviews/${id}/follow-up`, 'staff', { patient_id: 'p_nobody' })).json()).toEqual({ error: 'unknown_patient' });
    const dismissed = await r.call('POST', `/api/reviews/${id}/dismiss`);
    expect((dismissed.json() as { review: ReviewView }).review).toMatchObject({ state: 'dismissed', follow_up_id: conv });
    expect(getCheck(r.t.db, 'review_reply_approval', `review_reply:${id}`)?.state).not.toBe('pending');

    const replied = r.t.db.prepare('SELECT id FROM reviews WHERE reply_body IS NOT NULL LIMIT 1').pluck().get() as number;
    expect((await r.call('POST', `/api/reviews/${replied}/regenerate`)).json()).toEqual({ error: 'already_replied' });
    expect((await r.call('POST', `/api/reviews/${replied}/reply`, 'staff', { body: 'Thanks!', client_ref: 'w1' })).json()).toEqual({ error: 'already_replied' });
  });

  it('with no reviews connector, Sync now is refused and the summary says so', async () => {
    const r = await rig({ connector: false });
    expect((await r.call('POST', '/api/reviews/sync', 'owner')).json()).toEqual({ error: 'no_connector' });
    expect((await r.call('GET', '/api/reviews/summary')).json()).toMatchObject({ connector: false, average: null, total: 0 });
    expect((await r.call('GET', '/api/reviews')).json()).toEqual({ reviews: [], next: null });
  });
});
