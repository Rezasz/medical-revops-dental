import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { MockModule } from '../mocks/app.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createReviewsModule } from '../mocks/reviews/module.js';
import { seedWorkflows, setStatus } from '../workflows/store.js';
import { setPlatformConnected, platformViews } from './platforms.js';
import { ReviewError } from './post.js';
import { getReviewLinkSettings, REVIEW_REQUESTS_SEED, saveReviewLinkSettings } from './requests.js';
import { syncReviews } from './sync.js';
import type { PlatformView } from '../contracts.js';

const T0 = '2026-11-10T17:00:00.000Z';
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
const apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

/** The reviews module, counting each tool call it receives by name (a hook in the module's own scope). */
function countingReviews(): { module: MockModule; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const base = createReviewsModule({ pollMs: 60_000 });
  return {
    calls,
    module: {
      ...base,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const body = req.body as { method?: string; params?: { name?: string } } | undefined;
          const name = body?.params?.name;
          if (body?.method === 'tools/call' && name) calls.set(name, (calls.get(name) ?? 0) + 1);
        });
        return base.register(app, ctx);
      },
    },
  };
}

async function rig(opts: { connector?: boolean } = {}) {
  restore = freezeClock(T0);
  const counter = countingReviews();
  const mocks = await startMocks({ modules: [dentrixModule, counter.module] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_REVIEWS_TOKEN: opts.connector === false ? undefined : mocks.token('reviews') });
  const t = await buildTestApp({ env });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  t.deps.connectors.reload();
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(t.db, 'atlantic', [REVIEW_REQUESTS_SEED]);
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, who: keyof typeof cookies = 'staff', payload?: unknown) =>
    t.app.inject({ method, url, headers: { cookie: cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { t, mocks, calls: counter.calls, call, admin, staff };
}

const signal = () => AbortSignal.timeout(20_000);
const byKey = (views: PlatformView[], key: string): PlatformView => views.find((v) => v.key === key) as PlatformView;
const auditRows = (r: Awaited<ReturnType<typeof rig>>, action: string) =>
  r.t.db.prepare('SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = ? ORDER BY id').all(action);

describe('review platforms', () => {
  it('connect and disconnect go through the connector and resync', async () => {
    const r = await rig();
    const db = r.t.db;
    const actor = { kind: 'staff' as const, id: r.admin.id };
    await syncReviews(r.t.deps, signal());

    // Nine platforms, four connected in the mirror; Zocdoc is not one of them.
    const before = platformViews(db);
    expect(before.map((v) => v.key)).toEqual(['google', 'facebook', 'yelp', 'zocdoc', 'healthgrades', 'ratemds', 'vitals', 'trustpilot', 'nextdoor']);
    expect(before.filter((v) => v.connected).map((v) => v.key)).toEqual(['google', 'facebook', 'yelp', 'healthgrades']);
    expect(byKey(before, 'zocdoc')).toMatchObject({ name: 'Zocdoc', connected: false, rating: null, count: 0, linked: false });
    expect(byKey(before, 'google')).toMatchObject({ name: 'Google', connected: true, rating: 4.9, count: 520, linked: true, review_url: 'https://reviews.example.com/google/atlantic-dental/write' });
    const listed = r.calls.get('list_platforms') ?? 0;
    const reviewsRead = r.calls.get('list_reviews') ?? 0;

    // Connect: the connector is called once, then the platforms and reviews are read again.
    const connected = await setPlatformConnected(r.t.deps, 'zocdoc', true, actor, signal());
    expect(r.calls.get('connect_platform')).toBe(1);
    expect(r.calls.get('list_platforms')).toBeGreaterThan(listed);
    expect(r.calls.get('list_reviews')).toBeGreaterThan(reviewsRead);
    expect(byKey(connected, 'zocdoc')).toMatchObject({ connected: true, review_url: 'https://reviews.example.com/zocdoc/atlantic-dental/write', linked: false });
    expect(db.prepare("SELECT connected, review_url FROM review_platforms WHERE key = 'zocdoc'").get()).toEqual({ connected: 1, review_url: 'https://reviews.example.com/zocdoc/atlantic-dental/write' });
    expect(connected).toEqual(platformViews(db));
    expect(auditRows(r, 'review.platform_connect')).toEqual([
      { actor_kind: 'staff', actor_id: r.admin.id, target_kind: 'platform', target_id: 'zocdoc', detail: '{"platform":"zocdoc"}' },
    ]);

    // Disconnect: the same, the other way.
    const listed2 = r.calls.get('list_platforms') ?? 0;
    const disconnected = await setPlatformConnected(r.t.deps, 'zocdoc', false, actor, signal());
    expect(r.calls.get('disconnect_platform')).toBe(1);
    expect(r.calls.get('list_platforms')).toBeGreaterThan(listed2);
    expect(byKey(disconnected, 'zocdoc').connected).toBe(false);
    expect(db.prepare("SELECT connected FROM review_platforms WHERE key = 'zocdoc'").pluck().get()).toBe(0);
    expect(auditRows(r, 'review.platform_disconnect')).toEqual([
      { actor_kind: 'staff', actor_id: r.admin.id, target_kind: 'platform', target_id: 'zocdoc', detail: '{"platform":"zocdoc"}' },
    ]);

    // Disconnecting a platform the link settings use takes it out of them (the workflow is off).
    saveReviewLinkSettings(db, { platforms: ['google', 'yelp'], rotate: true });
    const without = await setPlatformConnected(r.t.deps, 'yelp', false, actor, signal());
    expect(getReviewLinkSettings(db)).toEqual({ platforms: ['google'], rotate: true });
    expect([byKey(without, 'yelp').linked, byKey(without, 'google').linked]).toEqual([false, true]);
    // Even the last one, while the workflow is off: the settings are then empty, and nothing can be linked to.
    await setPlatformConnected(r.t.deps, 'google', false, actor, signal());
    expect(getReviewLinkSettings(db)).toEqual({ platforms: [], rotate: true });
  });

  it("the only link platform can't be disconnected while the workflow is on", async () => {
    const r = await rig();
    const db = r.t.db;
    const actor = { kind: 'staff' as const, id: r.admin.id };
    await syncReviews(r.t.deps, signal());
    setStatus(db, 'review_requests', 'on');
    saveReviewLinkSettings(db, { platforms: ['google', 'yelp'], rotate: false });

    // A platform the links do not use, and one of two the links use, may go.
    await setPlatformConnected(r.t.deps, 'healthgrades', false, actor, signal());
    await setPlatformConnected(r.t.deps, 'yelp', false, actor, signal());
    expect(getReviewLinkSettings(db)).toEqual({ platforms: ['google'], rotate: false });
    expect(r.calls.get('disconnect_platform')).toBe(2);

    // The last one may not: a 409 platform_in_use, and the connector is never asked.
    const err = await setPlatformConnected(r.t.deps, 'google', false, actor, signal()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReviewError);
    expect(err).toMatchObject({ code: 'platform_in_use', status: 409 });
    expect(r.calls.get('disconnect_platform')).toBe(2);
    expect(byKey(platformViews(db), 'google').connected).toBe(true);
    expect(getReviewLinkSettings(db)).toEqual({ platforms: ['google'], rotate: false });
    expect(auditRows(r, 'review.platform_disconnect')).toHaveLength(2);

    // The route says the same.
    const viaRoute = await r.call('POST', '/api/reviews/platforms/google/disconnect', 'admin');
    expect([viaRoute.statusCode, viaRoute.json()]).toEqual([409, { error: 'platform_in_use' }]);

    // Off, it may go.
    setStatus(db, 'review_requests', 'off');
    await setPlatformConnected(r.t.deps, 'google', false, actor, signal());
    expect(byKey(platformViews(db), 'google').connected).toBe(false);
  });

  it('two disconnects at once cannot take the last two link platforms', async () => {
    const r = await rig();
    const db = r.t.db;
    const actor = { kind: 'staff' as const, id: r.admin.id };
    await syncReviews(r.t.deps, signal());
    setStatus(db, 'review_requests', 'on');
    saveReviewLinkSettings(db, { platforms: ['google', 'yelp'], rotate: false });

    const settled = await Promise.allSettled([setPlatformConnected(r.t.deps, 'google', false, actor, signal()), setPlatformConnected(r.t.deps, 'yelp', false, actor, signal())]);
    expect(settled.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    expect(refused?.reason).toMatchObject({ code: 'platform_in_use', status: 409 });
    // One of the two is still connected and still linked, and the connector heard one disconnect.
    expect(r.calls.get('disconnect_platform')).toBe(1);
    const left = getReviewLinkSettings(db).platforms;
    expect(left).toHaveLength(1);
    expect(platformViews(db).filter((v) => ['google', 'yelp'].includes(v.key) && v.connected).map((v) => v.key)).toEqual(left);
  });

  it('staff get 403; no connector gets 409', async () => {
    const withConnector = await rig();
    await syncReviews(withConnector.t.deps, signal());
    for (const verb of ['connect', 'disconnect']) {
      const res = await withConnector.call('POST', `/api/reviews/platforms/zocdoc/${verb}`, 'staff');
      expect([verb, res.statusCode]).toEqual([verb, 403]);
    }
    expect(withConnector.calls.get('connect_platform')).toBeUndefined();
    expect(withConnector.calls.get('disconnect_platform')).toBeUndefined();
    // Any signed-in user may read them.
    const read = await withConnector.call('GET', '/api/reviews/platforms', 'staff');
    expect(read.statusCode).toBe(200);
    expect((read.json() as { connector: boolean; platforms: PlatformView[] }).connector).toBe(true);
    // The owner's break-glass session is an admin: its connect is audited as break_glass.
    const owner = await withConnector.call('POST', '/api/reviews/platforms/zocdoc/connect', 'owner');
    expect(owner.statusCode).toBe(200);
    expect(auditRows(withConnector, 'review.platform_connect')).toEqual([{ actor_kind: 'break_glass', actor_id: null, target_kind: 'platform', target_id: 'zocdoc', detail: '{"platform":"zocdoc"}' }]);
    // A key that is not a platform is a bare 404, and nothing is asked of the connector.
    const unknown = await withConnector.call('POST', '/api/reviews/platforms/nope/connect', 'admin');
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { error: 'not_found' }]);
    expect(withConnector.calls.get('connect_platform')).toBe(1);

    const none = await rig({ connector: false });
    for (const verb of ['connect', 'disconnect']) {
      const res = await none.call('POST', `/api/reviews/platforms/zocdoc/${verb}`, 'admin');
      expect([verb, res.statusCode, res.json()]).toEqual([verb, 409, { error: 'no_connector' }]);
    }
    expect(auditRows(none, 'review.platform_connect')).toEqual([]);
    // The list still answers, with every platform not connected, and says there is no connector.
    const list = await none.call('GET', '/api/reviews/platforms', 'staff');
    const body = list.json() as { connector: boolean; platforms: PlatformView[] };
    expect([list.statusCode, body.connector, body.platforms.length, body.platforms.filter((p) => p.connected).length]).toEqual([200, false, 9, 0]);
    expect((await none.call('GET', '/api/reviews/platforms', 'admin')).statusCode).toBe(200);
  });
});
