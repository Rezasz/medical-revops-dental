import { randomBytes } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, captureLogger, testEnv, type TestApp } from '../../test/helpers.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../integrations/contracts/mockProvider.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { clearSecret, setEnabled, setSecret } from '../integrations/store.js';
import { realNowMs } from '../lib/clock.js';
import { startReviewSync } from '../reputation/sync.js';
import { seedConnectorsFromEnv } from './seed.js';
import { reviewsWebhook } from './webhookHandlers.js';

const apps: TestApp[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of stops.splice(0)) await s();
  for (const a of apps.splice(0)) await a.cleanup();
});

// Stand-ins made at run time, not credentials.
async function setup() {
  const secret = randomBytes(24).toString('hex');
  const captured = captureLogger();
  // A reviews connector at an address nothing answers: a sync it runs fails, which the tests read as "it ran".
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', MOCK_REVIEWS_TOKEN: randomBytes(24).toString('hex'), MOCK_REVIEWS_WEBHOOK_SECRET: secret });
  const t = await buildTestApp({ env, log: captured.log });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const id = t.db.prepare("SELECT id FROM integrations WHERE role = 'reviews'").pluck().get() as number;
  const post = (role: string, raw: string, headers: Record<string, string> = {}, remoteAddress = '127.0.0.1'): Promise<LightMyRequestResponse> =>
    t.app.inject({ method: 'POST', url: `/webhooks/connectors/${role}/mock`, remoteAddress, headers: { 'content-type': 'application/json', ...headers }, payload: raw });
  const signed = (raw: string, key = secret, ts = realNowMs()) => ({ [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(key, ts, raw) });
  return { t, id, secret, post, signed, captured };
}

let n = 0;
const event = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ event_id: `evt_${++n}`, id: 'rv_00042', type: 'review.created', platform: 'google', at: '2026-11-10T17:00:00.000Z', ...over });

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
    expect(refused.json()).toEqual({ error: 'invalid_event', message: 'invalid: type, platform, at' });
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
    // 600 a minute per role, whatever the address (the 413 above was the first): the 601st is 429, while another role is not.
    const statuses: number[] = [];
    for (let i = 0; i < 600; i++) statuses.push((await s.post('reviews', '{}', {}, `10.0.${Math.floor(i / 250)}.${i % 250}`)).statusCode);
    expect(statuses.slice(0, 599).every((code) => code === 401)).toBe(true);
    expect(statuses[599]).toBe(429);
    expect((await s.post('reviews', '{}', {}, '10.9.9.9')).json()).toEqual({ error: 'rate_limited' });
    expect((await s.post('pms', '{}')).statusCode).toBe(404);
  });
});
