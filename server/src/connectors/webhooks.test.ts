import { randomBytes } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, captureLogger, testEnv, type TestApp } from '../../test/helpers.js';
import { adsWebhook, settleAdLeadSends } from '../ads/leads.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../integrations/contracts/mockProvider.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { clearSecret, setEnabled, setSecret } from '../integrations/store.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { startReviewSync } from '../reputation/sync.js';
import { seedConnectorsFromEnv } from './seed.js';
import { reviewsWebhook, socialWebhook } from './webhookHandlers.js';

const apps: TestApp[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  setClockForTests(null);
  for (const s of stops.splice(0)) await s();
  for (const a of apps.splice(0)) await a.cleanup();
});

// Stand-ins made at run time, not credentials.
async function setup() {
  const secret = randomBytes(24).toString('hex');
  const socialSecret = randomBytes(24).toString('hex');
  const adsSecret = randomBytes(24).toString('hex');
  const captured = captureLogger();
  // A reviews connector at an address nothing answers: a sync it runs fails, which the tests read as "it ran". The
  // social and ads connectors give the other two roles with a handler.
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: 'http://127.0.0.1:9',
    MOCK_REVIEWS_TOKEN: randomBytes(24).toString('hex'),
    MOCK_REVIEWS_WEBHOOK_SECRET: secret,
    MOCK_SOCIAL_TOKEN: randomBytes(24).toString('hex'),
    MOCK_SOCIAL_WEBHOOK_SECRET: socialSecret,
    MOCK_ADS_TOKEN: randomBytes(24).toString('hex'),
    MOCK_ADS_WEBHOOK_SECRET: adsSecret,
  });
  const t = await buildTestApp({ env, log: captured.log });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const id = t.db.prepare("SELECT id FROM integrations WHERE role = 'reviews'").pluck().get() as number;
  const post = (role: string, raw: string, headers: Record<string, string> = {}, remoteAddress = '127.0.0.1'): Promise<LightMyRequestResponse> =>
    t.app.inject({ method: 'POST', url: `/webhooks/connectors/${role}/mock`, remoteAddress, headers: { 'content-type': 'application/json', ...headers }, payload: raw });
  const signed = (raw: string, key = secret, ts = realNowMs()) => ({ [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(key, ts, raw) });
  return { t, id, secret, socialSecret, adsSecret, post, signed, captured };
}

let n = 0;
const event = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ event_id: `evt_${++n}`, id: 'rv_00042', type: 'review.created', platform: 'google', at: '2026-11-10T17:00:00.000Z', ...over });
const socialEvent = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ event_id: `evt_${++n}`, id: 'cm_00042', type: 'comment.created', account_id: 'acct_ig', at: '2026-11-10T17:00:00.000Z', ...over });
// An invented person at a 602 55501xx number.
const adEvent = (over: Record<string, unknown> = {}, lead: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'ad.lead',
    event_id: `evt_${++n}`,
    lead: { id: `lead_w${String(n).padStart(8, '0')}`, campaign_id: 'ad_0004', platform: 'meta', created_at: '2026-11-10T17:00:00.000Z', first_name: 'Wren', phone: '+16025550153', locale: 'en', ...lead },
    ...over,
  });
const drop = (raw: string, key: string, inLead = false): string => {
  const v = JSON.parse(raw) as Record<string, unknown> & { lead: Record<string, unknown> };
  delete (inLead ? v.lead : v)[key];
  return JSON.stringify(v);
};

describe('the connector webhook', () => {
  it('unknown role or no secret is 404; a bad signature 401; a bad body 400 with paths only', async () => {
    const s = await setup();
    const raw = event();
    const notFound = { error: 'not_found' };
    // No such role, a role with no handler, a disabled connector, a connector with no webhook secret: one body.
    for (const role of ['nope', 'pms', '__proto__', 'constructor']) {
      const res = await s.post(role, raw, s.signed(raw));
      expect([res.statusCode, res.json()], role).toEqual([404, notFound]);
    }
    setEnabled(s.t.db, s.id, false);
    expect([(await s.post('reviews', raw, s.signed(raw))).statusCode, (await s.post('reviews', raw, s.signed(raw))).json()]).toEqual([404, notFound]);
    setEnabled(s.t.db, s.id, true);
    clearSecret(s.t.db, s.id, 'webhook_secret');
    expect((await s.post('reviews', raw, s.signed(raw))).json()).toEqual(notFound);

    // With the secret back, every bad signature is one 401.
    setSecret(s.t.db, parseSettingsKey(s.t.deps.env.SETTINGS_KEY), s.id, 'webhook_secret', s.secret);
    const bad = [
      {},
      s.signed(raw, randomBytes(24).toString('hex')),
      s.signed(raw, s.secret, realNowMs() - 400_000),
      s.signed(`${raw} `),
      { ...s.signed(raw), [MOCK_SIGNATURE_HEADER]: 'v1=00' },
    ];
    for (const headers of bad) {
      const res = await s.post('reviews', raw, headers);
      expect([res.statusCode, res.json()]).toEqual([401, { error: 'invalid_signature' }]);
    }

    const wrong = JSON.stringify({ event_id: 'evt_bad', id: 'rv_1', type: 'review.deleted', platform: 'myspace', at: 'Zebracake', author: 'Pell T.' });
    const refused = await s.post('reviews', wrong, s.signed(wrong));
    expect(refused.statusCode).toBe(400);
    // `author` is a key the event does not name (FD-146): the object's own path, `body`, and never the key or its value.
    expect(refused.json()).toEqual({ error: 'invalid_event', message: 'invalid: type, platform, at, body' });
    const notJson = '{"event_id": Zebracake';
    expect((await s.post('reviews', notJson, s.signed(notJson))).json()).toEqual({ error: 'invalid_event', message: 'invalid: body' });
    expect(s.captured.text()).not.toMatch(/Zebracake|Pell|myspace/);
    expect(s.captured.text()).not.toContain(s.secret);
  });

  it('a repeat event is a duplicate; retry is 409', async () => {
    const s = await setup();
    const job = startReviewSync(s.t.deps, 3_600_000, 10);
    stops.push(() => job.stop());
    const ran = () => s.t.db.prepare('SELECT error_class FROM review_sync_state WHERE id = 1').pluck().get() as string | undefined;
    for (let i = 0; i < 300 && ran() === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    s.t.db.prepare('DELETE FROM review_sync_state').run();

    const handle = vi.spyOn(reviewsWebhook, 'handle');
    const raw = event();
    const first = await s.post('reviews', raw, s.signed(raw));
    expect([first.statusCode, first.json()]).toEqual([200, { ok: true }]);
    // The handler nudged the job, which ran a sync 10 ms later (it fails here: nothing answers).
    for (let i = 0; i < 300 && ran() === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    expect(ran()).toBe('unavailable');
    const again = await s.post('reviews', raw, s.signed(raw));
    expect([again.statusCode, again.json()]).toEqual([200, { ok: true, duplicate: true }]);
    expect(handle).toHaveBeenCalledTimes(1);

    // retry is 409 and is not remembered; a throw is 500, logged by class.
    handle.mockResolvedValueOnce('retry');
    const later = event();
    expect([(await s.post('reviews', later, s.signed(later))).statusCode]).toEqual([409]);
    expect((await s.post('reviews', later, s.signed(later))).json()).toEqual({ ok: true });
    handle.mockRejectedValueOnce(new RangeError('Zebracake'));
    const boom = event();
    const failed = await s.post('reviews', boom, s.signed(boom));
    expect([failed.statusCode, failed.json()]).toEqual([500, { error: 'internal' }]);
    expect(s.captured.lines().find((l) => l.msg === 'connector webhook failed')).toMatchObject({ err_class: 'RangeError' });
    expect(s.captured.text()).not.toContain('Zebracake');
  });

  it('413 and 429', async () => {
    const s = await setup();
    const big = event({ id: 'x'.repeat(256 * 1024) });
    expect((await s.post('reviews', big, s.signed(big))).statusCode).toBe(413);
    // 600 a minute per address (the 413 above was the first): its 601st is 429, whatever it asks for.
    const statuses: number[] = [];
    for (let i = 0; i < 600; i++) statuses.push((await s.post(i % 2 ? 'reviews' : 'nope', '{}')).statusCode);
    expect(statuses.slice(0, 599).every((code) => code === 401 || code === 404)).toBe(true);
    expect(statuses[599]).toBe(429);
    const raw = event();
    expect([(await s.post('reviews', raw, s.signed(raw))).statusCode, (await s.post('social', '{}')).json()]).toEqual([429, { error: 'rate_limited' }]);
    // Another address is not held back, signed or not, on the same role.
    expect((await s.post('reviews', '{}', {}, '10.9.9.9')).statusCode).toBe(401);
    expect((await s.post('reviews', raw, s.signed(raw), '10.9.9.9')).json()).toEqual({ ok: true });
    expect((await s.post('pms', '{}', {}, '10.9.9.9')).statusCode).toBe(404);
  });

  it("unsigned requests that fill one address's limit never hold back another address's signed events", async () => {
    const s = await setup();
    const handle = vi.spyOn(reviewsWebhook, 'handle');
    // One address sends 600 unsigned requests in a minute, each 401; its next is 429.
    const statuses: number[] = [];
    for (let i = 0; i < 601; i++) statuses.push((await s.post('reviews', '{}', {}, '10.0.0.66')).statusCode);
    expect(statuses.slice(0, 600).every((code) => code === 401)).toBe(true);
    expect(statuses[600]).toBe(429);
    // The platform, at another address, still gets each signed event through on the same role.
    const answers: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const raw = event();
      const res = await s.post('reviews', raw, s.signed(raw), '10.0.0.7');
      answers.push([res.statusCode, res.json()]);
    }
    expect(answers).toEqual([
      [200, { ok: true }],
      [200, { ok: true }],
      [200, { ok: true }],
    ]);
    expect(handle).toHaveBeenCalledTimes(3);
  });

  it('a role takes 600 signed requests a minute, from any address, and the next is 429', async () => {
    const s = await setup();
    let realMs = realNowMs();
    setClockForTests(() => realMs);
    const handle = vi.spyOn(reviewsWebhook, 'handle');
    const from = ['10.1.0.1', '10.1.0.2', '10.1.0.3'];
    // Unsigned requests from the same addresses never count against the role.
    for (const address of from) for (let i = 0; i < 20; i++) expect((await s.post('reviews', '{}', {}, address)).statusCode).toBe(401);
    const statuses: number[] = [];
    for (let i = 0; i < 600; i++) {
      const raw = event();
      statuses.push((await s.post('reviews', raw, s.signed(raw), from[i % 3])).statusCode);
    }
    expect(statuses.filter((code) => code !== 200)).toEqual([]);
    expect(handle).toHaveBeenCalledTimes(600);

    // The 601st signed request in the minute, from an address that sent nothing yet, is refused before its body is read.
    const raw = event();
    const over = await s.post('reviews', raw, s.signed(raw), '10.1.0.9');
    expect([over.statusCode, over.json()]).toEqual([429, { error: 'rate_limited' }]);
    const bad = '{"event_id": Zebracake';
    expect((await s.post('reviews', bad, s.signed(bad), '10.1.0.9')).statusCode).toBe(429);
    expect(handle).toHaveBeenCalledTimes(600);
    expect(s.captured.lines().filter((l) => l.outcome === 'rate_limited')).toEqual([
      expect.objectContaining({ role: 'reviews', integration_id: s.id, outcome: 'rate_limited', msg: 'connector webhook refused' }),
      expect.objectContaining({ role: 'reviews', integration_id: s.id, outcome: 'rate_limited', msg: 'connector webhook refused' }),
    ]);
    // Another role keeps its own 600.
    const comment = socialEvent();
    expect((await s.post('social', comment, s.signed(comment, s.socialSecret), '10.1.0.9')).json()).toEqual({ ok: true });

    // A minute of real time on, the role takes signed requests again, and the refused event was never remembered.
    realMs += 60_000;
    const again = s.signed(raw);
    expect([(await s.post('reviews', raw, again, '10.1.0.9')).statusCode, (await s.post('reviews', raw, again, '10.1.0.9')).json()]).toEqual([200, { ok: true, duplicate: true }]);
    expect(handle).toHaveBeenCalledTimes(601);
    expect(s.captured.text()).not.toContain('Zebracake');
  });

  it('a signed ads, reviews or social event with a key its schema does not name is 400, and nothing is stored', async () => {
    const s = await setup();
    const handles = [vi.spyOn(reviewsWebhook, 'handle'), vi.spyOn(socialWebhook, 'handle'), vi.spyOn(adsWebhook, 'handle')];
    const secretOf = (role: string): string => (role === 'social' ? s.socialSecret : role === 'ads' ? s.adsSecret : s.secret);
    const cases: [role: string, raw: string, fields: string, clean: string][] = [];
    const add = (role: string, raw: string, fields: string, inLead = false): void => {
      cases.push([role, raw, fields, drop(raw, 'audience', inLead)]);
    };
    add('reviews', event({ audience: 'Zebracake' }), 'body');
    add('social', socialEvent({ audience: 'Zebracake' }), 'body');
    add('ads', adEvent({ audience: 'Zebracake' }), 'body');
    add('ads', adEvent({}, { audience: ['+16025550199'] }), 'lead', true);
    const stored = (): number[] =>
      ['ad_leads', 'conversations', 'conversation_messages', 'conversation_events', 'web_requests', 'attributions'].map((table) => s.t.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number);
    const before = stored();

    for (const [role, raw, fields] of cases) {
      const res = await s.post(role, raw, s.signed(raw, secretOf(role)));
      expect([res.statusCode, res.json()], `${role} ${fields}`).toEqual([400, { error: 'invalid_event', message: `invalid: ${fields}` }]);
    }
    await settleAdLeadSends(s.t.deps);
    for (const h of handles) expect(h).not.toHaveBeenCalled();
    expect(stored()).toEqual(before);
    expect(s.captured.lines().filter((l) => l.outcome === 'invalid_event').map((l) => [l.role, l.fields])).toEqual([
      ['reviews', 'body'],
      ['social', 'body'],
      ['ads', 'body'],
      ['ads', 'lead'],
    ]);
    // Field paths only: neither the key nor its value reaches a log line.
    expect(s.captured.text()).not.toMatch(/Zebracake|audience|5550199/);

    // The same events without the key are taken under the same event ids: the key alone was refused, and nothing was
    // remembered as handled.
    for (const [role, , fields, clean] of cases.slice(0, 3)) {
      const res = await s.post(role, clean, s.signed(clean, secretOf(role)));
      expect([res.statusCode, res.json()], `${role} ${fields}`).toEqual([200, { ok: true }]);
    }
    await settleAdLeadSends(s.t.deps);
    expect(handles.map((h) => h.mock.calls.length)).toEqual([1, 1, 1]);
    expect(s.t.db.prepare('SELECT COUNT(*) FROM ad_leads').pluck().get()).toBe(1);
  });
});
