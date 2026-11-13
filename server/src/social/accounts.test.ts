// FD-77's connected accounts through the social API: FD-7's mock social networks, the `social` connector seeded from
// env, the session cookies of the owner, an admin and a staff member. The clock is frozen on Tuesday 2026-11-10 at
// 10:00 in Phoenix. Staff names are invented.
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { SocialAccountView } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { startMocks } from '../mocks/harness.js';
import { createSocialModule } from '../mocks/social/module.js';
import type { MockAccount } from '../mocks/social/seed.js';
import { enginesFor } from '../today/engines.js';
import { syncAccounts } from './accounts.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

async function rig() {
  setClockForTests(() => T0);
  const mocks = await startMocks({ modules: [createSocialModule()] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_SOCIAL_TOKEN: mocks.token('social'), MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const today = () => enginesFor(t.deps, new Date(T0)).cards.flatMap((c) => c.lines).find((l) => l.key === 'social');
  // Before the connector: Available.
  expect(today()).toEqual({ key: 'social', label: 'Social accounts', state: 'available', detail: null, href: null });
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(TEST_SETTINGS_KEY));
  await syncAccounts(t.deps, new AbortController().signal);
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, who: keyof typeof cookies, payload?: Record<string, unknown>) => {
    const body = payload ?? (method === 'GET' ? undefined : {});
    return t.app.inject({ method, url, headers: { cookie: cookies[who] }, ...(body !== undefined ? { payload: body } : {}) });
  };
  return { t, mocks, admin, staff, call, today };
}

describe('connected accounts', () => {
  it('connect and disconnect are admin-only and disconnect clears both toggles', async () => {
    const { t, mocks, admin, call, today } = await rig();
    // Anyone signed in reads them: nine, four connected and routed, none auto-publishing.
    for (const who of ['owner', 'admin', 'staff'] as const) {
      const res = await call('GET', '/api/social/accounts', who);
      expect(res.statusCode, who).toBe(200);
      const body = res.json<{ connector: boolean; accounts: SocialAccountView[] }>();
      expect(body.connector).toBe(true);
      expect(body.accounts.map((a) => [a.network, a.connected, a.route_inbox, a.auto_publish])).toEqual([
        ['instagram', true, true, false],
        ['facebook', true, true, false],
        ['google_business', true, true, false],
        ['youtube', true, true, false],
        ['tiktok', false, false, false],
        ['linkedin', false, false, false],
        ['x', false, false, false],
        ['pinterest', false, false, false],
        ['nextdoor', false, false, false],
      ]);
      expect(body.accounts[2]).toMatchObject({ network_label: 'Google Business Profile', handle: 'atlanticdental.demo', followers: 1320 });
    }
    expect(today()).toEqual({ key: 'social', label: 'Social accounts', state: 'live', detail: '4 connected · 0 posts this week', href: '/content/accounts' });

    // Staff may not connect or disconnect: 403, and the network is not called.
    expect((await call('POST', '/api/social/accounts/acct_tiktok/connect', 'staff')).statusCode).toBe(403);
    expect((await call('POST', '/api/social/accounts/acct_instagram/disconnect', 'staff')).statusCode).toBe(403);
    expect(mocks.store.get<MockAccount>('social.account', 'acct_tiktok')?.connected).toBe(false);
    expect(mocks.store.get<MockAccount>('social.account', 'acct_instagram')?.connected).toBe(true);

    // An admin connects TikTok: routed, auto-publish off. The owner may too.
    const connected = await call('POST', '/api/social/accounts/acct_tiktok/connect', 'admin');
    expect(connected.statusCode).toBe(200);
    expect(connected.json<{ accounts: SocialAccountView[] }>().accounts.find((a) => a.id === 'acct_tiktok')).toMatchObject({ connected: true, route_inbox: true, auto_publish: false });
    expect(mocks.store.get<MockAccount>('social.account', 'acct_tiktok')?.connected).toBe(true);

    // Auto-publish on, then the owner disconnects Instagram: both toggles off, on the network too.
    expect((await call('PUT', '/api/social/accounts/acct_instagram/settings', 'admin', { auto_publish: true })).statusCode).toBe(200);
    const off = await call('POST', '/api/social/accounts/acct_instagram/disconnect', 'owner');
    expect(off.statusCode).toBe(200);
    expect(off.json<{ accounts: SocialAccountView[] }>().accounts.find((a) => a.id === 'acct_instagram')).toMatchObject({ connected: false, route_inbox: false, auto_publish: false });
    expect(mocks.store.get<MockAccount>('social.account', 'acct_instagram')?.connected).toBe(false);
    // Its toggles cannot be set while it is not connected.
    expect((await call('PUT', '/api/social/accounts/acct_instagram/settings', 'admin', { route_inbox: true })).json()).toEqual({ error: 'not_connected' });

    expect(t.db.prepare("SELECT action, actor_kind, actor_id, target_id, detail FROM audit_log WHERE action LIKE 'social.%' ORDER BY id").all()).toEqual([
      { action: 'social.account_connect', actor_kind: 'staff', actor_id: admin.id, target_id: 'acct_tiktok', detail: JSON.stringify({ account: 'acct_tiktok', network: 'tiktok' }) },
      { action: 'social.settings', actor_kind: 'staff', actor_id: admin.id, target_id: 'acct_instagram', detail: JSON.stringify({ account: 'acct_instagram', auto_publish: true, route_inbox: true }) },
      { action: 'social.account_disconnect', actor_kind: 'break_glass', actor_id: null, target_id: 'acct_instagram', detail: JSON.stringify({ account: 'acct_instagram', network: 'instagram' }) },
    ]);
    // An unknown or malformed account is a bare 404.
    for (const id of ['acct_nowhere', 'bad%20id', 'x'.repeat(41)]) {
      const res = await call('POST', `/api/social/accounts/${id}/connect`, 'admin');
      expect([res.statusCode, res.body], id).toEqual([404, JSON.stringify({ error: 'not_found' })]);
    }
  });

  it('toggles are admin-only', async () => {
    const { t, call, today } = await rig();
    const state = () => t.db.prepare('SELECT auto_publish, route_inbox FROM social_accounts WHERE id = ?').get('acct_facebook');
    expect((await call('PUT', '/api/social/accounts/acct_facebook/settings', 'staff', { auto_publish: true })).statusCode).toBe(403);
    expect((await call('PUT', '/api/social/accounts/acct_facebook/settings', 'staff', { route_inbox: false })).statusCode).toBe(403);
    expect(state()).toEqual({ auto_publish: 0, route_inbox: 1 });
    const res = await call('PUT', '/api/social/accounts/acct_facebook/settings', 'admin', { auto_publish: true, route_inbox: false });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ account: SocialAccountView }>().account).toMatchObject({ id: 'acct_facebook', auto_publish: true, route_inbox: false });
    expect(state()).toEqual({ auto_publish: 1, route_inbox: 0 });
    expect((await call('PUT', '/api/social/accounts/acct_facebook/settings', 'owner', { route_inbox: true })).statusCode).toBe(200);
    expect(state()).toEqual({ auto_publish: 1, route_inbox: 1 });
    // A body that sets nothing, or anything else, is refused by field name.
    expect((await call('PUT', '/api/social/accounts/acct_facebook/settings', 'admin', {})).json()).toEqual({ error: 'invalid_request', message: 'invalid: body' });
    expect((await call('PUT', '/api/social/accounts/acct_facebook/settings', 'admin', { auto_publish: 'yes', handle: '@x' })).statusCode).toBe(400);
    // With no account routed, Today's line is Setting up.
    for (const id of ['acct_instagram', 'acct_facebook', 'acct_google_business', 'acct_youtube']) {
      expect((await call('PUT', `/api/social/accounts/${id}/settings`, 'admin', { route_inbox: false })).statusCode).toBe(200);
    }
    expect(today()).toMatchObject({ state: 'setting_up', detail: '4 connected · 0 posts this week' });
  });
});
