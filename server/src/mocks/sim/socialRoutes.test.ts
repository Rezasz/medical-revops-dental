import { afterEach, describe, expect, it } from 'vitest';
import { setClockForTests } from '../../lib/clock.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listSocialOutbox } from '../messaging/outbox.js';
import { createSocialModule } from '../social/module.js';
import { simModule } from './routes.js';

const NOW = Date.parse('2026-11-10T10:00:00-07:00');
const running: RunningMocks[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const r of running.splice(0)) await r.close();
});

interface View {
  accounts: { id: string; network_name: string }[];
  posts: { id: string; account_id: string; comments: { id: string; parent_id: string | null; author_name: string; own: boolean }[] }[];
  dms: { account_id: string; user_name: string; messages: { from: string; text: string }[] }[];
}

async function boot(withSocial = true) {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: withSocial ? [simModule, createSocialModule()] : [simModule] });
  running.push(m);
  const token = m.ctx.secret('MOCKS_SIMULATOR_TOKEN');
  const api = (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) =>
    fetch(`${m.url}/sim/api/social${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? token}` }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  return { m, api };
}

describe("the simulator's Social tab", () => {
  it("serves the page under the pages' CSP, and the nav marks it", async () => {
    const { m } = await boot();
    const page = await fetch(`${m.url}/sim/social`);
    expect(page.status).toBe(200);
    const call = await fetch(`${m.url}/sim/call`);
    expect(page.headers.get('content-security-policy')).toBe(call.headers.get('content-security-policy'));
    const html = await page.text();
    expect(html).toContain('<a href="/sim/social" aria-current="page">Social</a>');
    expect(html).toContain('<a href="/sim/reviews">Reviews</a>');
    // Text goes in as text, never as markup.
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(await (await fetch(`${m.url}/sim`)).text()).toContain('<a href="/sim/social">Social</a>');
  });

  it('writes a comment and a DM on a connected account, lists them, and queues the webhooks', async () => {
    const { m, api } = await boot();
    expect((await api('', { token: null })).status).toBe(401);
    expect((await api('', { token: 'x'.repeat(48) })).status).toBe(401);

    const first = (await (await api('')).json()) as View;
    expect(first.accounts.map((a) => a.network_name)).toEqual(['Instagram', 'Facebook', 'Google Business Profile', 'YouTube']);
    expect(first.posts).toHaveLength(10);
    expect(first.posts.some((p) => p.comments.some((c) => c.own))).toBe(true);
    expect(first.dms).toHaveLength(3);

    const post = first.posts.find((p) => p.account_id === 'acct_instagram')!;
    const made = await api('/comments', { method: 'POST', body: { account_id: post.account_id, post_id: post.id, parent_id: null, author_name: 'Pell T.', text: 'Do you whiten teeth?' } });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const dm = await api('/messages', { method: 'POST', body: { account_id: 'acct_facebook', user_name: 'Pell T.', text: 'Hello there' } });
    expect(dm.status).toBe(201);
    const after = (await (await api('')).json()) as View;
    expect(after.posts.find((p) => p.id === post.id)?.comments.at(-1)).toMatchObject({ id, parent_id: null, author_name: 'Pell T.', own: false });
    expect(after.dms[0]).toMatchObject({ account_id: 'acct_facebook', user_name: 'Pell T.', messages: [{ from: 'user', text: 'Hello there' }] });
    expect(listSocialOutbox(m.ctx).map((e) => e.event.type)).toEqual(['comment.created', 'message.created']);

    // An account that is not connected, and fields that fail: codes and field names only, never the words.
    expect((await api('/messages', { method: 'POST', body: { account_id: 'acct_tiktok', user_name: 'Pell T.', text: 'Hi' } })).status).toBe(409);
    expect((await api('/comments', { method: 'POST', body: { account_id: 'acct_instagram', post_id: 'post_99', parent_id: null, author_name: 'Pell T.', text: 'Hi' } })).status).toBe(404);
    const bad = await api('/comments', { method: 'POST', body: { account_id: 'acct_instagram', post_id: post.id, parent_id: null, author_name: 'Wobblesnatch', text: '   ' } });
    expect(bad.status).toBe(400);
    const text = await bad.text();
    expect(JSON.parse(text)).toEqual({ error: 'invalid_request', fields: ['text'] });
    expect(text).not.toContain('Wobblesnatch');
  });

  it('answers unavailable when the social module is not loaded', async () => {
    const { api } = await boot(false);
    expect((await api('')).status).toBe(503);
  });
});
