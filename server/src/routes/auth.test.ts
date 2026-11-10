import cookie from '@fastify/cookie';
import bcrypt from 'bcryptjs';
import type { LightMyRequestResponse } from 'fastify';
import { connect, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { API_ROUTES, SESSION_COOKIE } from '../contracts.js';
import { routeParts } from '../http.js';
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
    expect(res.json()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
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
    expect((await me(c.header)).json()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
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
    expect(body).toEqual({ user: { kind: 'staff', staff_id: agent.id, role: 'staff' }, name: `${agent.first_name} ${agent.last_name}`, must_change: false });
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
    expect((await me(c.header)).json()).toEqual({ user: { kind: 'staff', staff_id: agent.id, role: 'staff' }, name: `${agent.first_name} ${agent.last_name}`, must_change: false });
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
    expect((await me(good)).json()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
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

// ───────────── staff password sign-in (FD-90) ─────────────

describe('staff password sign-in', () => {
  const PIN_HASH = bcrypt.hashSync('0042', 4);
  const NEW_PW = 'quartz-meadow-lantern-42';
  const KNOWN_PW = 'violet-harbor-lantern';
  // Cost 4 keeps the many failed attempts below fast; issued passwords use the real cost.
  const KNOWN_HASH = bcrypt.hashSync(KNOWN_PW, 4);
  const DAY_MS = 86_400_000;
  const MIN_MS = 60_000;
  const BASE = Date.parse('2026-11-10T15:00:00.000Z');

  afterEach(() => {
    setClockForTests(null);
    setDemoOffsetMs(0);
  });

  const staffLogin = (body: unknown, remoteAddress = freshIp()) =>
    t.app.inject({ method: 'POST', url: '/api/auth/staff/login', payload: body as object, remoteAddress });
  const owner = () => authCookie(t.app, t.db, { kind: 'owner' });
  const issue = (cookie: string, id: number) =>
    t.app.inject({ method: 'POST', url: `/api/staff/${id}/temporary-password`, headers: { cookie }, remoteAddress: freshIp() });
  const changePassword = (cookie: string, body: unknown) =>
    t.app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie }, payload: body as object, remoteAddress: freshIp() });
  const get = (url: string, cookie: string) => t.app.inject({ url, headers: { cookie } });
  const auditRows = () =>
    t.db.prepare('SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log ORDER BY id').all() as {
      actor_kind: string;
      actor_id: number | null;
      action: string;
      target_kind: string | null;
      target_id: string | null;
      detail: string;
    }[];

  /** Issues a temporary password as the owner and returns it. */
  async function issued(id: number): Promise<string> {
    const res = await issue(owner(), id);
    expect(res.statusCode, 'issue').toBe(200);
    const { password } = res.json<{ password: string }>();
    expect(password).toHaveLength(16);
    return password;
  }

  // What a member holding a temporary password may still call. Written out here rather than read from http.ts, so a
  // route added to the server's list fails this test.
  const CHANGE_ONLY = new Set<string>(['GET /api/auth/me', 'POST /api/auth/password', 'POST /api/auth/logout']);
  const HELD = { error: 'password_change_required', message: 'Choose a new password first.' };

  /** Sends one raw request line on a socket, so no client tidies the path first; answers the whole response. */
  function rawRequest(port: number, text: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(text));
      let buf = '';
      socket.on('data', (d: Buffer) => (buf += d.toString('utf8')));
      socket.on('end', () => resolve(buf));
      socket.on('error', reject);
    });
  }

  /**
   * Every API route but the three, as this cookie, answers 403 password_change_required. So do paths the router
   * decodes or strips before it matches: a percent-encoded `/api/` and an absolute-form request line.
   */
  async function expectHeld(cookie: string) {
    const leaks: string[] = [];
    let walked = 0;
    for (const route of API_ROUTES) {
      if (CHANGE_ONLY.has(route)) continue;
      const { method, url } = routeParts(route);
      const res = await t.app.inject({ method, url: url.replace(/:\w+/g, '1'), headers: { cookie }, ...(method === 'GET' ? {} : { payload: {} }) });
      walked++;
      if (res.statusCode !== 403 || res.json<{ error?: string }>().error !== HELD.error) leaks.push(`${route} -> ${res.statusCode}`);
    }
    for (const url of ['/%61pi/staff', '/%61pi/inbox', '/%61pi/badge', '/%61pi/audit']) {
      const res = await get(url, cookie);
      if (res.statusCode !== 403 || res.json<{ error?: string }>().error !== HELD.error) leaks.push(`GET ${url} -> ${res.statusCode}`);
    }
    if (!t.app.server.listening) await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as AddressInfo;
    for (const path of ['/api/staff', '/api/inbox']) {
      const raw = await rawRequest(
        port,
        `GET http://127.0.0.1:${port}${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`,
      );
      const status = raw.slice(0, raw.indexOf('\r\n'));
      if (status !== 'HTTP/1.1 403 Forbidden' || !raw.includes(JSON.stringify(HELD))) leaks.push(`absolute-form GET ${path} -> ${status}`);
    }
    expect(walked).toBeGreaterThan(40);
    expect(leaks).toEqual([]);
  }

  /** A member with a known password that need not be changed. */
  function memberWithPassword(email = 'tamsin.orr@example.com') {
    const m = seedAgent(t.db, { email, whatsapp: '+16025550172' });
    t.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(KNOWN_HASH, m.id);
    return m;
  }

  it('an issued temporary password signs in once and must be changed', async () => {
    t = await buildTestApp();
    const m = seedAgent(t.db, { first_name: 'Marisol', last_name: 'Quint', email: 'marisol.quint@example.com', whatsapp: '+16025550171', pin_hash: PIN_HASH });
    const temp = await issued(m.id);

    const login = await staffLogin({ email: 'Marisol.Quint@example.com', password: temp });
    expect(login.statusCode).toBe(200);
    const user = { kind: 'staff', staff_id: m.id, role: 'staff' };
    expect(login.json()).toEqual({ user, name: 'Marisol Quint', must_change: true });
    const c = sessionCookie(login).header;
    expect((await me(c)).json()).toEqual({ user, name: 'Marisol Quint', must_change: true });

    // Until the password is changed, nothing else answers, whichever way the member signed in.
    const pin = await agentLogin({ whatsapp: m.whatsapp, pin: '0042' });
    expect(pin.statusCode).toBe(200);
    expect(pin.json()).toMatchObject({ must_change: true });
    const pinCookie = sessionCookie(pin).header;
    for (const cookie of [c, pinCookie]) await expectHeld(cookie);

    // Refused new passwords leave the hold in place.
    for (const [body, error] of [
      [{ current_password: temp, new_password: 'too-short' }, 'too_short'],
      [{ current_password: temp, new_password: temp }, 'same_as_temporary'],
      [{ current_password: temp, new_password: 'marisol.quint-is-me' }, 'contains_email'],
      [{ current_password: 'not-the-temporary', new_password: NEW_PW }, 'wrong_password'],
    ] as const) {
      const res = await changePassword(c, body);
      expect(res.statusCode, error).toBe(400);
      expect(res.json(), error).toMatchObject({ error });
    }
    expect((await get('/api/inbox', c)).statusCode).toBe(403);

    const changed = await changePassword(c, { current_password: temp, new_password: NEW_PW });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toEqual({ ok: true });
    expect((await me(c)).json()).toEqual({ user, name: 'Marisol Quint', must_change: false });
    expect((await get('/api/inbox', c)).statusCode).toBe(200);
    expect((await get('/api/badge', c)).statusCode).toBe(200);
    // The change ends the member's other sessions and keeps this one.
    expect((await me(pinCookie)).statusCode).toBe(401);
    expect(sessionRows().filter((r) => r.agent_id === m.id)).toHaveLength(1);

    // Once: the temporary password no longer signs in; the new one does, with nothing left to change.
    expect((await staffLogin({ email: m.email, password: temp })).statusCode).toBe(401);
    const again = await staffLogin({ email: m.email, password: NEW_PW });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ must_change: false });
  });

  it('the temporary password is returned once and never again', async () => {
    const logs = captureLogger();
    t = await buildTestApp({ log: logs.log });
    const m = seedAgent(t.db, { email: 'marisol.quint@example.com', whatsapp: '+16025550171' });
    const ownerCookie = owner();
    const res = await issue(ownerCookie, m.id);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const temp = res.json<{ password: string }>().password;
    expect(temp).toHaveLength(16);

    const login = await staffLogin({ email: m.email, password: temp });
    expect(login.statusCode).toBe(200);
    const memberCookie = sessionCookie(login).header;
    const later = [
      login,
      await me(memberCookie),
      await get('/api/staff', ownerCookie),
      await get('/api/audit', ownerCookie),
      await changePassword(memberCookie, { current_password: temp, new_password: NEW_PW }),
      await get('/api/staff', ownerCookie),
    ];
    for (const r of later) expect(r.body).not.toContain(temp);
    // Stored only as its hash; never in the audit log, a session row, the settings or the logs.
    const row = t.db.prepare('SELECT * FROM agents WHERE id = ?').get(m.id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(temp);
    expect(JSON.stringify(t.db.prepare('SELECT * FROM audit_log').all())).not.toContain(temp);
    expect(JSON.stringify(t.db.prepare('SELECT * FROM sessions').all())).not.toContain(temp);
    expect(JSON.stringify(t.db.prepare('SELECT * FROM settings').all())).not.toContain(temp);
    expect(logs.text()).not.toContain(temp);
    expect(logs.text()).not.toContain(NEW_PW);

    // Issuing again gives a new one; the first is gone for good.
    const second = await issued(m.id);
    expect(second).not.toBe(temp);
    expect((await staffLogin({ email: m.email, password: temp })).statusCode).toBe(401);
  });

  it('five failures lock the account for 15 minutes; three lockouts in a day void it', async () => {
    let now = BASE;
    setClockForTests(() => now);
    t = await buildTestApp();
    const m = memberWithPassword();
    const wrong = () => staffLogin({ email: m.email, password: 'not-the-password' });
    const right = () => staffLogin({ email: m.email, password: KNOWN_PW });

    for (let lockout = 1; lockout <= 2; lockout++) {
      for (let i = 0; i < 4; i++) expect((await wrong()).statusCode, `lockout ${lockout} try ${i + 1}`).toBe(401);
      const fifth = await wrong();
      expect(fifth.statusCode, `lockout ${lockout}`).toBe(423);
      expect(fifth.json()).toEqual({ error: 'locked', message: expect.stringMatching(/15 minutes/) });
      // Locked: even the right password is refused, and no session is made.
      const refused = await right();
      expect(refused.statusCode).toBe(423);
      expect(refused.cookies.find((x) => x.name === SESSION_COOKIE)).toBeUndefined();
      now += 14 * MIN_MS;
      expect((await right()).statusCode).toBe(423);
      now += 2 * MIN_MS;
      expect((await right()).statusCode, `open after lockout ${lockout}`).toBe(200);
    }

    // The third lockout within 24 hours voids the password until an admin issues a new one.
    for (let i = 0; i < 4; i++) expect((await wrong()).statusCode).toBe(401);
    const voided = await wrong();
    expect(voided.statusCode).toBe(423);
    expect(voided.json()).toEqual({ error: 'password_void', message: expect.stringMatching(/admin/) });
    now += 25 * 60 * MIN_MS;
    const still = await right();
    expect(still.statusCode).toBe(423);
    expect(still.json()).toMatchObject({ error: 'password_void' });

    const temp = await issued(m.id);
    expect((await staffLogin({ email: m.email, password: temp })).statusCode).toBe(200);
  });

  it('an unknown email and a wrong password look the same', async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    const inactive = seedAgent(t.db, { email: 'odo.brant@example.com', active: false });
    t.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(KNOWN_HASH, inactive.id);
    const never = seedAgent(t.db, { email: 'wynn.calder@example.com' });

    const answers = [];
    for (const body of [
      { email: m.email, password: 'not-the-password' },
      { email: 'nobody.here@example.com', password: KNOWN_PW },
      { email: 'not an email', password: KNOWN_PW },
      { email: inactive.email, password: KNOWN_PW },
      { email: never.email, password: KNOWN_PW },
    ]) {
      const res = await staffLogin(body);
      answers.push({ status: res.statusCode, body: res.body, cookies: res.cookies.length });
    }
    expect(JSON.parse(answers[0]!.body)).toEqual({ error: 'invalid_credentials', message: 'Wrong email or password.' });
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(sessionRows()).toEqual([]);

    // The audit log tells them apart for an admin, but says nothing about what was typed.
    const failed = auditRows().filter((r) => r.action === 'session.sign_in_failed');
    expect(failed.map((r) => [r.target_id, JSON.parse(r.detail)])).toEqual([
      [String(m.id), { method: 'password', reason: 'bad_credentials' }],
      [null, { method: 'password', reason: 'bad_credentials' }],
      [null, { method: 'password', reason: 'bad_credentials' }],
      [String(inactive.id), { method: 'password', reason: 'inactive' }],
      [String(never.id), { method: 'password', reason: 'bad_credentials' }],
    ]);
  });

  it('a demo-time jump does not unlock an account', async () => {
    setClockForTests(() => BASE);
    t = await buildTestApp();
    const m = memberWithPassword();
    for (let i = 0; i < 4; i++) expect((await staffLogin({ email: m.email, password: 'not-the-password' })).statusCode).toBe(401);
    expect((await staffLogin({ email: m.email, password: 'not-the-password' })).statusCode).toBe(423);
    // Practice time a day on: real time has not moved, so the lock holds.
    setDemoOffsetMs(DAY_MS);
    expect((await staffLogin({ email: m.email, password: KNOWN_PW })).statusCode).toBe(423);
    setClockForTests(() => BASE + 16 * MIN_MS);
    expect((await staffLogin({ email: m.email, password: KNOWN_PW })).statusCode).toBe(200);
  });

  it("re-issuing ends the member's sessions", async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    t.db.prepare('UPDATE agents SET pin_hash = ? WHERE id = ?').run(PIN_HASH, m.id);
    const byPassword = sessionCookie(await staffLogin({ email: m.email, password: KNOWN_PW })).header;
    const byPin = sessionCookie(await agentLogin({ whatsapp: m.whatsapp, pin: '0042' })).header;
    const bystander = seedAgent(t.db);
    const other = authCookie(t.app, t.db, { kind: 'staff', staff_id: bystander.id, role: 'staff' });
    expect((await me(byPassword)).statusCode).toBe(200);
    expect((await me(byPin)).statusCode).toBe(200);

    await issued(m.id);
    expect((await me(byPassword)).statusCode).toBe(401);
    expect((await me(byPin)).statusCode).toBe(401);
    expect(sessionRows().filter((r) => r.agent_id === m.id)).toEqual([]);
    expect((await me(other)).statusCode).toBe(200);
    // The old password is gone with them.
    expect((await staffLogin({ email: m.email, password: KNOWN_PW })).statusCode).toBe(401);
  });

  it('only admins issue temporary passwords, and never to a demo member', async () => {
    t = await buildTestApp();
    const m = seedAgent(t.db);
    const admin = seedAgent(t.db, { role: 'admin' });
    const staff = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    expect((await issue(staff, m.id)).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: `/api/staff/${m.id}/temporary-password` })).statusCode).toBe(401);
    const adminCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    expect((await issue(adminCookie, m.id)).statusCode).toBe(200);
    expect((await issue(adminCookie, 999_999)).statusCode).toBe(404);
    const demo = seedAgent(t.db, { demo: true, active: false });
    expect((await issue(adminCookie, demo.id)).statusCode).toBe(409);
    expect(t.db.prepare('SELECT password_hash FROM agents WHERE id = ?').pluck().get(demo.id)).toBeNull();
  });

  it('PIN and owner sign-in still work', async () => {
    t = await buildTestApp();
    const m = seedAgent(t.db, { whatsapp: '+16025550173', pin_hash: PIN_HASH });
    const ownerRes = await adminLogin(ADMIN);
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.json()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
    expect((await get('/api/staff', sessionCookie(ownerRes).header)).statusCode).toBe(200);
    const pinRes = await agentLogin({ whatsapp: m.whatsapp, pin: '0042' });
    expect(pinRes.statusCode).toBe(200);
    expect(pinRes.json()).toMatchObject({ user: { kind: 'staff', staff_id: m.id }, must_change: false });
    expect((await get('/api/inbox', sessionCookie(pinRes).header)).statusCode).toBe(200);
    // The owner has no staff row, so no password of their own to change.
    expect((await changePassword(sessionCookie(ownerRes).header, { current_password: 'x', new_password: NEW_PW })).statusCode).toBe(403);
  });

  it('rate-limits staff sign-in per IP with 429', async () => {
    t = await buildTestApp();
    const ip = freshIp();
    for (let i = 0; i < 10; i++) expect((await staffLogin({ email: 'nobody.here@example.com', password: 'x' }, ip)).statusCode).toBe(401);
    const limited = await staffLogin({ email: 'nobody.here@example.com', password: 'x' }, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
  });

  it('every sign-in, failure, issue and change is audited without the password', async () => {
    t = await buildTestApp();
    const m = seedAgent(t.db, { email: 'marisol.quint@example.com', whatsapp: '+16025550171' });
    const temp = await issued(m.id);
    expect((await staffLogin({ email: m.email, password: 'typed-wrong-once' })).statusCode).toBe(401);
    const c = sessionCookie(await staffLogin({ email: m.email, password: temp })).header;
    expect((await changePassword(c, { current_password: temp, new_password: NEW_PW })).statusCode).toBe(200);
    // A lockout, then the void that a third lockout in a day brings.
    t.db.prepare('UPDATE agents SET password_failed_count = 4 WHERE id = ?').run(m.id);
    expect((await staffLogin({ email: m.email, password: 'typed-wrong-twice' })).statusCode).toBe(423);
    const recent = [new Date(Date.now() - 3_600_000).toISOString(), new Date(Date.now() - 1_800_000).toISOString()];
    t.db
      .prepare('UPDATE agents SET password_failed_count = 4, password_locked_until = NULL, password_lockouts = ? WHERE id = ?')
      .run(JSON.stringify(recent), m.id);
    expect((await staffLogin({ email: m.email, password: 'typed-wrong-thrice' })).statusCode).toBe(423);

    const target = String(m.id);
    expect(auditRows().map((r) => [r.actor_kind, r.actor_id, r.action, r.target_kind, r.target_id, JSON.parse(r.detail)])).toEqual([
      ['break_glass', null, 'staff.password_issue', 'staff', target, {}],
      ['anonymous', null, 'session.sign_in_failed', 'staff', target, { method: 'password', reason: 'bad_credentials' }],
      ['staff', m.id, 'session.sign_in', 'staff', target, { method: 'password' }],
      ['staff', m.id, 'session.password_change', 'staff', target, {}],
      ['anonymous', null, 'session.sign_in_failed', 'staff', target, { method: 'password', reason: 'locked' }],
      ['anonymous', null, 'session.sign_in_failed', 'staff', target, { method: 'password', reason: 'void' }],
    ]);
    const log = JSON.stringify(t.db.prepare('SELECT * FROM audit_log').all());
    for (const secret of [temp, NEW_PW, 'typed-wrong-once', 'typed-wrong-twice', 'typed-wrong-thrice']) expect(log).not.toContain(secret);
  });

  it('a cross-site write cannot reach an API route by a percent-encoded path', async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    const memberCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    const state = () => t.db.prepare('SELECT first_name, password_hash, password_must_change FROM agents WHERE id = ?').get(m.id);
    const before = state();
    // A sibling *.qualibot.pro page is same-site, so the admin's lax cookie rides along with its requests.
    const evil = { cookie: owner(), host: 'atlantic.example.test', origin: 'https://other.qualibot.pro', 'sec-fetch-site': 'same-site' };
    const patch = await t.app.inject({ method: 'PATCH', url: `/%61pi/staff/${m.id}`, headers: evil, payload: { first_name: 'Mallory' } });
    // What fetch(url, { method: 'POST', mode: 'no-cors', credentials: 'include' }) sends: no body and no content type.
    const issueRes = await t.app.inject({ method: 'POST', url: `/%61pi/staff/${m.id}/temporary-password`, headers: evil });
    for (const res of [patch, issueRes]) {
      expect(res.statusCode, 'bad_origin').toBe(403);
      expect(res.json()).toEqual({ error: 'bad_origin' });
    }
    expect(state()).toEqual(before);
    expect((await me(memberCookie)).statusCode).toBe(200);
    expect(auditRows().filter((r) => r.action.startsWith('staff.'))).toEqual([]);
  });

  it('wrong current passwords on the change route count toward the lock and the void', async () => {
    let now = BASE;
    setClockForTests(() => now);
    t = await buildTestApp();
    const m = memberWithPassword();
    const c = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    const guess = (current: string) => changePassword(c, { current_password: current, new_password: NEW_PW });

    for (let i = 0; i < 4; i++) {
      const res = await guess(`typed-guess-${i}`);
      expect(res.statusCode, `try ${i + 1}`).toBe(400);
      expect(res.json()).toMatchObject({ error: 'wrong_password' });
    }
    const fifth = await guess('typed-guess-4');
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toEqual({ error: 'locked', message: expect.stringMatching(/15 minutes/) });
    const sixth = await guess('typed-guess-5');
    expect(sixth.statusCode).toBe(423);
    expect(sixth.json()).toMatchObject({ error: 'locked' });
    // Locked: the right password is refused too, here and at sign-in, until the lock ends.
    expect((await guess(KNOWN_PW)).statusCode).toBe(423);
    expect((await staffLogin({ email: m.email, password: KNOWN_PW })).statusCode).toBe(423);
    now += 14 * MIN_MS;
    expect((await guess(KNOWN_PW)).statusCode).toBe(423);
    now += 2 * MIN_MS;
    expect((await guess(KNOWN_PW)).statusCode, 'open after the lock').toBe(200);

    // Two more lockouts the same day, the second through this route, void the password.
    const recent = [new Date(now - 60 * MIN_MS).toISOString(), new Date(now - 30 * MIN_MS).toISOString()];
    t.db.prepare('UPDATE agents SET password_failed_count = 4, password_lockouts = ? WHERE id = ?').run(JSON.stringify(recent), m.id);
    const voided = await changePassword(c, { current_password: 'typed-guess-6', new_password: 'harbor-cobalt-wren-77' });
    expect(voided.statusCode).toBe(423);
    expect(voided.json()).toEqual({ error: 'password_void', message: expect.stringMatching(/admin/) });
    const still = await changePassword(c, { current_password: NEW_PW, new_password: 'harbor-cobalt-wren-77' });
    expect(still.statusCode).toBe(423);
    expect(still.json()).toMatchObject({ error: 'password_void' });

    const target = String(m.id);
    const failed = auditRows().filter((r) => r.action === 'session.password_change_failed');
    expect(failed.map((r) => [r.actor_kind, r.actor_id, r.target_kind, r.target_id, JSON.parse(r.detail)])).toEqual([
      ...Array.from({ length: 4 }, () => ['staff', m.id, 'staff', target, { reason: 'bad_credentials' }]),
      ...Array.from({ length: 4 }, () => ['staff', m.id, 'staff', target, { reason: 'locked' }]),
      ...Array.from({ length: 2 }, () => ['staff', m.id, 'staff', target, { reason: 'void' }]),
    ]);
    const log = JSON.stringify(t.db.prepare('SELECT * FROM audit_log').all());
    for (const typed of ['typed-guess', KNOWN_PW, NEW_PW]) expect(log).not.toContain(typed);
  });

  it('an admin cannot issue a temporary password to themself', async () => {
    t = await buildTestApp();
    const admin = seedAgent(t.db, { role: 'admin', email: 'idris.vale@example.com' });
    t.db.prepare('UPDATE agents SET password_hash = ? WHERE id = ?').run(KNOWN_HASH, admin.id);
    const c = authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' });

    const res = await issue(c, admin.id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'own_password', message: expect.stringMatching(/your own password/i) });
    // Nothing changed: the password stands, and the admin is still signed in.
    expect(t.db.prepare('SELECT password_hash, password_must_change FROM agents WHERE id = ?').get(admin.id)).toEqual({
      password_hash: KNOWN_HASH,
      password_must_change: 0,
    });
    expect((await me(c)).statusCode).toBe(200);
    expect(auditRows().filter((r) => r.action === 'staff.password_issue')).toEqual([]);

    // Another admin, or the owner, still can.
    const other = seedAgent(t.db, { role: 'admin', email: 'juno.marr@example.com' });
    const otherCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: other.id, role: 'admin' });
    expect((await issue(otherCookie, admin.id)).statusCode).toBe(200);
  });

  it('a new password over 72 bytes is refused, however few characters it has', async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    const c = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    // bcrypt reads only the first 72 bytes: anything after them would never be checked.
    for (const next of ['q'.repeat(73), '€'.repeat(25)]) {
      const res = await changePassword(c, { current_password: KNOWN_PW, new_password: next });
      expect(res.statusCode, `${[...next].length} characters`).toBe(400);
      expect(res.json()).toEqual({ error: 'too_long', message: expect.stringMatching(/72/) });
    }
    expect(t.db.prepare('SELECT password_hash FROM agents WHERE id = ?').pluck().get(m.id)).toBe(KNOWN_HASH);
    const exactly = `${'q'.repeat(69)}€`;
    expect(Buffer.byteLength(exactly, 'utf8')).toBe(72);
    expect((await changePassword(c, { current_password: KNOWN_PW, new_password: exactly })).statusCode).toBe(200);
    expect((await staffLogin({ email: m.email, password: exactly })).statusCode).toBe(200);
  });

  it('re-issuing clears the lockouts, so the next lock is a first one', async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    // Two lockouts today: one more would void the password.
    const recent = [new Date(Date.now() - 3_600_000).toISOString(), new Date(Date.now() - 1_800_000).toISOString()];
    t.db.prepare('UPDATE agents SET password_lockouts = ? WHERE id = ?').run(JSON.stringify(recent), m.id);
    await issued(m.id);
    expect(t.db.prepare('SELECT password_lockouts FROM agents WHERE id = ?').pluck().get(m.id)).toBe('[]');
    for (let i = 0; i < 4; i++) expect((await staffLogin({ email: m.email, password: 'not-the-password' })).statusCode).toBe(401);
    const fifth = await staffLogin({ email: m.email, password: 'not-the-password' });
    expect(fifth.statusCode).toBe(423);
    expect(fifth.json()).toMatchObject({ error: 'locked' });
  });

  it('a member who was never issued a password gets 409 no_password from the change route', async () => {
    t = await buildTestApp();
    const m = seedAgent(t.db, { email: 'oren.lisle@example.com' });
    const c = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    const res = await changePassword(c, { current_password: 'anything-at-all', new_password: NEW_PW });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'no_password', message: expect.stringMatching(/admin/) });
    expect(t.db.prepare('SELECT password_hash, password_failed_count FROM agents WHERE id = ?').get(m.id)).toEqual({
      password_hash: null,
      password_failed_count: 0,
    });
  });

  it('an admin who re-issues during a change wins, and the change answers 409 password_changed', async () => {
    t = await buildTestApp();
    const m = memberWithPassword();
    const c = authCookie(t.app, t.db, { kind: 'staff', staff_id: m.id, role: 'staff' });
    // The re-issue lands while the member's new password is being hashed, after their current one was checked.
    const realHash = bcrypt.hash;
    let reissued = '';
    const hashSpy = vi.spyOn(bcrypt, 'hash').mockImplementationOnce((async (pw: string, salt: number) => {
      reissued = await issued(m.id);
      return realHash(pw, salt);
    }) as typeof bcrypt.hash);
    try {
      const res = await changePassword(c, { current_password: KNOWN_PW, new_password: NEW_PW });
      expect(reissued).toHaveLength(16);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'password_changed', message: expect.stringMatching(/admin/) });
    } finally {
      hashSpy.mockRestore();
    }
    // The re-issued password stands; the one the member chose never took.
    expect((await staffLogin({ email: m.email, password: NEW_PW })).statusCode).toBe(401);
    const login = await staffLogin({ email: m.email, password: reissued });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ must_change: true });
    expect(auditRows().filter((r) => r.action === 'session.password_change')).toEqual([]);
  });
});
