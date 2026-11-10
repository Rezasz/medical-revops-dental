import bcrypt from 'bcryptjs';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  SESSION_COOKIE,
  type ApiRoute,
  type CreateStaffResponse,
  type MeResponse,
  type PinIssueResult,
  type StaffInput,
  type StaffMember,
} from '../contracts.js';
import { ensureSeedPlaybooks } from '../ai/index.js';
import { getAgent } from '../db/index.js';
import { routeParts } from '../http.js';
import { ADMIN_ONLY, ANY_USER, PUBLIC, STAFF_MEMBER_ONLY } from '../../test/access.js';
import { authCookie, buildTestApp, fakePins, freezeClock, seedAgent, seedLead, type TestApp } from '../../test/helpers.js';
import { realNowMs, setDemoOffsetMs } from '../lib/clock.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  ensureSeedPlaybooks(t.db);
  return { t, cookie: authCookie(t.app, t.db, { kind: 'owner' }) };
}

const input = (over: Partial<StaffInput> = {}): StaffInput => ({
  first_name: 'Layla',
  last_name: 'Hassan',
  email: 'layla@example.com',
  whatsapp: '+971 50 123 4567',
  categories: ['offplan', 'rental'],
  active: true,
  role: 'staff',
  title: null,
  ...over,
});

const sessionCount = (db: TestApp['db'], agentId: number) =>
  (db.prepare('SELECT COUNT(*) FROM sessions WHERE agent_id = ?').pluck().get(agentId) as number);

let ipSeq = 0;
// A fresh client address per request keeps the per-IP limits out of these tests.
const freshIp = () => `10.6.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

const DAY_S = 86_400;
const PIN = '0042';
const PIN_HASH = bcrypt.hashSync(PIN, 4);

/** Signs a member in through the real PIN route and returns the response and its Cookie header value. */
async function pinSignIn(whatsapp: string): Promise<{ res: LightMyRequestResponse; cookie: string }> {
  const res = await t!.app.inject({ method: 'POST', url: '/api/auth/agent/login', payload: { whatsapp, pin: PIN }, remoteAddress: freshIp() });
  expect(res.statusCode, 'PIN sign-in').toBe(200);
  const c = res.cookies.find((x) => x.name === SESSION_COOKIE);
  expect(c, 'session cookie set').toBeDefined();
  return { res, cookie: `${SESSION_COOKIE}=${c!.value}` };
}

const patchAs = (cookie: string, id: number | string, payload: object) =>
  t!.app.inject({ method: 'PATCH', url: `/api/staff/${id}`, headers: { cookie }, payload });

describe('staff routes are admin only', () => {
  const ROUTES = [
    { method: 'GET', url: '/api/staff' },
    { method: 'POST', url: '/api/staff', payload: input() },
    { method: 'PATCH', url: '/api/staff/1', payload: { first_name: 'X' } },
    { method: 'POST', url: '/api/staff/1/pin' },
  ] as const;
  for (const r of ROUTES) {
    it(`${r.method} ${r.url}: signed out 401, staff 403, nothing changed`, async () => {
      const { t } = await setup();
      const member = seedAgent(t.db);
      const memberCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' });
      const base = { method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) };
      expect((await t.app.inject(base)).statusCode).toBe(401);
      expect((await t.app.inject({ ...base, headers: { cookie: memberCookie } })).statusCode).toBe(403);
      expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
      expect(getAgent(t.db, member.id)?.first_name).toBe(member.first_name);
      expect(t.deps.pins.issued).toEqual([]);
      expect(t.deps.waSessions.calls).toEqual([]);
    });
  }
});

// ───────────── access levels across the whole API ─────────────

const REFUSED = [401, 403];

/** Calls a route with made-up params and an empty body: enough to pass or fail its guard without changing anything. */
function call(route: ApiRoute, cookie?: string) {
  const { method, url } = routeParts(route);
  return t!.app.inject({
    method,
    url: url.replace(':id', '999999').replace(':category', 'no-such-type'),
    headers: cookie ? { cookie } : {},
    ...(method === 'GET' ? {} : { payload: {} }),
    remoteAddress: freshIp(),
  });
}

async function threeUsers() {
  const { t, cookie: owner } = await setup();
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    owner,
    admin,
    member,
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

describe('access levels', () => {
  it('every API route has exactly one access class', () => {
    const classes = { PUBLIC, ADMIN_ONLY, STAFF_MEMBER_ONLY, ANY_USER };
    for (const [name, list] of Object.entries(classes)) {
      for (const route of list) expect(API_ROUTES as readonly string[], `${name} lists ${route}`).toContain(route);
    }
    for (const route of API_ROUTES) {
      const homes = Object.entries(classes).flatMap(([name, list]) => list.filter((r) => r === route).map(() => name));
      expect(homes, route).toHaveLength(1);
    }
  });

  it('a staff admin can do everything the owner could on the old admin routes', async () => {
    const { owner, adminCookie } = await threeUsers();
    for (const route of ADMIN_ONLY) expect(API_ROUTES as readonly string[], route).toContain(route);

    for (const route of ADMIN_ONLY) {
      expect(REFUSED, `owner ${route}`).not.toContain((await call(route, owner)).statusCode);
      expect(REFUSED, `staff admin ${route}`).not.toContain((await call(route, adminCookie)).statusCode);
    }
    // And across the whole API: wherever the owner is let in, so is a staff admin.
    for (const route of API_ROUTES.filter((r) => !PUBLIC.includes(r))) {
      if (REFUSED.includes((await call(route, owner)).statusCode)) continue;
      expect(REFUSED, `staff admin ${route}`).not.toContain((await call(route, adminCookie)).statusCode);
    }
  });

  it('a staff member gets 403 on every admin-only route', async () => {
    const { t, memberCookie, member } = await threeUsers();
    const agentsBefore = t.db.prepare('SELECT * FROM agents ORDER BY id').all();
    const settingsBefore = t.db.prepare('SELECT * FROM settings ORDER BY key').all();
    for (const route of ADMIN_ONLY) {
      const res = await call(route, memberCookie);
      expect(res.statusCode, route).toBe(403);
      expect(res.json(), route).toEqual({ error: 'forbidden' });
    }
    expect(t.db.prepare('SELECT * FROM agents ORDER BY id').all()).toEqual(agentsBefore);
    expect(t.db.prepare('SELECT * FROM settings ORDER BY key').all()).toEqual(settingsBefore);
    expect(t.deps.pins.issued).toEqual([]);
    expect(t.deps.waSessions.calls).toEqual([]);
    // Their own routes still answer.
    expect(REFUSED).not.toContain((await call('GET /api/reports/me', memberCookie)).statusCode);
    for (const route of ANY_USER) expect(REFUSED, route).not.toContain((await call(route, memberCookie)).statusCode);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: memberCookie } })).json()).toEqual({
      user: { kind: 'staff', staff_id: member.id, role: 'staff' },
      name: 'Pell Ruddock',
      must_change: false,
    });
  });

  it('the signed-out get 401 everywhere except the public routes', async () => {
    await setup();
    for (const route of PUBLIC) {
      expect(API_ROUTES as readonly string[], route).toContain(route);
      expect((await call(route)).statusCode, route).not.toBe(401);
    }
    for (const route of API_ROUTES.filter((r) => !PUBLIC.includes(r))) {
      const res = await call(route);
      expect(res.statusCode, route).toBe(401);
      expect(res.json(), route).toEqual({ error: 'unauthorized' });
    }
  });

  it('routes that need a staff row refuse the owner with 403', async () => {
    const { owner, adminCookie } = await threeUsers();
    for (const route of STAFF_MEMBER_ONLY) {
      const res = await call(route, owner);
      expect(res.statusCode, route).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden' });
      expect(REFUSED, route).not.toContain((await call(route, adminCookie)).statusCode);
    }
  });
});

// ───────────── roles and sessions ─────────────

describe('roles and sessions', () => {
  it('a role change ends the member\'s sessions', async () => {
    const { t, cookie: owner } = await setup();
    const admin = seedAgent(t.db, { whatsapp: '+16025550161', pin_hash: PIN_HASH, role: 'admin' });
    seedAgent(t.db, { role: 'admin' }); // another admin, so the demotion is not the last one
    const bystander = seedAgent(t.db, { whatsapp: '+16025550163', pin_hash: PIN_HASH });
    const { cookie: adminSession } = await pinSignIn('+16025550161');
    const { cookie: bystanderSession } = await pinSignIn('+16025550163');
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: adminSession } })).statusCode).toBe(200);

    // Demoted: the very next call is signed out.
    const demoted = await patchAs(owner, admin.id, { role: 'staff' });
    expect(demoted.statusCode).toBe(200);
    expect(demoted.json<StaffMember>().role).toBe('staff');
    expect(sessionCount(t.db, admin.id)).toBe(0);
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: adminSession } })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: bystanderSession } })).statusCode).toBe(200);

    // Signed in again, they are staff: admin calls are 403.
    const { cookie: again } = await pinSignIn('+16025550161');
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: again } })).statusCode).toBe(403);

    // Promoted: the 30-day staff session ends too, so it never carries admin rights.
    expect((await patchAs(owner, admin.id, { role: 'admin' })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: again } })).statusCode).toBe(401);
    const { res: promotedLogin, cookie: promoted } = await pinSignIn('+16025550161');
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: promoted } })).statusCode).toBe(200);
    expect(promotedLogin.cookies.find((c) => c.name === SESSION_COOKIE)?.maxAge).toBe(7 * DAY_S);

    // Saving the role it already has changes nothing and signs nobody out.
    expect((await patchAs(owner, admin.id, { role: 'admin', title: 'Lead' })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: promoted } })).statusCode).toBe(200);
    expect(sessionCount(t.db, bystander.id)).toBe(1);
  });

  it('a role change in the database applies on the next request', async () => {
    const { t } = await setup();
    const member = seedAgent(t.db, { role: 'admin' });
    const cookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'admin' });
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(200);
    // The session row holds no role: what agents.role says now is what counts.
    t.db.prepare(`UPDATE agents SET role = 'staff' WHERE id = ?`).run(member.id);
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode).toBe(403);
  });

  it('the test helper authCookie refuses a staff role that differs from the member\'s row', async () => {
    const { t } = await setup();
    const member = seedAgent(t.db, { role: 'staff' });
    const admin = seedAgent(t.db, { role: 'admin' });
    const before = t.db.prepare('SELECT COUNT(*) FROM sessions').pluck().get();
    // A mismatch would silently test the row's role instead of the one the test asked for.
    expect(() => authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'admin' })).toThrow(/role/);
    expect(() => authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'staff' })).toThrow(/role/);
    expect(() => authCookie(t.app, t.db, { kind: 'staff', staff_id: 999_999, role: 'staff' })).toThrow(/no member/);
    expect(t.db.prepare('SELECT COUNT(*) FROM sessions').pluck().get()).toBe(before);

    const matching = authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: matching } })).statusCode).toBe(200);
  });

  it('a promotion made in the database ends the member\'s 30-day session on its next request', async () => {
    const { t } = await setup();
    const member = seedAgent(t.db, { whatsapp: '+16025550181', pin_hash: PIN_HASH, role: 'staff' });
    seedAgent(t.db, { whatsapp: '+16025550182', pin_hash: PIN_HASH, role: 'admin' });
    seedAgent(t.db, { whatsapp: '+16025550183', pin_hash: PIN_HASH, role: 'staff' });
    const { cookie: promotedSession } = await pinSignIn('+16025550181');
    const { cookie: adminSession } = await pinSignIn('+16025550182');
    const { cookie: staffSession } = await pinSignIn('+16025550183');
    // An owner session longer than any sign-in gives: the owner is never ended by this rule.
    const owner = authCookie(t.app, t.db, { kind: 'owner' }, 30 * DAY_S * 1000);
    const settingsAs = async (cookie: string) => (await t.app.inject({ url: '/api/settings', headers: { cookie } })).statusCode;
    expect(await settingsAs(promotedSession)).toBe(403);

    t.db.prepare(`UPDATE agents SET role = 'admin' WHERE id = ?`).run(member.id);
    expect(await settingsAs(promotedSession)).toBe(401);
    expect(sessionCount(t.db, member.id)).toBe(0);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: promotedSession } })).statusCode).toBe(401);

    // A staff admin's own 7-day session, a staff member's 30-day one and the owner's are untouched.
    expect(await settingsAs(adminSession)).toBe(200);
    expect(await settingsAs(owner)).toBe(200);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: staffSession } })).statusCode).toBe(200);

    // Signing in again gives the admin lifetime.
    const { res, cookie: again } = await pinSignIn('+16025550181');
    expect(res.cookies.find((c) => c.name === SESSION_COOKIE)?.maxAge).toBe(7 * DAY_S);
    expect(await settingsAs(again)).toBe(200);
  });

  it('a staff admin\'s session lasts 7 days, a staff member\'s 30', async () => {
    const { t } = await setup();
    const admin = seedAgent(t.db, { whatsapp: '+16025550171', pin_hash: PIN_HASH, role: 'admin' });
    const member = seedAgent(t.db, { whatsapp: '+16025550172', pin_hash: PIN_HASH, role: 'staff' });
    const expiry = (id: number) => Date.parse(t.db.prepare('SELECT expires_at FROM sessions WHERE agent_id = ?').pluck().get(id) as string);
    const maxAge = (res: LightMyRequestResponse) => res.cookies.find((c) => c.name === SESSION_COOKIE)?.maxAge;

    const before = realNowMs();
    const { res: adminRes } = await pinSignIn('+16025550171');
    const { res: memberRes } = await pinSignIn('+16025550172');
    expect(maxAge(adminRes)).toBe(7 * DAY_S);
    expect(maxAge(memberRes)).toBe(30 * DAY_S);
    for (const [id, days] of [[admin.id, 7], [member.id, 30]] as const) {
      const ttl = expiry(id) - before;
      expect(ttl, `${days} days`).toBeGreaterThanOrEqual(days * DAY_S * 1000 - 1000);
      expect(ttl, `${days} days`).toBeLessThanOrEqual(days * DAY_S * 1000 + 5000);
    }
    expect(adminRes.json<MeResponse>()).toEqual({ user: { kind: 'staff', staff_id: admin.id, role: 'admin' }, name: admin.first_name + ' Test', must_change: false });
  });

  it('the last active admin cannot be demoted or deactivated', async () => {
    const { t, cookie: owner } = await setup();
    const only = seedAgent(t.db, { role: 'admin' });
    seedAgent(t.db, { role: 'admin', active: false }); // an inactive admin does not count
    seedAgent(t.db, { role: 'admin', demo: true, active: false });
    const row = () => t.db.prepare('SELECT role, active FROM agents WHERE id = ?').get(only.id);
    const before = row();
    const auditBefore = t.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get();

    for (const payload of [{ role: 'staff' }, { active: false }, { role: 'staff', active: false }]) {
      const res = await patchAs(owner, only.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
      expect(res.json()).toMatchObject({ error: 'last_admin' });
    }
    expect(row()).toEqual(before);
    expect(t.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get()).toBe(auditBefore);
    // Other fields of the last admin can still change.
    expect((await patchAs(owner, only.id, { title: 'Office manager' })).statusCode).toBe(200);

    // With a second active admin the first can go, and then the second is the last.
    const second = seedAgent(t.db, { role: 'admin' });
    expect((await patchAs(owner, only.id, { role: 'staff' })).statusCode).toBe(200);
    expect((await patchAs(owner, second.id, { active: false })).json()).toMatchObject({ error: 'last_admin' });
    expect((await patchAs(owner, second.id, { role: 'staff' })).statusCode).toBe(409);
  });

  it('an admin cannot demote or deactivate themself', async () => {
    const { t, cookie: owner } = await setup();
    const me = seedAgent(t.db, { role: 'admin' });
    const other = seedAgent(t.db, { role: 'admin' });
    const mine = authCookie(t.app, t.db, { kind: 'staff', staff_id: me.id, role: 'admin' });

    for (const payload of [{ role: 'staff' }, { active: false }]) {
      const res = await patchAs(mine, me.id, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(409);
      expect(res.json()).toMatchObject({ error: 'self_change' });
    }
    expect(t.db.prepare('SELECT role, active FROM agents WHERE id = ?').get(me.id)).toEqual({ role: 'admin', active: 1 });
    expect((await t.app.inject({ url: '/api/settings', headers: { cookie: mine } })).statusCode).toBe(200);
    // Their own title and the same role are fine; another admin, or the owner, may demote them.
    expect((await patchAs(mine, me.id, { title: 'Office manager', role: 'admin', active: true })).statusCode).toBe(200);
    expect((await patchAs(mine, other.id, { role: 'staff' })).statusCode).toBe(200);
    const otherAdmin = seedAgent(t.db, { role: 'admin' });
    expect((await patchAs(owner, me.id, { role: 'staff' })).statusCode).toBe(200);
    expect(getAgent(t.db, otherAdmin.id)).not.toBeNull();
  });

  it('the owner never appears in staff lists or assignment choices', async () => {
    const { t } = await setup();
    const a = seedAgent(t.db, { first_name: 'Amal', role: 'admin' });
    const b = seedAgent(t.db, { first_name: 'Bilal' });
    // A real owner sign-in, so a session row exists for them.
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'admin', password: 'correct horse battery staple' },
      remoteAddress: freshIp(),
    });
    expect(login.statusCode).toBe(200);
    expect(login.json<MeResponse>()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
    const owner = `${SESSION_COOKIE}=${login.cookies.find((c) => c.name === SESSION_COOKIE)!.value}`;
    const staffAdmin = authCookie(t.app, t.db, { kind: 'staff', staff_id: a.id, role: 'admin' });

    for (const cookie of [owner, staffAdmin]) {
      const list = (await t.app.inject({ url: '/api/staff', headers: { cookie } })).json<StaffMember[]>();
      expect(list.map((m) => m.id)).toEqual([a.id, b.id]);
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(2);
    // The owner has no staff id, so no lead can be handed to them.
    const lead = seedLead(t.db, { status: 'needs_agent', category: 'rental' });
    const res = await t.app.inject({ method: 'POST', url: `/api/leads/${lead.id}/assign`, headers: { cookie: owner }, payload: { agent_id: 0 } });
    expect(res.statusCode).toBe(400);
    expect(t.deps.handover.assigned).toEqual([]);
  });
});

// ───────────── the staff routes ─────────────

describe('GET /api/staff', () => {
  it('lists staff with their role and title', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db, { first_name: 'Amal', role: 'admin', title: 'Office manager' });
    const b = seedAgent(t.db, { first_name: 'Bilal' });
    const res = await t.app.inject({ url: '/api/staff', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const list = res.json<StaffMember[]>();
    expect(list.map((x) => [x.id, x.role, x.title])).toEqual([
      [a.id, 'admin', 'Office manager'],
      [b.id, 'staff', null],
    ]);
    for (const secret of ['pin_hash', 'password', 'lockouts']) expect(res.body).not.toContain(secret);
  });
});

describe('POST /api/staff', () => {
  it('creates the member with a normalised number and issues a PIN that is not in the response', async () => {
    const { t, cookie } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input({ role: 'admin', title: 'Front desk' }) });
    expect(res.statusCode).toBe(200);
    const body = res.json<CreateStaffResponse>();
    expect(body.pin).toEqual({ ok: true });
    expect(body.member).toMatchObject({
      first_name: 'Layla',
      whatsapp: '+971501234567',
      email: 'layla@example.com',
      categories: ['offplan', 'rental'],
      active: true,
      role: 'admin',
      title: 'Front desk',
    });
    expect(t.deps.pins.issued).toEqual([body.member.id]);
    expect(Object.keys(body)).toEqual(['member', 'pin']);
    expect(getAgent(t.db, body.member.id)!.whatsapp).toBe('+971501234567');
  });

  it('stamps created_at from the practice clock, not from the database default', async () => {
    const restore = freezeClock('2026-11-10T14:00:00.000Z');
    try {
      const { t, cookie } = await setup();
      setDemoOffsetMs(3 * 86_400_000);
      const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input() });
      expect(res.statusCode).toBe(200);
      const id = res.json<CreateStaffResponse>().member.id;
      expect(t.db.prepare('SELECT created_at FROM agents WHERE id = ?').pluck().get(id)).toBe('2026-11-13T14:00:00.000Z');
    } finally {
      restore();
    }
  });

  it('keeps the member and reports the PIN failure when WhatsApp is not linked', async () => {
    const pins = fakePins();
    pins.issuePin = async () => ({ ok: false, error: 'whatsapp_not_linked' });
    const { t, cookie } = await setup({ pins });
    const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input() });
    expect(res.statusCode).toBe(200);
    expect(res.json<CreateStaffResponse>().pin).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
  });

  it('rejects an invalid number with invalid_number', async () => {
    const { t, cookie } = await setup();
    for (const whatsapp of ['12345', 'not a number', '+1 555']) {
      const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input({ whatsapp }) });
      expect(res.statusCode, whatsapp).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_number' });
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
    expect(t.deps.pins.issued).toEqual([]);
  });

  it('rejects the business number', async () => {
    const { t, cookie } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input({ whatsapp: '+971 50 000 0002' }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'business_number' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
  });

  it('answers 409 duplicate_whatsapp however the existing number is written', async () => {
    const { t, cookie } = await setup();
    seedAgent(t.db, { whatsapp: '+16025550142' });
    const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input({ whatsapp: '(602) 555-0142' }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'duplicate_whatsapp' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
    expect(t.deps.pins.issued).toEqual([]);
  });

  it('answers 409 duplicate_email however the existing address is cased', async () => {
    const { t, cookie } = await setup();
    seedAgent(t.db, { email: 'Layla@Example.com' });
    const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: input({ email: 'layla@EXAMPLE.com' }) });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'duplicate_email' });
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(1);
    expect(t.deps.pins.issued).toEqual([]);
  });

  it('rejects malformed bodies, a missing email and an unknown role', async () => {
    const { t, cookie } = await setup();
    const bad: unknown[] = [
      { ...input(), first_name: '  ' },
      { ...input(), categories: ['commercial'] },
      { ...input(), email: 'not-an-email' },
      { ...input(), email: '' },
      { ...input(), email: null },
      { ...input(), role: 'owner' },
      { ...input(), title: 'x'.repeat(81) },
      { ...input(), active: 'yes' },
      { first_name: 'only' },
    ];
    for (const payload of bad) {
      const res = await t.app.inject({ method: 'POST', url: '/api/staff', headers: { cookie }, payload: payload as object });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(0);
  });
});

describe('PATCH /api/staff/:id', () => {
  it('updates only the given fields, role and title included', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db, { first_name: 'Amal', categories: ['rental'] });
    const res = await patchAs(cookie, a.id, { last_name: 'Nasser', categories: ['offplan', 'offplan'], title: 'Hygienist' });
    expect(res.statusCode).toBe(200);
    expect(res.json<StaffMember>()).toMatchObject({
      id: a.id,
      first_name: 'Amal',
      last_name: 'Nasser',
      categories: ['offplan'],
      whatsapp: a.whatsapp,
      active: true,
      role: 'staff',
      title: 'Hygienist',
    });
    expect((await patchAs(cookie, a.id, { role: 'admin', title: null })).json<StaffMember>()).toMatchObject({ role: 'admin', title: null });
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('404 for an unknown or malformed id', async () => {
    const { cookie } = await setup();
    expect((await patchAs(cookie, 999, { first_name: 'X' })).statusCode).toBe(404);
    expect((await patchAs(cookie, 'abc', { first_name: 'X' })).statusCode).toBe(404);
  });

  it('validates a new number and refuses another member\'s', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const b = seedAgent(t.db, { whatsapp: '+16025551111' });
    expect((await patchAs(cookie, a.id, { whatsapp: '123' })).json()).toMatchObject({ error: 'invalid_number' });
    const dup = await patchAs(cookie, a.id, { whatsapp: '(602) 555-1111' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'duplicate_whatsapp' });
    // Saving a member with their own number is not a duplicate.
    const same = await patchAs(cookie, b.id, { whatsapp: '+16025551111', first_name: 'Bee' });
    expect(same.statusCode).toBe(200);
    expect(t.deps.waSessions.calls).toEqual([]);
  });

  it('refuses another member\'s email and a cleared one', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db, { email: 'amal@example.com' });
    const b = seedAgent(t.db, { email: 'bilal@example.com' });
    const dup = await patchAs(cookie, b.id, { email: 'AMAL@example.com' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'duplicate_email' });
    expect((await patchAs(cookie, b.id, { email: null })).statusCode).toBe(400);
    expect((await patchAs(cookie, b.id, { email: '' })).statusCode).toBe(400);
    // Their own address in another case is not a duplicate.
    expect((await patchAs(cookie, a.id, { email: 'Amal@example.com' })).statusCode).toBe(200);
  });

  it('deactivating deletes that member\'s sessions, leaving others alone', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const b = seedAgent(t.db);
    authCookie(t.app, t.db, { kind: 'staff', staff_id: a.id, role: 'staff' });
    const aCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: a.id, role: 'staff' });
    const bCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: b.id, role: 'staff' });
    expect(sessionCount(t.db, a.id)).toBe(2);

    const res = await patchAs(cookie, a.id, { active: false });
    expect(res.statusCode).toBe(200);
    expect(res.json<StaffMember>().active).toBe(false);
    expect(sessionCount(t.db, a.id)).toBe(0);
    expect(sessionCount(t.db, b.id)).toBe(1);
    expect(t.db.prepare(`SELECT COUNT(*) FROM sessions WHERE role = 'admin'`).pluck().get()).toBe(1);
    expect(t.deps.waSessions.calls).toEqual([]);

    // Reactivating does not bring the old cookie back.
    await patchAs(cookie, a.id, { active: true });
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: aCookie } })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: bCookie } })).statusCode).toBe(200);
  });

  it('changing the WhatsApp number saves it and touches no WhatsApp session', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    await patchAs(cookie, a.id, { first_name: 'Same' });
    expect(t.deps.waSessions.calls).toEqual([]);
    const res = await patchAs(cookie, a.id, { whatsapp: '(602) 555-2233' });
    expect(res.json<StaffMember>().whatsapp).toBe('+16025552233');
    expect(t.deps.waSessions.calls).toEqual([]);
  });
});

describe('POST /api/staff/:id/pin', () => {
  it('issues a new PIN and relays the result', async () => {
    const { t, cookie } = await setup();
    const a = seedAgent(t.db);
    const res = await t.app.inject({ method: 'POST', url: `/api/staff/${a.id}/pin`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json<PinIssueResult>()).toEqual({ ok: true });
    expect(t.deps.pins.issued).toEqual([a.id]);
  });

  it('relays a failure and 404s an unknown member', async () => {
    const pins = fakePins();
    pins.issuePin = async () => ({ ok: false, error: 'whatsapp_not_linked' });
    const { t, cookie } = await setup({ pins });
    const a = seedAgent(t.db);
    const res = await t.app.inject({ method: 'POST', url: `/api/staff/${a.id}/pin`, headers: { cookie } });
    expect(res.json()).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect((await t.app.inject({ method: 'POST', url: '/api/staff/999/pin', headers: { cookie } })).statusCode).toBe(404);
  });
});
