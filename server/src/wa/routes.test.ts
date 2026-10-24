import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WaMeResponse, WaSessionView } from '../contracts.js';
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

    // A QR waiting for agent 5 is never served to the admin, whatever the query asks for.
    t.deps.waSessions.views.set('agent:5', { owner: 'agent:5', status: 'waiting_qr', qr_data_url: 'data:image/png;base64,AGENT5QR', linked_number: null });
    const asked = await inject('GET', `${ME}?owner=agent:5`);
    expect(json(asked)).toMatchObject({ owner: 'business', qr_data_url: null });
    expect(asked.body).not.toContain('AGENT5QR');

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

  it('an agent only ever reaches agent:{own id}, whatever the request says', async () => {
    t = await buildTestApp();
    const mine = seedAgent(t.db, { whatsapp: '+971501110001' });
    const other = seedAgent(t.db, { whatsapp: '+971501110002' });
    const cookie = authCookie(t.app, t.db, { role: 'agent', agent_id: mine.id });
    const inject = (method: 'GET' | 'POST', url: string, extra: object = {}) => t!.app.inject({ method, url, headers: { cookie }, ...extra });

    const waiting = (owner: WaSessionView['owner'], qr: string): WaSessionView => ({ owner, status: 'waiting_qr', qr_data_url: qr, linked_number: null });
    t.deps.waSessions.views.set('business', waiting('business', 'data:image/png;base64,BUSINESSQR'));
    t.deps.waSessions.views.set(`agent:${other.id}`, waiting(`agent:${other.id}`, 'data:image/png;base64,OTHERQR'));
    t.deps.waSessions.views.set(`agent:${mine.id}`, waiting(`agent:${mine.id}`, 'data:image/png;base64,MYQR'));
    for (const asked of ['business', `agent:${other.id}`]) {
      const res = await inject('GET', `${ME}?owner=${asked}`);
      expect(json(res)).toMatchObject({ owner: `agent:${mine.id}`, qr_data_url: 'data:image/png;base64,MYQR' });
      expect(res.body).not.toContain('BUSINESSQR');
      expect(res.body).not.toContain('OTHERQR');
    }

    await inject('POST', `${ME}/link?owner=business`, { payload: { owner: 'business' } });
    await inject('POST', `${ME}/link?owner=agent:${other.id}`, { payload: { owner: `agent:${other.id}`, agent_id: other.id } });
    await inject('POST', `${ME}/unlink?owner=business`, { payload: { owner: 'business' } });
    await inject('POST', `${ME}/unlink`, { payload: { owner: `agent:${other.id}` } });
    expect(t.deps.waSessions.calls).toEqual([
      { op: 'link', owner: `agent:${mine.id}` },
      { op: 'link', owner: `agent:${mine.id}` },
      { op: 'unlink', owner: `agent:${mine.id}` },
      { op: 'unlink', owner: `agent:${mine.id}` },
    ]);
    expect(json(await inject('GET', ME)).owner).toBe(`agent:${mine.id}`);
  });

  it("another owner's QR and number never appear in a user's response", async () => {
    t = await buildTestApp();
    const mine = seedAgent(t.db, { whatsapp: '+971501110001' });
    const other = seedAgent(t.db, { whatsapp: '+971501110002' });
    const view = (owner: WaSessionView['owner'], number: string, qr: string | null): WaSessionView => ({
      owner,
      status: qr ? 'waiting_qr' : 'linked',
      qr_data_url: qr,
      linked_number: qr ? null : number,
    });
    t.deps.waSessions.views.set('business', view('business', '+971500000002', 'data:image/png;base64,BUSINESSQR'));
    t.deps.waSessions.views.set(`agent:${other.id}`, view(`agent:${other.id}`, '+971501110002', 'data:image/png;base64,OTHERQR'));
    t.deps.waSessions.views.set(`agent:${mine.id}`, view(`agent:${mine.id}`, '+971501110001', null));
    const cookie = authCookie(t.app, t.db, { role: 'agent', agent_id: mine.id });
    const res = await t.app.inject({ method: 'GET', url: ME, headers: { cookie } });
    expect(res.body).not.toContain('BUSINESSQR');
    expect(res.body).not.toContain('OTHERQR');
    expect(res.body).not.toContain('+971500000002');
    expect(json(res)).toMatchObject({ owner: `agent:${mine.id}`, status: 'linked', linked_number: '+971501110001', mismatch: false });
  });

  it('expected_number and mismatch: the admin against WA_BUSINESS_NUMBER, an agent against their whatsapp', async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db, { whatsapp: '+971501110001' });
    t.deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+971509999999' });
    t.deps.waSessions.views.set(`agent:${agent.id}`, { owner: `agent:${agent.id}`, status: 'linked', qr_data_url: null, linked_number: '+971501110001' });
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    const ag = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });

    expect(json(await t.app.inject({ method: 'GET', url: ME, headers: { cookie: admin } }))).toMatchObject({
      expected_number: testEnv().WA_BUSINESS_NUMBER,
      linked_number: '+971509999999',
      mismatch: true,
    });
    expect(json(await t.app.inject({ method: 'GET', url: ME, headers: { cookie: ag } }))).toMatchObject({
      expected_number: '+971501110001',
      mismatch: false,
    });
    t.deps.waSessions.views.set(`agent:${agent.id}`, { owner: `agent:${agent.id}`, status: 'linked', qr_data_url: null, linked_number: '+971507777777' });
    expect(json(await t.app.inject({ method: 'GET', url: ME, headers: { cookie: ag } })).mismatch).toBe(true);
  });

  it('not linked yet means no mismatch', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ method: 'GET', url: ME, headers: { cookie: authCookie(t.app, t.db, { role: 'admin' }) } });
    expect(json(res)).toMatchObject({ linked_number: null, mismatch: false });
  });
});

describe('/api/whatsapp/me over the real sessions', () => {
  it('each user gets their own QR and only theirs; unlink only affects the caller', async () => {
    const tmp = tmpDb();
    const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }) }, tmp);
    const fake = fakeSocketFactory();
    const wa = createWhatsApp(deps, { socketFactory: fake.factory });
    deps.waSessions = wa.sessions as never;
    deps.waSender = wa.sender as never;
    const app = await buildApp(deps);
    await app.ready();
    const a = seedAgent(tmp.db, { whatsapp: '+971501110001' });
    const b = seedAgent(tmp.db, { whatsapp: '+971501110002' });
    const admin = authCookie(app, tmp.db, { role: 'admin' });
    const ca = authCookie(app, tmp.db, { role: 'agent', agent_id: a.id });
    const cb = authCookie(app, tmp.db, { role: 'agent', agent_id: b.id });
    const call = async (cookie: string, method: 'GET' | 'POST', url: string): Promise<WaMeResponse> =>
      json(await app.inject({ method, url, headers: { cookie } }));

    try {
      await call(admin, 'POST', `${ME}/link`);
      await call(ca, 'POST', `${ME}/link`);
      fake.last('business').emit({ type: 'qr', qr: 'business-qr' });
      fake.last(`agent:${a.id}`).emit({ type: 'qr', qr: 'agent-a-qr' });
      // QR images render asynchronously; a fixed sleep flaked under full-suite load.
      await vi.waitFor(async () => {
        expect((await call(admin, 'GET', ME)).qr_data_url).not.toBeNull();
        expect((await call(ca, 'GET', ME)).qr_data_url).not.toBeNull();
      });

      const adminView = await call(admin, 'GET', ME);
      const aView = await call(ca, 'GET', ME);
      const bView = await call(cb, 'GET', ME);
      expect(adminView).toMatchObject({ owner: 'business', status: 'waiting_qr' });
      expect(aView).toMatchObject({ owner: `agent:${a.id}`, status: 'waiting_qr' });
      expect(adminView.qr_data_url).toMatch(/^data:image\/png;base64,/);
      expect(aView.qr_data_url).toMatch(/^data:image\/png;base64,/);
      expect(aView.qr_data_url).not.toBe(adminView.qr_data_url);
      expect(bView).toMatchObject({ owner: `agent:${b.id}`, status: 'unlinked', qr_data_url: null });

      expect(await call(cb, 'POST', `${ME}/unlink`)).toMatchObject({ owner: `agent:${b.id}`, status: 'unlinked' });
      expect((await call(ca, 'GET', ME)).status).toBe('waiting_qr');
      expect((await call(admin, 'GET', ME)).status).toBe('waiting_qr');
    } finally {
      await wa.sessions.stopAll();
      await app.close();
      tmp.cleanup();
    }
  });

  it('the 26th session is refused with 409 session_limit', async () => {
    const tmp = tmpDb();
    const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }) }, tmp);
    const fake = fakeSocketFactory();
    const wa = createWhatsApp(deps, { socketFactory: fake.factory, maxSessions: 1 });
    deps.waSessions = wa.sessions as never;
    const app = await buildApp(deps);
    const a = seedAgent(tmp.db);
    const admin = authCookie(app, tmp.db, { role: 'admin' });
    const ca = authCookie(app, tmp.db, { role: 'agent', agent_id: a.id });
    try {
      expect((await app.inject({ method: 'POST', url: `${ME}/link`, headers: { cookie: admin } })).statusCode).toBe(200);
      const res = await app.inject({ method: 'POST', url: `${ME}/link`, headers: { cookie: ca } });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body)).toMatchObject({ error: 'session_limit' });
      expect(fake.sockets.has(`agent:${a.id}`)).toBe(false);
    } finally {
      await wa.sessions.stopAll();
      await app.close();
      tmp.cleanup();
    }
  });
});
