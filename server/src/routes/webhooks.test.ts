import { afterEach, describe, expect, it } from 'vitest';
import type { AppDeps } from '../deps.js';
import { createPortals } from '../portals/index.js';
import { buildTestApp, captureLogger, type TestApp } from '../../test/helpers.js';

const ROUTES = [
  { url: '/webhooks/bayut', source: 'bayut', secret: 'bayut-secret', other: 'pf-secret' },
  { url: '/webhooks/propertyfinder', source: 'propertyfinder', secret: 'pf-secret', other: 'bayut-secret' },
] as const;

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

describe.each(ROUTES)('POST $url', ({ url, source, secret, other }) => {
  const body = { hello: 'world' };

  it('accepts the secret in X-Webhook-Secret', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ method: 'POST', url, headers: { 'x-webhook-secret': secret }, payload: body });
    expect(res.statusCode).toBe(202);
    expect(t.deps.portals.received).toEqual([{ source, payload: body }]);
  });

  it('accepts the secret in ?token=', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ method: 'POST', url: `${url}?token=${secret}`, payload: body });
    expect(res.statusCode).toBe(202);
    expect(t.deps.portals.received).toHaveLength(1);
  });

  it.each([
    ['a wrong header', { headers: { 'x-webhook-secret': 'nope' }, query: '' }],
    ['a wrong token', { headers: {}, query: '?token=nope' }],
    ['no secret at all', { headers: {}, query: '' }],
    ['an empty header', { headers: { 'x-webhook-secret': '' }, query: '' }],
    ['an empty token', { headers: {}, query: '?token=' }],
    ['a secret that is a prefix of the real one', { headers: {}, query: '?token=bayut' }],
    ['a longer secret that starts with the real one', { headers: { 'x-webhook-secret': 'bayut-secret-and-more' }, query: '' }],
    ['a wrong header even with the correct token', { headers: { 'x-webhook-secret': 'nope' }, query: `?token=${secret}` }],
    ['the other portal secret', { headers: { 'x-webhook-secret': other }, query: '' }],
    ['the other portal secret as token', { headers: {}, query: `?token=${other}` }],
    ['a repeated token parameter', { headers: {}, query: `?token=${secret}&token=${secret}` }],
  ] as const)('answers 401 and never receives for %s', async (_name, { headers, query }) => {
    // 'a secret that is a prefix' is only a prefix for bayut; for pf it is simply wrong, still 401.
    t = await buildTestApp();
    const res = await t.app.inject({ method: 'POST', url: `${url}${query}`, headers, payload: body });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'unauthorized' });
    expect(t.deps.portals.received).toHaveLength(0);
  });

  it('returns the status the service decided', async () => {
    t = await buildTestApp();
    t.deps.portals.receive = async () => ({ status: 200, lead_id: 5 });
    const res = await t.app.inject({ method: 'POST', url, headers: { 'x-webhook-secret': secret }, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, lead_id: 5 });
  });

  it('never logs the token', async () => {
    const cap = captureLogger();
    t = await buildTestApp({ log: cap.log });
    await t.app.inject({ method: 'POST', url: `${url}?token=${secret}`, payload: body });
    await t.app.inject({ method: 'POST', url: `${url}?token=wrong-guess-value`, payload: body });
    expect(cap.text()).not.toContain(secret);
    expect(cap.text()).not.toContain('wrong-guess-value');
  });
});

describe('the real service behind the route', () => {
  it('stores an unreadable payload in portal_inbox and answers 202', async () => {
    t = await buildTestApp();
    const appDeps: AppDeps = t.deps;
    appDeps.portals = createPortals(appDeps);
    const res = await t.app.inject({
      method: 'POST',
      url: '/webhooks/bayut',
      headers: { 'x-webhook-secret': 'bayut-secret' },
      payload: { some: 'shape' },
    });
    expect(res.statusCode).toBe(202);
    expect(t.db.prepare('SELECT COUNT(*) FROM portal_inbox').pluck().get()).toBe(1);
  });

  it('answers while Bitrix never responds (reply fast)', async () => {
    t = await buildTestApp();
    t.deps.bitrix.ensureLead = () => new Promise<void>(() => {});
    const appDeps: AppDeps = t.deps;
    appDeps.portals = createPortals(appDeps, {
      parsers: {
        bayut: () => ({
          source: 'bayut',
          external_id: 'x1',
          name: null,
          phone: '+971501234567',
          email: null,
          message: 'hi',
          listing_ref: null,
          portal_agent_ref: null,
          category: null,
        }),
        propertyfinder: () => null,
      },
    });
    const res = await Promise.race([
      t.app.inject({ method: 'POST', url: '/webhooks/bayut', headers: { 'x-webhook-secret': 'bayut-secret' }, payload: { a: 1 } }),
      new Promise<null>((r) => setTimeout(() => r(null), 3_000)),
    ]);
    expect(res?.statusCode).toBe(200);
  });
});
