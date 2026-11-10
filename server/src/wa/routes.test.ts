import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WaMeResponse } from '../contracts.js';
import { authCookie, buildTestApp, makeDeps, seedAgent, testEnv, tmpDb, type TestApp } from '../../test/helpers.js';
import { buildApp } from '../app.js';
import { fakeSocketFactory } from './fake-socket.js';
import { createWhatsApp } from './index.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

const ME = '/api/whatsapp/me';
const json = (r: { body: string }): WaMeResponse => JSON.parse(r.body) as WaMeResponse;

describe('/api/whatsapp/me with the sessions fake', () => {
  it.each([
    ['GET', ME],
    ['POST', `${ME}/link`],
    ['POST', `${ME}/unlink`],
  ] as const)('%s %s without a session is 401 and reaches no session', async (method, url) => {
    t = await buildTestApp();
    const res = await t.app.inject({ method, url });
    expect(res.statusCode).toBe(401);
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('the admin drives the business session, never anything named in the request', async () => {
    t = await buildTestApp();
    const cookie = authCookie(t.app, t.db, { role: 'admin' });
    const inject = (method: 'GET' | 'POST', url: string, extra: object = {}) => t!.app.inject({ method, url, headers: { cookie }, ...extra });

    const got = json(await inject('GET', ME));
    expect(got).toMatchObject({ owner: 'business', status: 'unlinked', expected_number: testEnv().WA_BUSINESS_NUMBER, mismatch: false });

    // Whatever owner the query names, the answer is the business session.
    const asked = await inject('GET', `${ME}?owner=agent:5`);
    expect(json(asked)).toMatchObject({ owner: 'business', qr_data_url: null });

    const link = await inject('POST', `${ME}/link?owner=agent:5`, { payload: { owner: 'agent:5', agent_id: 5 } });
    expect(link.statusCode).toBe(200);
    expect(json(link)).toMatchObject({ owner: 'business', status: 'waiting_qr', qr_data_url: 'data:image/png;base64,QR' });

    const unlink = await inject('POST', `${ME}/unlink?owner=agent:5`, { payload: { owner: 'agent:5' } });
    expect(json(unlink)).toMatchObject({ owner: 'business', status: 'unlinked' });
    expect(t.deps.waSessions.calls).toEqual([
      { op: 'link', owner: 'business' },
      { op: 'unlink', owner: 'business' },
    ]);
  });

  it('an agent gets 403 from every WhatsApp session route', async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db, { whatsapp: '+971501110001' });
    const cookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
    for (const [method, url] of [
      ['GET', ME],
      ['POST', `${ME}/link`],
      ['POST', `${ME}/unlink`],
    ] as const) {
      const res = await t.app.inject({ method, url, headers: { cookie } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('expected_number and mismatch: the linked number against WA_BUSINESS_NUMBER', async () => {
    t = await buildTestApp();
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    const get = async () => json(await t!.app.inject({ method: 'GET', url: ME, headers: { cookie: admin } }));

    t.deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+971509999999' });
    expect(await get()).toMatchObject({ expected_number: testEnv().WA_BUSINESS_NUMBER, linked_number: '+971509999999', mismatch: true });

    t.deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: testEnv().WA_BUSINESS_NUMBER });
    expect(await get()).toMatchObject({ linked_number: testEnv().WA_BUSINESS_NUMBER, mismatch: false });
  });

  it('not linked yet means no mismatch', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ method: 'GET', url: ME, headers: { cookie: authCookie(t.app, t.db, { role: 'admin' }) } });
    expect(json(res)).toMatchObject({ linked_number: null, mismatch: false });
  });
});

describe('/api/whatsapp/me over the real sessions', () => {
  it('the admin links the business session, gets its QR, and unlink clears it', async () => {
    const tmp = tmpDb();
    const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }) }, tmp);
    const fake = fakeSocketFactory();
    const wa = createWhatsApp(deps, { socketFactory: fake.factory });
    deps.waSessions = wa.sessions as never;
    deps.waSender = wa.sender as never;
    const app = await buildApp(deps);
    await app.ready();
    const admin = authCookie(app, tmp.db, { role: 'admin' });
    const call = async (method: 'GET' | 'POST', url: string): Promise<WaMeResponse> =>
      json(await app.inject({ method, url, headers: { cookie: admin } }));

    try {
      await call('POST', `${ME}/link`);
      fake.last('business').emit({ type: 'qr', qr: 'business-qr' });
      // QR images render asynchronously; a fixed sleep flaked under full-suite load.
      await vi.waitFor(async () => {
        expect((await call('GET', ME)).qr_data_url).not.toBeNull();
      });
      const view = await call('GET', ME);
      expect(view).toMatchObject({ owner: 'business', status: 'waiting_qr' });
      expect(view.qr_data_url).toMatch(/^data:image\/png;base64,/);

      expect(await call('POST', `${ME}/unlink`)).toMatchObject({ owner: 'business', status: 'unlinked', qr_data_url: null });
    } finally {
      await wa.sessions.stopAll();
      await app.close();
      tmp.cleanup();
    }
  });
});
