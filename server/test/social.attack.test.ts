// FD-77's attack tests: the social routes' access classes, the connector webhook for the `social` role, and the logs of
// a sync, a reply and a publish. Commenters, DM senders and staff are invented.
import { afterEach, describe, expect, it } from 'vitest';
import { inboundIdle } from '../src/channels/inbound.js';
import { seedChannelsFromEnv } from '../src/channels/seed.js';
import { seedConnectorsFromEnv } from '../src/connectors/seed.js';
import { SOCIAL_ROUTES } from '../src/contracts.js';
import { createItem, transition } from '../src/content/store.js';
import { createTeam } from '../src/conversations/teams.js';
import { sendThroughGate, setOutreachPaused } from '../src/gate/gate.js';
import { routeParts } from '../src/http.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../src/integrations/contracts/mockProvider.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { realNowMs } from '../src/lib/clock.js';
import { startMocks, type RunningMocks } from '../src/mocks/harness.js';
import { listSocialOutbox } from '../src/mocks/messaging/outbox.js';
import { createSocialModule, simulateComment, simulateMessage } from '../src/mocks/social/module.js';
import type { MockPost } from '../src/mocks/social/seed.js';
import { syncAccounts, updateAccountSettings } from '../src/social/accounts.js';
import { startSocialSync, syncSocialInbox } from '../src/social/inbox.js';
import { publishDue } from '../src/social/publish.js';
import { ADMIN_ONLY, ANY_USER, PUBLIC, STAFF_MEMBER_ONLY } from './access.js';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, testEnv, type TestApp } from './helpers.js';

let restore: (() => void) | null = null;
const apps: TestApp[] = [];
const up: RunningMocks[] = [];
const jobs: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const j of jobs.splice(0)) await j.stop();
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

async function withMocks(log?: ReturnType<typeof captureLogger>['log']) {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  const mocks = await startMocks({ modules: [createSocialModule({ pollMs: 20, retryDelaysMs: [20] })] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_SOCIAL_TOKEN: mocks.token('social'), MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET') });
  const t = await buildTestApp({ env, ...(log ? { log } : {}) });
  apps.push(t);
  const key = parseSettingsKey(env.SETTINGS_KEY);
  seedConnectorsFromEnv(t.db, env, key);
  seedChannelsFromEnv(t.db, env, key);
  t.deps.connectors.reload();
  t.deps.channels.reload();
  setOutreachPaused(t.db, false);
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  await syncAccounts(t.deps, new AbortController().signal);
  return { t, mocks, env };
}

describe('the social routes under attack', () => {
  it("every route's class matches access.ts", async () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    const t = await buildTestApp();
    apps.push(t);
    const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
    const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
    const cookies = {
      none: null,
      owner: authCookie(t.app, t.db, { kind: 'owner' }),
      admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
      staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
    };
    const classOf = (route: (typeof SOCIAL_ROUTES)[number]): string[] =>
      Object.entries({ PUBLIC, ADMIN_ONLY, STAFF_MEMBER_ONLY, ANY_USER })
        .filter(([, list]) => list.includes(route))
        .map(([name]) => name);
    const expected: Record<string, Record<keyof typeof cookies, 'in' | 401 | 403>> = {
      ANY_USER: { none: 401, owner: 'in', admin: 'in', staff: 'in' },
      STAFF_MEMBER_ONLY: { none: 401, owner: 403, admin: 'in', staff: 'in' },
      ADMIN_ONLY: { none: 401, owner: 'in', admin: 'in', staff: 403 },
    };
    expect(SOCIAL_ROUTES).toHaveLength(6);
    for (const route of SOCIAL_ROUTES) {
      const cls = classOf(route);
      expect(cls, route).toHaveLength(1);
      const want = expected[cls[0] as string];
      expect(want, route).toBeDefined();
      const { method, url } = routeParts(route);
      for (const [who, cookie] of Object.entries(cookies) as [keyof typeof cookies, string | null][]) {
        const res = await t.app.inject({ method, url: url.replace(':id', '999'), headers: cookie ? { cookie } : {}, ...(method !== 'GET' ? { payload: {} } : {}) });
        const got = res.statusCode === 401 || res.statusCode === 403 ? res.statusCode : 'in';
        expect(got, `${route} as ${who}`).toBe(want![who]);
        // Let in, the unknown id is a bare 404 (or, for the settings body, the field names), never an echo.
        if (got === 'in') expect(res.body, `${route} as ${who}`).not.toContain('999');
      }
    }
  });

  it('the social webhook refuses a bad signature and an unknown role', async () => {
    const { t, mocks, env } = await withMocks();
    // Everything already there is in, so what follows can only come from the nudge.
    for (const id of ['acct_instagram', 'acct_facebook', 'acct_google_business', 'acct_youtube']) await syncSocialInbox(t.deps, id, new AbortController().signal);
    const job = startSocialSync(t.deps, { nudgeMs: 10 });
    jobs.push(job);
    await new Promise((r) => setTimeout(r, 100));
    expect(await inboundIdle(5000)).toBe(true);
    const before = t.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social'").pluck().get() as number;
    const dm = simulateMessage(mocks.ctx, { account_id: 'acct_instagram', user_name: 'Pell T.', text: 'Hello there' });
    const raw = JSON.stringify(listSocialOutbox(mocks.ctx).at(-1)!.event);
    const secret = env.MOCK_SOCIAL_WEBHOOK_SECRET as string;
    const post = (url: string, signature: string, ts = realNowMs()) =>
      t.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signature }, payload: raw });

    // A bad signature, one signed with another secret, and a stale one: 401, and nothing is synced.
    expect((await post('/webhooks/connectors/social/mock', 'f'.repeat(64))).statusCode).toBe(401);
    expect((await post('/webhooks/connectors/social/mock', signMockWebhook('x'.repeat(48), realNowMs(), raw))).statusCode).toBe(401);
    const old = realNowMs() - 3_600_000;
    expect((await post('/webhooks/connectors/social/mock', signMockWebhook(secret, old, raw), old)).statusCode).toBe(401);
    // A role with no handler, or one that is no role: 404.
    for (const role of ['nope', 'visibility_x', 'pms']) {
      expect((await post(`/webhooks/connectors/${role}/mock`, signMockWebhook(secret, realNowMs(), raw))).statusCode, role).toBe(404);
    }
    await new Promise((r) => setTimeout(r, 60));
    expect(t.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social'").pluck().get()).toBe(before);

    // Signed with the connector's secret: 200, and the nudge brings the DM in.
    const ok = await post('/webhooks/connectors/social/mock', signMockWebhook(secret, realNowMs(), raw));
    expect([ok.statusCode, ok.json()]).toEqual([200, { ok: true }]);
    await expect.poll(() => t.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social' AND address = ?").pluck().get(`dm:acct_instagram:${dm.user_id}`), { timeout: 3000 }).toBe(1);
  });

  it('logs from a sync, a reply and a publish hold no handle, name or text', async () => {
    const captured = captureLogger();
    const { t, mocks } = await withMocks(captured.log);
    const staff = { kind: 'staff' as const, id: seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' }).id };
    const post = mocks.store.list<MockPost>('social.post').find((p) => p.account_id === 'acct_instagram')!;
    simulateComment(mocks.ctx, { account_id: 'acct_instagram', post_id: post.id, parent_id: null, author_name: 'Wobblesnatch Q.', text: 'Zanzibarbell asks: is my filling supposed to ache?' });
    const dm = simulateMessage(mocks.ctx, { account_id: 'acct_instagram', user_name: 'Pellinore T.', text: 'Quokkadance wants an appointment.' });
    await syncSocialInbox(t.deps, 'acct_instagram', new AbortController().signal);
    expect(await inboundIdle(5000)).toBe(true);
    // A reply, and a publish.
    const conv = t.db.prepare("SELECT id FROM conversations WHERE channel = 'social' AND address = ?").pluck().get(`dm:acct_instagram:${dm.user_id}`) as number;
    const REPLY = 'Marmalade slots are open on Thursday morning.';
    expect((await sendThroughGate(t.deps, { conversationId: conv, content: { body: REPLY }, author: staff, kind: 'reply', client_ref: 'r1' })).outcome).toBe('sent');
    updateAccountSettings(t.db, 'acct_instagram', { auto_publish: true }, { kind: 'break_glass', id: null });
    const BODY = 'Snorkelpine tips for brighter smiles all winter.';
    const item = createItem(t.db, { type: 'social_post', title: 'Winter tips', body: BODY, visual: null, channels: ['instagram'], tags: [], featured_patient_id: null, source: 'manual', source_ref: null, ai: false }, staff).id;
    transition(t.db, item, ['drafting'], 'in_review', {}, staff);
    transition(t.db, item, ['in_review'], 'approved', {}, staff);
    transition(t.db, item, ['approved'], 'scheduled', { scheduled_for: '2026-11-10T16:00:00.000Z' }, staff);
    expect(await publishDue(t.deps, new Date('2026-11-10T17:00:00.000Z'), new AbortController().signal)).toBe(1);

    const logs = captured.text();
    expect(logs).toContain('social publish');
    expect(logs).toContain('gate send');
    const words = [
      ...(t.db.prepare('SELECT handle FROM social_accounts').pluck().all() as string[]),
      ...(t.db.prepare('SELECT author_name FROM social_threads').pluck().all() as string[]),
      ...(t.db.prepare("SELECT body FROM conversation_messages WHERE length(body) >= 12").pluck().all() as string[]),
      'Wobblesnatch',
      'Zanzibarbell',
      'Pellinore',
      'Quokkadance',
      'Marmalade',
      'Snorkelpine',
      dm.user_id,
    ];
    const leaked = [...new Set(words)].filter((w) => logs.includes(w));
    expect(leaked).toEqual([]);
  });
});
