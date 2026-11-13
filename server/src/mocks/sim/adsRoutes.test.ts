import { afterEach, describe, expect, it } from 'vitest';
import { AdLeadEvent } from '../../integrations/contracts/ads.js';
import { setClockForTests } from '../../lib/clock.js';
import { createAdsModule } from '../ads/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listAdsOutbox } from '../messaging/outbox.js';
import { simModule } from './routes.js';

const NOW = Date.parse('2026-11-10T10:00:00-07:00');
const running: RunningMocks[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const r of running.splice(0)) await r.close();
});

interface View {
  campaigns: { id: string; platform: string; platform_name: string; type: string; name: string; status: string }[];
  leads: { id: string; campaign_id: string; campaign_name: string; platform_name: string; first_name: string; last_name: string | null; created_at: string; delivery: string }[];
}

async function boot(withAds = true) {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: withAds ? [simModule, createAdsModule()] : [simModule] });
  running.push(m);
  const token = m.ctx.secret('MOCKS_SIMULATOR_TOKEN');
  const api = (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) =>
    fetch(`${m.url}/sim/api/ads${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? token}` }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  return { m, api };
}

describe("the simulator's Ad lead tab", () => {
  it("serves the page under the pages' CSP, and the nav marks it", async () => {
    const { m } = await boot();
    const page = await fetch(`${m.url}/sim/ads`);
    expect(page.status).toBe(200);
    const call = await fetch(`${m.url}/sim/call`);
    expect(page.headers.get('content-security-policy')).toBe(call.headers.get('content-security-policy'));
    const html = await page.text();
    expect(html).toContain('<a href="/sim/ads" aria-current="page">Ad lead</a>');
    expect(html).toContain('<a href="/sim/social">Social</a>');
    // Text goes in as text, never as markup.
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(await (await fetch(`${m.url}/sim`)).text()).toContain('<a href="/sim/ads">Ad lead</a>');
  });

  it('sends a lead form on a campaign, lists it, and queues the signed lead event', async () => {
    const { m, api } = await boot();
    // The page is open; its API needs the simulator token, and no other token will do.
    expect((await api('', { token: null })).status).toBe(401);
    expect((await api('', { token: 'x'.repeat(48) })).status).toBe(401);
    expect((await api('', { token: m.adminToken })).status).toBe(401);
    const lead = { campaign_id: 'ad_0005', first_name: 'Ysolde', last_name: 'Marchetti', phone: '+16235550188', message: 'Do you see new patients on Fridays?', locale: 'en' };
    expect((await api('/lead', { method: 'POST', body: lead, token: null })).status).toBe(401);
    expect(listAdsOutbox(m.ctx)).toEqual([]);

    const first = (await (await api('')).json()) as View;
    expect(first.campaigns.map((c) => [c.id, c.platform_name, c.status])).toEqual([
      ['ad_0001', 'Google Ads', 'on'],
      ['ad_0002', 'Google Ads', 'on'],
      ['ad_0003', 'Google Ads', 'on'],
      ['ad_0004', 'Meta', 'on'],
      ['ad_0005', 'Meta', 'on'],
      ['ad_0006', 'TikTok', 'off'],
      ['ad_0007', 'YouTube', 'on'],
    ]);
    expect(first.leads).toEqual([]);

    const made = await api('/lead', { method: 'POST', body: lead });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    expect(id).toMatch(/^lead_[A-Za-z0-9]{8,40}$/);
    const after = (await (await api('')).json()) as View;
    expect(after.leads).toEqual([
      { id, campaign_id: 'ad_0005', campaign_name: first.campaigns[4]!.name, platform_name: 'Meta', first_name: 'Ysolde', last_name: 'Marchetti', created_at: new Date(NOW).toISOString(), delivery: 'pending' },
    ]);
    // One ad.lead event for the app, carrying the lead as the form sent it.
    const queued = listAdsOutbox(m.ctx);
    expect(queued).toHaveLength(1);
    expect(AdLeadEvent.parse(queued[0]!.event).lead).toEqual({ id, platform: 'meta', created_at: new Date(NOW).toISOString(), ...lead });

    // A Spanish lead with an email and no phone is a lead too.
    expect((await api('/lead', { method: 'POST', body: { campaign_id: 'ad_0004', first_name: 'Ondine', email: 'ondine@example.com', locale: 'es' } })).status).toBe(201);
    expect(listAdsOutbox(m.ctx)).toHaveLength(2);

    // A campaign the account does not hold, and fields that fail: codes and field names only, never the values.
    expect(await (await api('/lead', { method: 'POST', body: { ...lead, campaign_id: 'ad_9999' } })).json()).toEqual({ error: 'not_found' });
    const bad = await api('/lead', { method: 'POST', body: { ...lead, first_name: 'Wobblesnatch', phone: '602-555-0188', locale: 'fr' } });
    expect(bad.status).toBe(400);
    const text = await bad.text();
    expect(JSON.parse(text)).toEqual({ error: 'invalid_request', fields: ['phone', 'locale'] });
    expect(text).not.toContain('Wobblesnatch');
    expect(text).not.toContain('602');
    // The form takes no field the contract does not name.
    const extra = await api('/lead', { method: 'POST', body: { ...lead, date_of_birth: '1990-01-01' } });
    expect(extra.status).toBe(400);
    expect(listAdsOutbox(m.ctx)).toHaveLength(2);
  });

  it('answers unavailable when the ads module is not loaded', async () => {
    const { api } = await boot(false);
    expect((await api('')).status).toBe(503);
    expect((await api('/lead', { method: 'POST', body: { campaign_id: 'ad_0004', first_name: 'Ondine', phone: '+16025550142', locale: 'en' } })).status).toBe(503);
  });
});
