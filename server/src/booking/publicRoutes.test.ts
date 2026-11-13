// Part 1's own tests of the public booking API. The contract's two titles (the pages' frames) are Part 2's.
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { whenLabel } from '../actions/slots.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks } from '../mocks/harness.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules, saveSchedulingRules } from '../scheduling/rules.js';
import { issueSlotToken, readSlotToken } from './publicRoutes.js';
import { seedForms } from '../forms/seed.js';
import { seedSite } from '../site/seed.js';

const SITE = 'site.prima.example.test';
const APP = 'prima.example.test';
const TODAY = '2026-11-10';
const TOMORROW = '2026-11-11';
const MINUTE = 60_000;
let clockMs = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

async function rig(): Promise<TestApp> {
  clockMs = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const inner: ChannelRegistry = t.deps.channels;
  const sms: ChannelProvider = { channel: 'sms', integrationId: 0, from: '+16025550100', send: async () => ({ provider_message_id: 'sms_1' }) };
  t.deps.channels = { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
  const rules = getSchedulingRules(t.db);
  saveSchedulingRules(t.db, { ...rules, types: rules.types.map((x) => (x.type === 'emergency' ? { ...x, self_bookable: true } : x.type === 'new_patient_exam' ? { ...x, self_bookable: false } : x)) });
  return t;
}

const on = (t: TestApp, host: string, method: 'GET' | 'POST', url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: { host }, remoteAddress: '203.0.113.20', ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const person = { first_name: 'Wren', last_name: 'Abernathy', date_of_birth: '1991-05-05', phone: '(602) 555-0171', consent: true };

describe('the public booking API', () => {
  it('answers on the site host only, never cached', async () => {
    const t = await rig();
    const routes: ['GET' | 'POST', string, unknown?][] = [
      ['GET', '/api/public/booking/types'],
      ['POST', '/api/public/booking/slots', { type: 'prophy', from: TOMORROW }],
      ['POST', '/api/public/booking/holds', { slot_token: 'x.y', ...person }],
      ['GET', '/api/public/booking/holds/bh_AAAAAAAAAAAAAAAAAAAAAA'],
    ];
    const seen = [];
    for (const [method, url, body] of routes) {
      const app = await on(t, APP, method, url, body);
      const site = await on(t, SITE, method, url, body);
      seen.push([url, app.statusCode, site.statusCode, site.headers['cache-control']]);
    }
    expect(seen).toEqual([
      ['/api/public/booking/types', 404, 200, 'no-store'],
      ['/api/public/booking/slots', 404, 200, 'no-store'],
      ['/api/public/booking/holds', 404, 410, 'no-store'],
      ['/api/public/booking/holds/bh_AAAAAAAAAAAAAAAAAAAAAA', 404, 404, 'no-store'],
    ]);
  });

  it('lists only self-bookable types, and finds at most 12 times as tokens with labels', async () => {
    const t = await rig();
    const types = await on(t, SITE, 'GET', '/api/public/booking/types');
    expect(types.statusCode).toBe(200);
    expect(types.json()).toEqual({
      types: [
        { type: 'prophy', label: 'Cleaning', minutes: 60, emergency: false },
        { type: 'emergency', label: 'Emergency visit', minutes: 30, emergency: true },
        { type: 'consult', label: 'Consultation', minutes: 30, emergency: false },
      ],
      phone: readablePhone(getPracticeProfile(t.db).phone),
      fictional: true,
    });
    // A type the practice switched off, or one that needs a plan, is not found.
    expect((await on(t, SITE, 'POST', '/api/public/booking/slots', { type: 'crown_prep' })).statusCode).toBe(404);
    expect((await on(t, SITE, 'POST', '/api/public/booking/slots', { type: 'new_patient_exam' })).statusCode).toBe(404);
    expect((await on(t, SITE, 'POST', '/api/public/booking/slots', { type: 'prophy', from: '2026-02-30' })).statusCode).toBe(400);

    const res = await on(t, SITE, 'POST', '/api/public/booking/slots', { type: 'prophy' });
    const { slots } = res.json() as { slots: { slot_token: string; label: string; date: string }[] };
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.length).toBeLessThanOrEqual(12);
    clockMs += 3_000;
    for (const s of slots) {
      const read = readSlotToken(t.deps.env, s.slot_token);
      expect(read).toMatchObject({ type: 'prophy', date: s.date });
      expect(s.label).toBe(whenLabel(read!));
      // The provider is in the token, never in what the page shows.
      expect(Object.keys(s).sort()).toEqual(['date', 'label', 'slot_token']);
    }
  });

  it('a slot token is ours, never from the future, and past 30 minutes is refused', async () => {
    const t = await rig();
    const slot = { type: 'prophy' as const, date: TOMORROW, start: '09:00', end: '10:00', provider_id: 'prov_1' };
    const at = realNowMs();
    const token = issueSlotToken(t.deps.env, slot, at);
    expect(readSlotToken(t.deps.env, token, at + 3_000)).toEqual(slot);
    expect(readSlotToken(t.deps.env, token, at + 30 * MINUTE)).toEqual(slot);
    expect(readSlotToken(t.deps.env, token, at + 30 * MINUTE + 1)).toBeNull();
    expect(readSlotToken(t.deps.env, token, at - 1)).toBeNull();
    expect(readSlotToken(t.deps.env, issueSlotToken(t.deps.env, slot, at + 30 * MINUTE), at + 3_000)).toBeNull();
    const [payload, mac] = token.split('.') as [string, string];
    const other = Buffer.from(JSON.stringify({ ...slot, start: '11:00', end: '12:00', issued_ms: at })).toString('base64url');
    expect(readSlotToken(t.deps.env, `${other}.${mac}`, at + 3_000)).toBeNull();
    expect(readSlotToken(t.deps.env, `${payload}.${mac.slice(0, -2)}`, at + 3_000)).toBeNull();
    expect(readSlotToken(testEnv({ SETTINGS_KEY: Buffer.alloc(32, 7).toString('base64') }), token, at + 3_000)).toBeNull();

    // Through the route: a token 30 minutes and a millisecond old holds nothing.
    clockMs = at + 30 * MINUTE + 1;
    const late = await on(t, SITE, 'POST', '/api/public/booking/holds', { slot_token: token, ...person });
    expect(late.statusCode).toBe(410);
    expect(late.json()).toEqual({ error: 'slot_expired' });
  });

  it('a body over 8 KB is refused, and so is a field outside the form or a hold without consent', async () => {
    const t = await rig();
    const big = await t.app.inject({
      method: 'POST',
      url: '/api/public/booking/holds',
      headers: { host: SITE, 'content-type': 'application/json' },
      payload: JSON.stringify({ slot_token: 'x.y', ...person, utm: { pad: 'x'.repeat(8200) } }),
    });
    expect([big.statusCode, big.headers['cache-control']]).toEqual([413, 'no-store']);
    const cases: [Record<string, unknown>, string][] = [
      [{ ...person, consent: false }, 'consent'],
      [{ ...person, first_name: 'R2-D2' }, 'first_name'],
      [{ ...person, last_name: 'x'.repeat(41) }, 'last_name'],
      [{ ...person, date_of_birth: '2026-11-11' }, 'date_of_birth'],
      [{ ...person, date_of_birth: '1900-01-01' }, 'date_of_birth'],
      [{ ...person, phone: '+447700900123' }, 'phone'],
      [{ ...person, phone: '(800) 555-0100' }, 'phone'],
      [{ ...person, patient_id: 'pat_1' }, ''],
    ];
    const seen = [];
    for (const [body, field] of cases) {
      const res = await on(t, SITE, 'POST', '/api/public/booking/holds', { slot_token: 'x.y', ...body });
      seen.push([field, res.statusCode, (res.json() as { error: string }).error]);
    }
    expect(seen).toEqual(cases.map(([, field]) => [field, 400, 'invalid']));
    expect(t.db.prepare('SELECT COUNT(*) FROM booking_holds').pluck().get()).toBe(0);
  });

  it("the hold's status reads only waiting, done or expired", async () => {
    const t = await rig();
    const found = await on(t, SITE, 'POST', '/api/public/booking/slots', { type: 'prophy', from: TOMORROW });
    expect(found.statusCode).toBe(200);
    const slots = found.json() as { slots: { slot_token: string; label: string }[] };
    clockMs += 3_000;
    const made = await on(t, SITE, 'POST', '/api/public/booking/holds', { slot_token: slots.slots[0]!.slot_token, ...person });
    expect(made.statusCode).toBe(200);
    const id = (made.json() as { hold: string }).hold;
    const status = async () => {
      const res = await on(t, SITE, 'GET', `/api/public/booking/holds/${id}`);
      return { code: res.statusCode, cache: res.headers['cache-control'], ...(res.json() as object) };
    };
    const label = slots.slots[0]!.label;
    const seen: Record<string, unknown> = {};
    const states = ['pending', 'claimed', 'booked', 'declined', 'taken', 'needs_team', 'failed', 'expired'];
    for (const s of states) {
      t.db.prepare('UPDATE booking_holds SET state = ? WHERE public_id = ?').run(s, id);
      seen[s] = await status();
    }
    const read = (state: string) => ({ code: 200, cache: 'no-store', state, label });
    expect(seen).toEqual({
      pending: read('waiting'),
      claimed: read('waiting'),
      booked: read('done'),
      declined: read('done'),
      taken: read('done'),
      needs_team: read('done'),
      failed: read('done'),
      expired: read('expired'),
    });
    // Pending past its time, before the sweep: expired.
    t.db.prepare("UPDATE booking_holds SET state = 'pending' WHERE public_id = ?").run(id);
    clockMs += 10 * MINUTE;
    expect(await status()).toEqual(read('expired'));
    // Not a hold id: a bad request, and nothing read; a well-formed id that is no hold: not found.
    expect((await on(t, SITE, 'GET', '/api/public/booking/holds/12')).statusCode).toBe(400);
    expect((await on(t, SITE, 'GET', '/api/public/booking/holds/:hold')).statusCode).toBe(400);
    expect((await on(t, SITE, 'GET', `/api/public/booking/holds/bh_${'B'.repeat(22)}`)).statusCode).toBe(404);
  });
});

describe('the embed (Part 2)', () => {
  async function embedRig(): Promise<{ t: TestApp; admin: string; staff: string }> {
    setClockForTests(() => zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime());
    const t = await buildTestApp();
    cleanups.push(() => t.cleanup());
    seedSite(t.db);
    seedForms(t.db);
    const a = seedAgent(t.db, { role: 'admin', first_name: 'Ottoline', last_name: 'Vasquez', email: 'ottoline.vasquez@example.com' });
    const s = seedAgent(t.db, { role: 'staff', first_name: 'Perrin', last_name: 'Holloway', email: 'perrin.holloway@example.com' });
    return {
      t,
      admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: a.id, role: 'admin' }),
      staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: s.id, role: 'staff' }),
    };
  }
  const putOrigins = (t: TestApp, cookie: string, origins: unknown) =>
    t.app.inject({ method: 'PUT', url: '/api/booking/embed-origins', headers: { host: APP, cookie }, payload: { origins } as Record<string, unknown> });
  const ancestors = (csp: unknown): string => /frame-ancestors ([^;]*)/.exec(String(csp))?.[1] ?? '(none)';

  it('embeddable pages list the allowed origins in frame-ancestors; other pages say none', async () => {
    const { t, admin } = await embedRig();
    const embeddable = ['/widget', '/widget?embed=1&page=embed', '/book', '/book?embed=1', '/forms/contact', '/forms/new-patient?embed=1'];
    const others = ['/', '/new-patients', '/no-such-page', '/robots.txt', '/sitemap.xml'];
    const read = async (urls: string[]) => Promise.all(urls.map(async (u) => [u, ancestors((await on(t, SITE, 'GET', u)).headers['content-security-policy'])]));

    // Before any site is listed: the site itself only.
    expect(await read(embeddable)).toEqual(embeddable.map((u) => [u, "'self'"]));
    expect((await putOrigins(t, admin, ['https://www.kestrel-family.example', 'https://partner.example.net:8443'])).statusCode).toBe(200);
    const listed = "'self' https://www.kestrel-family.example https://partner.example.net:8443";
    expect(await read(embeddable)).toEqual(embeddable.map((u) => [u, listed]));
    expect(await read(others)).toEqual(others.map((u) => [u, "'none'"]));

    // A host outside the list never widens the policy, and is never the one a frame posts its height to.
    const asked = await on(t, SITE, 'GET', `/book?embed=1&host=${encodeURIComponent('https://elsewhere.example')}`);
    expect(ancestors(asked.headers['content-security-policy'])).toBe(listed);
    expect(asked.body).not.toContain('elsewhere.example');
    const host = await on(t, SITE, 'GET', `/forms/contact?embed=1&host=${encodeURIComponent('https://partner.example.net:8443')}`);
    expect(host.body).toContain('data-host="https://partner.example.net:8443"');
    // A value written around the API is re-checked on the way out.
    t.db.prepare("UPDATE settings SET value = ? WHERE key = 'site_embed_origins'").run(JSON.stringify(['*', 'https://ok.example', "https://x.example 'unsafe-inline'"]));
    expect(ancestors((await on(t, SITE, 'GET', '/widget')).headers['content-security-policy'])).toBe("'self' https://ok.example");
    // An unknown or switched-off form has no page.
    expect((await on(t, SITE, 'GET', '/forms/nope')).statusCode).toBe(404);

    // embed.js: the site host only, readable from any site, at most 4 KB.
    const js = await on(t, SITE, 'GET', '/embed.js');
    expect([js.statusCode, js.headers['cross-origin-resource-policy'], String(js.headers['content-type'])]).toEqual([200, 'cross-origin', 'text/javascript; charset=utf-8']);
    expect(Buffer.byteLength(js.body)).toBeLessThanOrEqual(4096);
    expect((await on(t, APP, 'GET', '/embed.js')).statusCode).toBe(404);
  });

  it('embed origins must be exact https origins, at most 10', async () => {
    const { t, admin, staff } = await embedRig();
    const bad = [
      ['http://www.kestrel-family.example'],
      ['https://www.kestrel-family.example/'],
      ['https://www.kestrel-family.example/book'],
      ['https://*.kestrel-family.example'],
      ['https://WWW.Kestrel-Family.example'],
      ['https://user@kestrel-family.example'],
      ['https://kestrel-family.example', 'https://kestrel-family.example'],
      ["https://kestrel-family.example 'unsafe-inline'"],
      ['*'],
      Array.from({ length: 11 }, (_, i) => `https://site${i}.example`),
    ];
    for (const origins of bad) {
      const r = await putOrigins(t, admin, origins);
      expect([String(origins[0]), r.statusCode, r.json<{ error: string }>().error]).toEqual([String(origins[0]), 400, 'invalid']);
    }
    expect((await putOrigins(t, staff, ['https://kestrel-family.example'])).statusCode).toBe(403);
    const ten = Array.from({ length: 10 }, (_, i) => `https://site${i}.example${i === 9 ? ':8443' : ''}`);
    const ok = await putOrigins(t, admin, ten);
    expect([ok.statusCode, ok.json()]).toEqual([200, { origins: ten }]);
    const settings = await t.app.inject({ method: 'GET', url: '/api/booking/settings', headers: { host: APP, cookie: staff } });
    expect(settings.json<{ embed_origins: string[] }>().embed_origins).toEqual(ten);
    expect(t.db.prepare("SELECT action, detail FROM audit_log WHERE action = 'settings.change'").all()).toEqual([{ action: 'settings.change', detail: '{"key":"site_embed_origins"}' }]);
  });
});
