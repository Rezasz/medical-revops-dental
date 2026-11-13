// FD-73's paid ads API on the real app: FD-7's ads mock in-process behind the seeded `ads` connector, FD-67's seeded
// site for the landing pages, and our own tables for the counts. The clock is frozen on Tuesday 2026-11-10 at 10:00
// in Phoenix.
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { AdsOverview } from '../contracts.js';
import { addEvent } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { AdCampaign } from '../integrations/contracts/ads.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../integrations/contracts/mockProvider.js';
import { setEnabled } from '../integrations/store.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import type { MockModule } from '../mocks/app.js';
import { adsModule } from '../mocks/ads/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { seedSite } from '../site/seed.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
const SECOND = 1_000;
let clockMs = T0;
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

function countingAds(): { module: MockModule; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  return {
    calls,
    module: {
      ...adsModule,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const body = req.body as { method?: string; params?: { name?: string } } | undefined;
          if (body?.method === 'tools/call' && body.params?.name) calls.set(body.params.name, (calls.get(body.params.name) ?? 0) + 1);
        });
        return adsModule.register(app, ctx);
      },
    },
  };
}

async function rig() {
  clockMs = T0;
  setClockForTests(() => clockMs);
  const counter = countingAds();
  const mocks: RunningMocks = await startMocks({ modules: [counter.module] });
  cleanups.push(() => mocks.close());
  const secret = mocks.ctx.secret('MOCK_ADS_WEBHOOK_SECRET');
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_ADS_TOKEN: mocks.token('ads'), MOCK_ADS_WEBHOOK_SECRET: secret });
  const log = captureLogger();
  const t: TestApp = await buildTestApp({ env, log: log.log });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  t.deps.connectors.reload();
  seedSite(t.db);
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'POST', url: string, who: keyof typeof cookies = 'admin', payload?: unknown) =>
    t.app.inject({ method, url, headers: { cookie: cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const overview = async (query = '', who: keyof typeof cookies = 'admin'): Promise<AdsOverview> => {
    const res = await call('GET', `/api/ads/overview${query}`, who);
    expect(res.statusCode).toBe(200);
    return res.json() as AdsOverview;
  };
  const platformCampaigns = async (): Promise<AdCampaign[]> => {
    const res = await t.deps.connectors.forRole('ads')?.call('list_campaigns', {});
    if (!res?.ok) throw new Error('the mock did not answer');
    return res.value.campaigns;
  };
  const audit = () =>
    t.db.prepare("SELECT action, actor_id, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'ads.%' ORDER BY id").all() as {
      action: string;
      actor_id: number | null;
      target_kind: string | null;
      target_id: string | null;
      detail: string;
    }[];
  // A signed ad lead through the webhook, texted by a provider that takes anything.
  const inner: ChannelRegistry = t.deps.channels;
  t.deps.channels = {
    forChannel: (c) => (c === 'sms' ? { channel: 'sms', integrationId: 0, from: '+16025550100', send: async () => ({ provider_message_id: `sms_${realNowMs()}` }) } : inner.forChannel(c)),
    reload: () => inner.reload(),
    webhookSecret: (c) => inner.webhookSecret(c),
  };
  let n = 0;
  const adLead = async (campaign: string, platform: string, phone: string): Promise<number> => {
    n += 1;
    const raw = JSON.stringify({
      type: 'ad.lead',
      event_id: `evt_r${n}`,
      lead: { id: `lead_r${String(n).padStart(8, '0')}`, campaign_id: campaign, platform, created_at: new Date(clockMs).toISOString(), first_name: 'Wren', phone, locale: 'en' },
    });
    const ts = realNowMs();
    const res = await t.app.inject({
      method: 'POST',
      url: '/webhooks/connectors/ads/mock',
      headers: { 'content-type': 'application/json', [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(secret, ts, raw) },
      payload: raw,
    });
    expect(res.statusCode).toBe(200);
    return t.db.prepare('SELECT conversation_id FROM ad_leads ORDER BY id DESC LIMIT 1').pluck().get() as number;
  };
  return { t, mocks, log, call, overview, platformCampaigns, audit, adLead, admin, count: (tool: string) => counter.calls.get(tool) ?? 0 };
}

const CREATE = { platform: 'google', type: 'search', name: 'Spring smiles search', daily_budget_cents: 2500, landing_path: '/emergency' };

describe('the paid ads API', () => {
  it('staff get 403 on create and status; audit details are platform and status only', async () => {
    const r = await rig();
    // Staff read the overview, and are refused both writes before the platform is called.
    expect((await r.overview('', 'staff')).campaigns).toHaveLength(7);
    expect((await r.call('POST', '/api/ads/campaigns', 'staff', CREATE)).statusCode).toBe(403);
    expect((await r.call('POST', '/api/ads/campaigns/ad_0001/status', 'staff', { status: 'off' })).statusCode).toBe(403);
    expect([r.count('create_campaign'), r.count('set_campaign_status')]).toEqual([0, 0]);

    const created = await r.call('POST', '/api/ads/campaigns', 'admin', CREATE);
    expect(created.statusCode).toBe(200);
    const { campaign } = created.json() as { campaign: AdsOverview['campaigns'][number] };
    // The landing page on our own site, with the platform, its medium and our own code.
    const url = new URL(campaign.final_url);
    expect(`${url.origin}${url.pathname}`).toBe(`${new URL(r.t.deps.env.PUBLIC_URL).protocol}//site.${new URL(r.t.deps.env.PUBLIC_URL).hostname}/emergency`);
    expect([...url.searchParams.keys()]).toEqual(['utm_source', 'utm_medium', 'utm_campaign']);
    expect([url.searchParams.get('utm_source'), url.searchParams.get('utm_medium')]).toEqual(['google', 'cpc']);
    expect(url.searchParams.get('utm_campaign')).toMatch(/^mr_[a-z2-7]{10}$/);
    expect(campaign).toMatchObject({
      platform: 'google',
      type: 'search',
      name: 'Spring smiles search',
      status: 'on',
      daily_budget_cents: 2500,
      code: url.searchParams.get('utm_campaign'),
      spend_cents: 0,
      leads: 0,
      booked: 0,
      cost_per_booked_cents: null,
    });
    expect((await r.platformCampaigns()).map((c) => c.id)).toContain(campaign.id);

    const switched = await r.call('POST', `/api/ads/campaigns/${campaign.id}/status`, 'admin', { status: 'off' });
    expect(switched.statusCode).toBe(200);
    expect((switched.json() as { campaign: { status: string } }).campaign.status).toBe('off');
    expect((await r.platformCampaigns()).find((c) => c.id === campaign.id)?.status).toBe('off');

    // The audit names the campaign as its target, and its detail is the platform or the status: never the name.
    expect(r.audit()).toEqual([
      { action: 'ads.campaign_create', actor_id: r.admin.id, target_kind: 'ad_campaign', target_id: campaign.id, detail: JSON.stringify({ platform: 'google' }) },
      { action: 'ads.campaign_status', actor_id: r.admin.id, target_kind: 'ad_campaign', target_id: campaign.id, detail: JSON.stringify({ status: 'off' }) },
    ]);
    // A campaign the platform does not hold, a malformed id, and a bad body.
    expect((await r.call('POST', '/api/ads/campaigns/ad_0999/status', 'admin', { status: 'on' })).statusCode).toBe(404);
    expect((await r.call('POST', '/api/ads/campaigns/AD%200001/status', 'admin', { status: 'on' })).statusCode).toBe(400);
    expect((await r.call('POST', '/api/ads/campaigns/ad_0001/status', 'admin', { status: 'paused' })).statusCode).toBe(400);
    for (const bad of [
      { ...CREATE, name: 'ab' },
      { ...CREATE, daily_budget_cents: 499 },
      { ...CREATE, daily_budget_cents: 50_001 },
      { ...CREATE, platform: 'myspace' },
      { ...CREATE, audience_phones: ['+16025550150'] },
    ]) {
      expect((await r.call('POST', '/api/ads/campaigns', 'admin', bad)).json()).toMatchObject({ error: 'invalid_request' });
    }
    expect(r.audit()).toHaveLength(2);
    expect(r.log.text()).not.toContain('Spring smiles');
  });

  it('a landing path that is not a published page is refused', async () => {
    const r = await rig();
    r.t.db.prepare("UPDATE site_pages SET archived = 1 WHERE path = '/team'").run();
    r.t.db.prepare("UPDATE site_pages SET published = NULL, published_version = NULL WHERE path = '/insurance'").run();
    for (const landing_path of ['/nope', '/team', '/insurance', 'https://elsewhere.example/emergency', '//elsewhere.example/', '/emergency?utm_campaign=x', '']) {
      const res = await r.call('POST', '/api/ads/campaigns', 'admin', { ...CREATE, landing_path });
      expect([res.statusCode, res.json()], landing_path).toEqual([400, { error: 'not_published' }]);
    }
    expect(r.count('create_campaign')).toBe(0);
    expect(await r.platformCampaigns()).toHaveLength(7);
    expect(r.audit()).toEqual([]);
    // A published page is taken.
    expect((await r.call('POST', '/api/ads/campaigns', 'admin', { ...CREATE, landing_path: '/invisalign' })).statusCode).toBe(200);
  });

  it('a connector error still returns our counts', async () => {
    const r = await rig();
    // Two Meta leads (one books), texted in 0 s at the frozen clock.
    const booked = await r.adLead('ad_0004', 'meta', '+16025550151');
    await r.adLead('ad_0004', 'meta', '+16025550152');
    addEvent(r.t.db, booked, 'visit_booked', { appointment_id: 'apt_r1', rescheduled: false, via: 'assistant' }, { kind: 'assistant' });
    r.t.db
      .prepare(
        `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
         VALUES ('apt_r1', 'pat_r1', 'prov_1', '2026-11-20', '09:00', '10:00', 'new_patient', '[]', 'scheduled', 'assistant', ?, ?)`,
      )
      .run(new Date(T0).toISOString(), new Date(T0).toISOString());

    const good = await r.overview();
    expect([good.connected, good.error, good.month]).toEqual([true, null, '2026-11']);
    const meta = good.campaigns.find((c) => c.id === 'ad_0004')!;
    expect(meta.spend_cents).toBeGreaterThan(0);
    expect([meta.leads, meta.booked, meta.cost_per_booked_cents]).toEqual([2, 1, meta.spend_cents]);
    expect(good.tiles).toMatchObject({ leads: 2, booked: 1 });
    expect(good.speed).toEqual({ leads: 2, median_s: 0, p90_s: 0, over_60: 0 });
    expect(good.platforms).toEqual([
      { platform: 'google', campaigns: 3 },
      { platform: 'meta', campaigns: 2 },
      { platform: 'tiktok', campaigns: 1 },
      { platform: 'youtube', campaigns: 1 },
    ]);
    // Within 60 s the platform is not asked again.
    const calls = r.count('list_campaigns');
    clockMs += 30 * SECOND;
    await r.overview();
    expect(r.count('list_campaigns')).toBe(calls);
    // A platform filter narrows the rows and the tiles, never the chips.
    const onlyGoogle = await r.overview('?platform=google');
    expect(onlyGoogle.campaigns.map((c) => c.platform)).toEqual(['google', 'google', 'google']);
    expect([onlyGoogle.tiles.leads, onlyGoogle.speed.leads, onlyGoogle.platforms.length]).toEqual([0, 0, 4]);

    // The platform fails: the error is named, our own counts stay, the spend reads 0.
    const real = r.t.deps.connectors;
    r.t.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'ads' || client === null) return client;
        return { ...client, call: async () => ({ ok: false, code: 'unavailable' }) };
      }) as typeof real.forRole,
    };
    clockMs += 61 * SECOND;
    const down = await r.overview();
    expect([down.connected, down.error]).toEqual([true, 'unavailable']);
    expect(down.campaigns.find((c) => c.id === 'ad_0004')).toMatchObject({ spend_cents: 0, leads: 2, booked: 1, cost_per_booked_cents: null });
    expect(down.tiles).toEqual({ cost_per_booked_cents: null, spend_cents: 0, leads: 2, booked: 1 });
    expect(down.speed).toEqual(good.speed);

    // No connector at all: not connected, and our own counts from the leads we hold.
    r.t.deps.connectors = real;
    setEnabled(r.t.db, r.t.db.prepare("SELECT id FROM integrations WHERE role = 'ads'").pluck().get() as number, false);
    r.t.deps.connectors.reload();
    const none = await r.overview();
    expect([none.connected, none.error, none.campaigns]).toEqual([false, null, []]);
    expect(none.tiles).toEqual({ cost_per_booked_cents: null, spend_cents: 0, leads: 2, booked: 1 });

    // Only this month and the two before.
    expect((await r.overview('?month=2026-09')).month).toBe('2026-09');
    for (const q of ['?month=2026-08', '?month=2026-12', '?month=2026-1', '?platform=myspace', '?month=2026-11&x=1']) {
      expect((await r.call('GET', `/api/ads/overview${q}`)).json(), q).toEqual({ error: 'invalid_request' });
    }
  });

  it('a switch off and back on within one minute leaves the campaign on', async () => {
    const r = await rig();
    // TikTok is off on the platform. On, off and on again, all within one practice minute.
    for (const status of ['on', 'off', 'on'] as const) {
      const res = await r.call('POST', '/api/ads/campaigns/ad_0006/status', 'admin', { status });
      expect([res.statusCode, (res.json() as { campaign: { status: string } }).campaign.status]).toEqual([200, status]);
      clockMs += 5 * SECOND;
    }
    expect((await r.platformCampaigns()).find((c) => c.id === 'ad_0006')?.status).toBe('on');
    expect(r.audit().map((a) => a.detail)).toEqual(['{"status":"on"}', '{"status":"off"}', '{"status":"on"}']);
  });
});
