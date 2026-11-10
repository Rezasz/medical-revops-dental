import cookie from '@fastify/cookie';
import bcrypt from 'bcryptjs';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { SESSION_COOKIE } from '../contracts.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';

let t: TestApp;
afterEach(async () => t.cleanup());

const DAY_S = 86_400;
let ipSeq = 0;
// A fresh client address per test keeps the per-IP login limits out of tests that are not about them.
const freshIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

const adminLogin = (body: unknown, remoteAddress = freshIp()) =>
  t.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: body as object, remoteAddress });
const agentLogin = (body: unknown, remoteAddress = freshIp()) =>
  t.app.inject({ method: 'POST', url: '/api/auth/agent/login', payload: body as object, remoteAddress });
const me = (cookie?: string) => t.app.inject({ url: '/api/auth/me', headers: cookie ? { cookie } : {} });

function sessionCookie(res: LightMyRequestResponse) {
  const c = res.cookies.find((x) => x.name === SESSION_COOKIE);
  expect(c, 'session cookie set').toBeDefined();
  return { ...c!, header: `${SESSION_COOKIE}=${c!.value}` };
}
const sessionRows = () => t.db.prepare('SELECT id, role, agent_id, expires_at FROM sessions').all() as {
  id: string;
  role: string;
  agent_id: number | null;
  expires_at: string;
}[];
const ADMIN = { username: 'admin', password: 'correct horse battery staple' };

describe('POST /api/auth/admin/login', () => {
  it('signs the admin in with a signed, httpOnly, sameSite=lax cookie and a 7-day session', async () => {
    t = await buildTestApp();
    const before = Date.now();
    const res = await adminLogin(ADMIN);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user: { kind: 'owner' }, name: null });
    const c = sessionCookie(res);
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(c.path).toBe('/');
    expect(c.secure).toBeFalsy();
    expect(c.maxAge).toBe(7 * DAY_S);
    const rows = sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.role).toBe('admin');
    // The cookie carries the signed session id, never the bare id.
    expect(c.value).not.toBe(rows[0]!.id);
    expect(t.app.unsignCookie(c.value)).toEqual({ valid: true, renew: false, value: rows[0]!.id });
    expect(rows[0]!.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ttl = Date.parse(rows[0]!.expires_at) - before;
    expect(ttl).toBeGreaterThanOrEqual(7 * DAY_S * 1000 - 1000);
    expect(ttl).toBeLessThanOrEqual(7 * DAY_S * 1000 + 5000);
    expect((await me(c.header)).json()).toEqual({ user: { kind: 'owner' }, name: null });
  });

  it('marks the cookie secure in production', async () => {
    t = await buildTestApp({ env: testEnv({ NODE_ENV: 'production' }) });
    const res = await adminLogin(ADMIN);
    expect(res.statusCode).toBe(200);
    expect(sessionCookie(res).secure).toBe(true);
  });

  it('answers 401 for a wrong password or username, without a session', async () => {
    t = await buildTestApp();
    for (const body of [
      { ...ADMIN, password: 'wrong' },
      { ...ADMIN, username: 'root' },
      { username: '', password: '' },
    ]) {
      const res = await adminLogin(body);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: 'invalid_credentials' });
      expect(res.cookies.find((x) => x.name === SESSION_COOKIE)).toBeUndefined();
    }
    expect(sessionRows()).toEqual([]);
  });

  it('rejects a malformed body with 400', async () => {
    t = await buildTestApp();
    expect((await adminLogin({ username: 'admin' })).statusCode).toBe(400);
    expect((await adminLogin({ username: { $ne: 1 }, password: 'x' })).statusCode).toBe(400);
  });

  it('rate-limits sign-in per IP with 429', async () => {
    t = await buildTestApp();
    const ip = freshIp();
    for (let i = 0; i < 10; i++) expect((await adminLogin({ ...ADMIN, password: 'wrong' }, ip)).statusCode).toBe(401);
    const limited = await adminLogin(ADMIN, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
    expect(sessionRows()).toEqual([]);
    // Another address is unaffected.
    expect((await adminLogin(ADMIN)).statusCode).toBe(200);
  });
});

describe('POST /api/auth/agent/login', () => {
  const hash = (pin: string) => bcrypt.hashSync(pin, 4);

  it('signs an agent in with number + PIN for 30 days', async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db, { whatsapp: '+16025551122', pin_hash: hash('0042') });
    const before = Date.now();
    const res = await agentLogin({ whatsapp: '(602) 555-1122', pin: '0042' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toEqual({ user: { kind: 'staff', staff_id: agent.id, role: 'staff' }, name: `${agent.first_name} ${agent.last_name}` });
    expect(JSON.stringify(body)).not.toContain('pin_hash');
    expect(JSON.stringify(body)).not.toContain('$2');
    const c = sessionCookie(res);
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(c.maxAge).toBe(30 * DAY_S);
    const rows = sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: 'agent', agent_id: agent.id });
    const ttl = Date.parse(rows[0]!.expires_at) - before;
    expect(ttl).toBeGreaterThanOrEqual(30 * DAY_S * 1000 - 1000);
    expect(ttl).toBeLessThanOrEqual(30 * DAY_S * 1000 + 5000);
    expect((await me(c.header)).json()).toEqual({ user: { kind: 'staff', staff_id: agent.id, role: 'staff' }, name: `${agent.first_name} ${agent.last_name}` });
  });

  it('answers unknown number, wrong PIN, voided PIN and inactive agent identically', async () => {
    t = await buildTestApp();
    const good = seedAgent(t.db, { pin_hash: hash('1234') });
    const voided = seedAgent(t.db, { pin_hash: null });
    const inactive = seedAgent(t.db, { pin_hash: hash('1234'), active: false });
    const answers = [];
    for (const body of [
      { whatsapp: good.whatsapp, pin: '9999' },
      { whatsapp: '+971509999999', pin: '1234' },
      { whatsapp: 'garbage', pin: '1234' },
      { whatsapp: voided.whatsapp, pin: '1234' },
      { whatsapp: inactive.whatsapp, pin: '1234' },
    ]) {
      const res = await agentLogin(body);
      answers.push({ status: res.statusCode, body: res.body, cookie: res.cookies.length });
    }
    expect(answers[0]).toEqual({ status: 401, body: answers[0]!.body, cookie: 0 });
    expect(JSON.parse(answers[0]!.body)).toMatchObject({ error: 'invalid_credentials' });
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(sessionRows()).toEqual([]);
  });

  it('locks after the 5th wrong PIN and refuses the 6th attempt even with the right PIN', async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db, { pin_hash: hash('1234') });
    for (let i = 0; i < 4; i++) expect((await agentLogin({ whatsapp: agent.whatsapp, pin: '0000' })).statusCode).toBe(401);
    const fifth = await agentLogin({ whatsapp: agent.whatsapp, pin: '0000' });
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toEqual({ error: 'locked', message: expect.stringMatching(/15 minutes/) });
    const sixth = await agentLogin({ whatsapp: agent.whatsapp, pin: '1234' });
    expect(sixth.statusCode).toBe(423);
    expect(sixth.json()).toMatchObject({ error: 'locked' });
    expect(sixth.cookies.find((x) => x.name === SESSION_COOKIE)).toBeUndefined();
    expect(sessionRows()).toEqual([]);
  });

  it('tells the agent when the 3rd lockout in 24 h voided the PIN', async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db, { pin_hash: hash('1234') });
    // Two earlier lockouts within the last 24 h.
    const recent = [new Date(Date.now() - 3_600_000).toISOString(), new Date(Date.now() - 1_800_000).toISOString()];
    t.db.prepare('UPDATE agents SET pin_lockouts_24h = ?, pin_failed_count = 4 WHERE id = ?').run(JSON.stringify(recent), agent.id);
    const res = await agentLogin({ whatsapp: agent.whatsapp, pin: '0000' });
    expect(res.statusCode).toBe(423);
    expect(res.json()).toEqual({ error: 'pin_void', message: expect.stringMatching(/admin/) });
    expect((await agentLogin({ whatsapp: agent.whatsapp, pin: '1234' })).statusCode).toBe(401);
  });

  it('rate-limits agent sign-in per IP with 429', async () => {
    t = await buildTestApp();
    const ip = freshIp();
    for (let i = 0; i < 10; i++) expect((await agentLogin({ whatsapp: '+971509999999', pin: '0000' }, ip)).statusCode).toBe(401);
    const limited = await agentLogin({ whatsapp: '+971509999999', pin: '0000' }, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
  });

  it('rejects a malformed body with 400', async () => {
    t = await buildTestApp();
    expect((await agentLogin({ whatsapp: '+971501234567' })).statusCode).toBe(400);
    expect((await agentLogin({ whatsapp: { $gt: '' }, pin: '1234' })).statusCode).toBe(400);
  });
});

describe('sessions', () => {
  it('GET /api/auth/me answers 401 when signed out, expired or forged', async () => {
    t = await buildTestApp();
    expect((await me()).statusCode).toBe(401);
    const expired = authCookie(t.app, t.db, { role: 'admin' }, -1000);
    expect((await me(expired)).statusCode).toBe(401);
    const good = authCookie(t.app, t.db, { role: 'admin' });
    expect((await me(good.replace(/\.[^.]+$/, '.forged'))).statusCode).toBe(401);
    expect((await me(good)).json()).toEqual({ user: { kind: 'owner' }, name: null });
  });

  it('refuses a valid session id sent unsigned or signed with another secret', async () => {
    t = await buildTestApp();
    const good = authCookie(t.app, t.db, { role: 'admin' });
    const id = sessionRows()[0]!.id;
    expect((await me(good)).statusCode).toBe(200);
    expect((await me(`${SESSION_COOKIE}=${id}`)).statusCode).toBe(401);
    const otherSecret = 'another-session-secret-that-is-long-enough-987654';
    expect((await me(`${SESSION_COOKIE}=${cookie.sign(id, otherSecret)}`)).statusCode).toBe(401);
  });

  it('a session stops working when it expires', async () => {
    t = await buildTestApp();
    const cookie = authCookie(t.app, t.db, { role: 'admin' });
    expect((await me(cookie)).statusCode).toBe(200);
    t.db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1).toISOString());
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('a demo-time jump does not expire a session', async () => {
    t = await buildTestApp();
    try {
      const c = sessionCookie(await adminLogin(ADMIN));
      expect((await me(c.header)).statusCode).toBe(200);
      setDemoOffsetMs(40 * 86_400_000);
      expect((await me(c.header)).statusCode).toBe(200);
    } finally {
      setClockForTests(null);
      setDemoOffsetMs(0);
    }
  });

  // Security timers read real time (spec §6.14): the demo offset must neither write nor lift an expiry.
  describe('under a demo-time offset', () => {
    const DAY_MS = 86_400_000;
    const BASE = Date.parse('2026-11-10T14:00:00.000Z');
    afterEach(() => {
      setClockForTests(null);
      setDemoOffsetMs(0);
    });

    it('a sign-in at +40 days writes an expiry measured from real time', async () => {
      setClockForTests(() => BASE);
      t = await buildTestApp();
      setDemoOffsetMs(40 * DAY_MS);
      const c = sessionCookie(await adminLogin(ADMIN));
      expect(Date.parse(sessionRows()[0]!.expires_at)).toBe(BASE + 7 * DAY_MS);
      expect((await me(c.header)).statusCode).toBe(200);
      setDemoOffsetMs(0);
      expect((await me(c.header)).statusCode).toBe(200);
    });

    it('an agent sign-in at +40 days lasts 30 days from real time', async () => {
      setClockForTests(() => BASE);
      t = await buildTestApp();
      seedAgent(t.db, { whatsapp: '+16025550123', pin_hash: bcrypt.hashSync('0042', 4) });
      setDemoOffsetMs(40 * DAY_MS);
      expect((await agentLogin({ whatsapp: '6025550123', pin: '0042' })).statusCode).toBe(200);
      expect(Date.parse(sessionRows()[0]!.expires_at)).toBe(BASE + 30 * DAY_MS);
    });

    it('a negative offset cannot stretch a session past its real expiry', async () => {
      setClockForTests(() => BASE);
      t = await buildTestApp();
      const c = sessionCookie(await adminLogin(ADMIN));
      setClockForTests(() => BASE + 8 * DAY_MS); // real time is past the 7-day admin session
      setDemoOffsetMs(-29 * DAY_MS); // practice time is back inside it
      expect((await me(c.header)).statusCode).toBe(401);
    });

    it('a PIN lockout reached under an offset lasts its real-time duration', async () => {
      setClockForTests(() => BASE);
      t = await buildTestApp();
      seedAgent(t.db, { whatsapp: '+16025550123', pin_hash: bcrypt.hashSync('0042', 4) });
      setDemoOffsetMs(40 * DAY_MS);
      const wrong = () => agentLogin({ whatsapp: '6025550123', pin: '9999' });
      const right = () => agentLogin({ whatsapp: '6025550123', pin: '0042' });
      for (let i = 0; i < 4; i++) expect((await wrong()).statusCode).toBe(401);
      const fifth = await wrong();
      expect(fifth.statusCode).toBe(423);
      expect(fifth.json()).toEqual({ error: 'locked', message: expect.stringMatching(/15 minutes/) });
      // Practice time a day later, and a month earlier: real time has not moved, so still locked.
      setDemoOffsetMs(41 * DAY_MS);
      expect((await right()).statusCode).toBe(423);
      setDemoOffsetMs(-30 * DAY_MS);
      expect((await right()).statusCode).toBe(423);
      // Real time 16 minutes on: open again, whatever the offset says.
      setClockForTests(() => BASE + 16 * 60_000);
      expect((await right()).statusCode).toBe(200);
    });
  });

  it("an agent's session stops working once the agent is deactivated", async () => {
    t = await buildTestApp();
    const agent = seedAgent(t.db);
    const cookie = authCookie(t.app, t.db, { role: 'agent', agent_id: agent.id });
    expect((await me(cookie)).json()).toMatchObject({ user: { kind: 'staff', staff_id: agent.id } });
    t.db.prepare('UPDATE agents SET active = 0 WHERE id = ?').run(agent.id);
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('logout deletes the session row and clears the cookie', async () => {
    t = await buildTestApp();
    const login = await adminLogin(ADMIN);
    const c = sessionCookie(login);
    expect(sessionRows()).toHaveLength(1);
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: c.header } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(sessionRows()).toEqual([]);
    const cleared = res.cookies.find((x) => x.name === SESSION_COOKIE);
    expect(cleared?.value).toBe('');
    expect(cleared?.path).toBe('/');
    expect((await me(c.header)).statusCode).toBe(401);
  });

  it('logout leaves other sessions alone and is harmless when signed out', async () => {
    t = await buildTestApp();
    const mine = authCookie(t.app, t.db, { role: 'admin' });
    const other = authCookie(t.app, t.db, { role: 'admin' });
    await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: mine } });
    expect(sessionRows()).toHaveLength(1);
    expect((await me(other)).statusCode).toBe(200);
    const anon = await t.app.inject({ method: 'POST', url: '/api/auth/logout' });
    expect(anon.statusCode).toBe(200);
    expect(sessionRows()).toHaveLength(1);
  });

  it('signing in again replaces the session the browser already had', async () => {
    t = await buildTestApp();
    const first = sessionCookie(await adminLogin(ADMIN));
    const again = await t.app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: ADMIN,
      headers: { cookie: first.header },
      remoteAddress: freshIp(),
    });
    expect(again.statusCode).toBe(200);
    expect(sessionRows()).toHaveLength(1);
    expect((await me(first.header)).statusCode).toBe(401);
    expect((await me(sessionCookie(again).header)).statusCode).toBe(200);
  });

  it('deletes expired session rows when someone signs in', async () => {
    t = await buildTestApp();
    authCookie(t.app, t.db, { role: 'admin' }, -1000);
    authCookie(t.app, t.db, { role: 'admin' }, -1000);
    await adminLogin(ADMIN);
    expect(sessionRows()).toHaveLength(1);
  });
});
