import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../../integrations/contracts/mockProvider.js';
import { SOCIAL_TOOLS, SocialWebhookEvent } from '../../integrations/contracts/social.js';
import { realNowMs, setClockForTests } from '../../lib/clock.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listSocialOutbox } from '../messaging/outbox.js';
import { createSocialModule, simulateComment, simulateMessage, SOCIAL_KINDS } from './module.js';

const NOW = Date.parse('2026-11-10T10:00:00-07:00');
const HOUR = 3_600_000;

type Tools = typeof SOCIAL_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

let clockMs = NOW;
const running: RunningMocks[] = [];
const clients: Client[] = [];
const servers: Server[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
  for (const s of servers.splice(0)) await new Promise((resolve) => s.close(resolve));
});

async function connect(m: RunningMocks, token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/social`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  clients.push(client);
  return client;
}

async function boot(env: Record<string, string> = {}) {
  clockMs = NOW;
  setClockForTests(() => clockMs);
  const m = await startMocks({ modules: [createSocialModule({ pollMs: 20, retryDelaysMs: [20] })], env });
  running.push(m);
  const client = await connect(m, m.token('social'));
  /** The tool's answer, or `{ error: { code, message } }` for a tool error. */
  const raw = async <N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N> | { error: { code: string; message: string } }> => {
    const res = await client.callTool({ name, arguments: args as Record<string, unknown> });
    if (res.isError) return { error: res.structuredContent as { code: string; message: string } };
    return SOCIAL_TOOLS[name].output.parse(res.structuredContent) as Out<N>;
  };
  const call = async <N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N>> => {
    const res = await raw(name, args);
    if ('error' in (res as object)) throw new Error(JSON.stringify(res));
    return res as Out<N>;
  };
  const snapshot = () => Object.fromEntries(SOCIAL_KINDS.map((k) => [k, m.store.list(k)]));
  return { m, call, raw, snapshot };
}

describe('the mock social networks', () => {
  it('tools need the token', async () => {
    const { m, call } = await boot();
    // No token, a wrong one, and another module's: each refused before the body is read.
    for (const authorization of [undefined, 'Bearer ' + 'x'.repeat(48), `Bearer ${m.token('reviews')}`]) {
      const res = await fetch(`${m.url}/mcp/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(authorization ? { authorization } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status, String(authorization)).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
    // With it: nine accounts with invented .demo handles, four of them connected, with followers.
    const { accounts } = await call('list_accounts', {});
    expect(accounts.map((a) => a.network)).toEqual(['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x', 'pinterest', 'nextdoor']);
    expect(accounts.filter((a) => a.connected).map((a) => a.network)).toEqual(['instagram', 'facebook', 'google_business', 'youtube']);
    for (const a of accounts) expect(a.handle, a.id).toMatch(/\.demo$/);
    for (const a of accounts.filter((x) => x.connected)) expect(a.followers, a.id).toBeGreaterThan(0);
    const listed = await (await connect(m, m.token('social'))).listTools();
    expect(listed.tools.map((t) => t.name).sort()).toEqual(Object.keys(SOCIAL_TOOLS).sort());
  });

  it('the DM window', async () => {
    const { m, call, raw } = await boot();
    const ig = 'acct_instagram';
    const { messages } = await call('list_messages', { account_id: ig });
    // Three seeded DMs; the oldest was written 30 hours ago.
    const all = [...messages, ...(await call('list_messages', { account_id: 'acct_facebook' })).messages];
    expect(all).toHaveLength(3);
    const byAge = [...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const old = byAge[0]!;
    const fresh = byAge[byAge.length - 1]!;
    expect(NOW - Date.parse(old.at)).toBeGreaterThan(24 * HOUR);
    expect(NOW - Date.parse(fresh.at)).toBeLessThan(24 * HOUR);

    // Within 24 hours of the user's last message a reply goes, once per key; past it the network refuses it.
    const sent = await call('reply', { account_id: ig, target: { kind: 'dm', user_id: fresh.user_id }, text: 'Happy to help.', idempotency_key: 'k1' });
    expect(await call('reply', { account_id: ig, target: { kind: 'dm', user_id: fresh.user_id }, text: 'Happy to help.', idempotency_key: 'k1' })).toEqual(sent);
    expect(await raw('reply', { account_id: ig, target: { kind: 'dm', user_id: old.user_id }, text: 'Happy to help.', idempotency_key: 'k2' })).toEqual({
      error: { code: 'conflict', message: 'window_closed' },
    });
    // 24 hours after the fresh one, it closes too; a new message from the user opens it again.
    clockMs = Date.parse(fresh.at) + 24 * HOUR + 1000;
    expect(await raw('reply', { account_id: ig, target: { kind: 'dm', user_id: fresh.user_id }, text: 'Still there?', idempotency_key: 'k3' })).toMatchObject({ error: { message: 'window_closed' } });
    simulateMessage(m.ctx, { account_id: ig, user_name: fresh.user_name, text: 'Yes, still here.' });
    expect((await call('reply', { account_id: ig, target: { kind: 'dm', user_id: fresh.user_id }, text: 'Great.', idempotency_key: 'k4' })).id).toEqual(expect.any(String));
    // A user who never wrote, and an account that is not connected.
    expect(await raw('reply', { account_id: ig, target: { kind: 'dm', user_id: 'u_nobody' }, text: 'Hi', idempotency_key: 'k5' })).toMatchObject({ error: { code: 'not_found' } });
    expect(await raw('list_messages', { account_id: 'acct_tiktok' })).toMatchObject({ error: { code: 'unavailable' } });
  });

  it('signed comment events', async () => {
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
    const { m, call } = await boot({ MOCKS_APP_WEBHOOK_BASE: base });

    const ig = 'acct_instagram';
    const before = await call('list_comments', { account_id: ig, limit: 200 });
    const top = before.comments.find((c) => c.parent_id === null && c.author_id !== ig)!;
    expect(() => simulateComment(m.ctx, { account_id: 'acct_tiktok', post_id: top.post_id, parent_id: null, author_name: 'Pell T.', text: 'Hi' })).toThrow(/not connected/);
    const made = simulateComment(m.ctx, { account_id: ig, post_id: top.post_id, parent_id: null, author_name: 'Pell T.', text: 'Wobblesnatch asks about Saturdays.' });
    // The outbox marks it delivered once the app's answer is in, after the server saw the body.
    for (let i = 0; i < 200 && listSocialOutbox(m.ctx)[0]?.state !== 'delivered'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(got).toHaveLength(1);
    const hit = got[0]!;
    expect(hit.path).toBe('/webhooks/connectors/social/mock');
    const headers = { signature: String(hit.headers[MOCK_SIGNATURE_HEADER]), timestamp: String(hit.headers[MOCK_TIMESTAMP_HEADER]) };
    expect(verifyMockWebhook(m.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET'), headers, hit.body, realNowMs())).toEqual({ ok: true });
    expect(SocialWebhookEvent.parse(JSON.parse(hit.body))).toMatchObject({ id: made.id, type: 'comment.created', account_id: ig });
    expect(Object.keys(JSON.parse(hit.body) as object).sort()).toEqual(['account_id', 'at', 'event_id', 'id', 'type']);
    expect(hit.body).not.toContain('Pell');
    expect(hit.body).not.toContain('Wobblesnatch');
    expect(listSocialOutbox(m.ctx).map((e) => e.state)).toEqual(['delivered']);

    // Listed after the cursor; a reply under a reply joins the top-level comment.
    const after = await call('list_comments', { account_id: ig, since_seq: before.next_seq });
    expect(after.comments.map((c) => [c.id, c.parent_id, c.author_name])).toEqual([[made.id, null, 'Pell T.']]);
    const reply = simulateComment(m.ctx, { account_id: ig, post_id: top.post_id, parent_id: made.id, author_name: 'Quill R.', text: 'Me too' });
    const nested = simulateComment(m.ctx, { account_id: ig, post_id: top.post_id, parent_id: reply.id, author_name: 'Pell T.', text: 'Thanks' });
    expect(nested.parent_id).toBe(made.id);
    // The practice's public reply is a comment by the account itself.
    const ours = await call('reply', { account_id: ig, target: { kind: 'comment', comment_id: nested.id }, text: 'Open 8 to 1 on Saturdays.', idempotency_key: 'c1' });
    const latest = await call('list_comments', { account_id: ig, since_seq: after.next_seq });
    expect(latest.comments.map((c) => [c.id, c.parent_id, c.author_id])).toEqual([
      [reply.id, made.id, expect.stringMatching(/^u_/)],
      [nested.id, made.id, expect.stringMatching(/^u_/)],
      [ours.id, made.id, ig],
    ]);
  });

  it('reset', async () => {
    const { m, call, snapshot } = await boot();
    const before = snapshot();
    const ig = 'acct_instagram';
    const { comments } = await call('list_comments', { account_id: ig });
    const target = comments.find((c) => c.author_id !== ig)!;
    simulateComment(m.ctx, { account_id: ig, post_id: target.post_id, parent_id: null, author_name: 'Pell T.', text: 'Nice.' });
    simulateMessage(m.ctx, { account_id: ig, user_name: 'Pell T.', text: 'Hello' });
    await call('publish_post', { account_id: ig, text: 'Brush twice a day.', visual: null, idempotency_key: 'post:1:acct_instagram' });
    await call('hide_comment', { account_id: ig, comment_id: target.id });
    await call('disconnect_account', { account_id: 'acct_youtube' });
    expect(snapshot()).not.toEqual(before);
    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(snapshot()).toEqual(before);
  });
});
