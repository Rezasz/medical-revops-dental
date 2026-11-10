import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, type TestApp } from '../../test/helpers.js';
import { recordAudit } from '../audit/index.js';
import { createAgentPins } from '../auth/index.js';
import { SESSION_COOKIE, type AuditPage } from '../contracts.js';
import { getSettings, tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup() {
  t = await buildTestApp();
  return { t, admin: authCookie(t.app, t.db, { kind: 'owner' }) };
}

let ipSeq = 0;
// A fresh client address per request keeps the per-IP login limits out of these tests.
const freshIp = () => `10.5.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

const ADMIN = { username: 'admin', password: 'correct horse battery staple' };

type Row = { id: number; at: string; actor_kind: string; actor_id: number | null; action: string; target_kind: string | null; target_id: string | null; detail: string };
const rows = (app: TestApp) => app.db.prepare('SELECT * FROM audit_log ORDER BY id').all() as Row[];
/** The newest row with its detail parsed, or undefined when the log is empty. */
function newest(app: TestApp) {
  const row = app.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1').get() as Row | undefined;
  return row && { ...row, detail: JSON.parse(row.detail) as unknown };
}
const parsed = (app: TestApp) => rows(app).map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }));

describe('sign-ins are audited', () => {
  it('an owner sign-in is recorded as break-glass', async () => {
    const { t } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: ADMIN, remoteAddress: freshIp() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user: { kind: 'owner' }, name: null, must_change: false });
    expect(newest(t)).toEqual(
      expect.objectContaining({ actor_kind: 'break_glass', actor_id: null, action: 'session.sign_in', detail: { method: 'admin' } }),
    );
    expect(newest(t)?.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('a failed sign-in is recorded without what was typed', async () => {
    const { t } = await setup();
    const typed = { username: 'someone', password: 'hunter2-typed-secret' };
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: typed, remoteAddress: freshIp() });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_credentials', message: 'Wrong username or password.' });
    const wrongPassword = await t.app.inject({
      method: 'POST',
      url: '/api/auth/admin/login',
      payload: { username: 'admin', password: 'admin-typo-secret' },
      remoteAddress: freshIp(),
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(parsed(t)).toEqual([
      expect.objectContaining({ actor_kind: 'anonymous', actor_id: null, action: 'session.sign_in_failed', target_kind: null, target_id: null, detail: { method: 'admin', reason: 'bad_credentials' } }),
      expect.objectContaining({ actor_kind: 'anonymous', action: 'session.sign_in_failed', detail: { method: 'admin', reason: 'bad_credentials' } }),
    ]);
    const all = JSON.stringify(rows(t));
    for (const secret of ['someone', typed.password, 'admin-typo-secret']) expect(all).not.toContain(secret);
  });

  it('staff PIN sign-ins and failures are recorded against the member', async () => {
    const { t } = await setup();
    const number = '+16025550111';
    const agent = seedAgent(t.db, { first_name: 'Ondine', last_name: 'Varga', whatsapp: number, pin_hash: bcrypt.hashSync('0042', 4) });
    const login = (whatsapp: string, pin: string) =>
      t.app.inject({ method: 'POST', url: '/api/auth/agent/login', payload: { whatsapp, pin }, remoteAddress: freshIp() });

    const wrong = await login('(602) 555-0111', '9999');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ error: 'invalid_credentials', message: 'Wrong WhatsApp number or PIN.' });
    expect(newest(t)).toEqual(
      expect.objectContaining({ actor_kind: 'anonymous', actor_id: null, action: 'session.sign_in_failed', target_kind: 'staff', target_id: String(agent.id), detail: { method: 'pin', reason: 'bad_credentials' } }),
    );

    const ok = await login(number, '0042');
    expect(ok.statusCode).toBe(200);
    expect(newest(t)).toEqual(
      expect.objectContaining({ actor_kind: 'staff', actor_id: agent.id, action: 'session.sign_in', target_kind: 'staff', target_id: String(agent.id), detail: { method: 'pin' } }),
    );

    // Five wrong PINs in a row lock the agent: the 5th answer is 423 and is recorded as locked.
    for (let i = 0; i < 4; i++) expect((await login(number, '1111')).statusCode).toBe(401);
    const locked = await login(number, '1111');
    expect(locked.statusCode).toBe(423);
    expect(newest(t)).toEqual(
      expect.objectContaining({ action: 'session.sign_in_failed', target_id: String(agent.id), detail: { method: 'pin', reason: 'locked' } }),
    );

    const inactive = seedAgent(t.db, { whatsapp: '+16025550112', pin_hash: bcrypt.hashSync('0043', 4), active: false });
    expect((await login('+16025550112', '0043')).statusCode).toBe(401);
    expect(newest(t)).toEqual(
      expect.objectContaining({ action: 'session.sign_in_failed', target_kind: 'staff', target_id: String(inactive.id), detail: { method: 'pin', reason: 'inactive' } }),
    );

    // A number that is no agent's has no target, and the number itself is never stored.
    expect((await login('+16025550199', '0042')).statusCode).toBe(401);
    expect(newest(t)).toEqual(
      expect.objectContaining({ actor_kind: 'anonymous', action: 'session.sign_in_failed', target_kind: null, target_id: null, detail: { method: 'pin', reason: 'bad_credentials' } }),
    );
    const all = JSON.stringify(rows(t));
    for (const typed of ['5550', '0042', '9999', '1111', 'Ondine', 'Varga']) expect(all).not.toContain(typed);
  });

  it('a sign-out is recorded against who signed out, and nothing when signed out', async () => {
    const { t, admin } = await setup();
    const agent = seedAgent(t.db);
    const agentCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: agent.id, role: 'staff' });
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: agentCookie } })).json()).toEqual({ ok: true });
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: admin } })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/logout' })).statusCode).toBe(200);
    expect(parsed(t)).toEqual([
      expect.objectContaining({ actor_kind: 'staff', actor_id: agent.id, action: 'session.sign_out', detail: {} }),
      expect.objectContaining({ actor_kind: 'break_glass', actor_id: null, action: 'session.sign_out', detail: {} }),
    ]);
  });
});

describe('admin changes are audited', () => {
  it("a staff admin's actions are audited as staff with their id; the owner's as break-glass", async () => {
    const { t, admin: owner } = await setup();
    const staffAdmin = seedAgent(t.db, { role: 'admin' });
    const staffAdminCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: staffAdmin.id, role: 'admin' });
    const member = seedAgent(t.db);
    const put = (cookie: string, enabled: boolean) =>
      t.app.inject({ method: 'PUT', url: '/api/settings/auto-assign', headers: { cookie }, payload: { enabled } });

    expect((await put(staffAdminCookie, true)).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ actor_kind: 'staff', actor_id: staffAdmin.id, action: 'settings.change' }));
    const sendPin = await t.app.inject({ method: 'POST', url: `/api/staff/${member.id}/pin`, headers: { cookie: staffAdminCookie } });
    expect(sendPin.statusCode).toBe(200);
    expect(newest(t)).toEqual(
      expect.objectContaining({ actor_kind: 'staff', actor_id: staffAdmin.id, action: 'staff.pin_issue', target_kind: 'staff', target_id: String(member.id) }),
    );

    expect((await put(owner, false)).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ actor_kind: 'break_glass', actor_id: null, action: 'settings.change' }));

    // The log names the staff admin to admins, and the owner as break-glass.
    const page = (await t.app.inject({ url: '/api/audit', headers: { cookie: owner } })).json() as AuditPage;
    expect(page.entries.map((e) => [e.actor_kind, e.actor_name])).toEqual([
      ['break_glass', 'Owner (break-glass)'],
      ['staff', `${staffAdmin.first_name} ${staffAdmin.last_name}`],
      ['staff', `${staffAdmin.first_name} ${staffAdmin.last_name}`],
    ]);
  });

  it('a settings change records the key, never the value', async () => {
    const { t, admin } = await setup();
    const res = await t.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie: admin }, payload: { provider: 'openai', model: 'model-x' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, settings: { llm_provider: 'openai', llm_model: 'model-x' } });
    // The provider was already openai: only the key that changed is recorded.
    expect(parsed(t)).toEqual([
      expect.objectContaining({ actor_kind: 'break_glass', action: 'settings.change', target_kind: null, target_id: null, detail: { key: 'llm_model' } }),
    ]);

    expect((await t.app.inject({ method: 'PUT', url: '/api/settings/auto-assign', headers: { cookie: admin }, payload: { enabled: true } })).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'settings.change', detail: { key: 'auto_assign_round_robin' } }));
    const ignore = await t.app.inject({ method: 'PUT', url: '/api/settings/ignore-numbers', headers: { cookie: admin }, payload: { numbers: ['(480) 555-0177'] } });
    expect(ignore.json()).toMatchObject({ ignore_numbers: ['+14805550177'] });
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'settings.change', detail: { key: 'ignore_numbers' } }));
    // Saving the same values again changes nothing, so nothing more is recorded.
    await t.app.inject({ method: 'PUT', url: '/api/settings/auto-assign', headers: { cookie: admin }, payload: { enabled: true } });
    expect(rows(t)).toHaveLength(3);

    const all = JSON.stringify(rows(t));
    for (const value of ['model-x', '5550', 'true']) expect(all).not.toContain(value);
  });

  it('staff management is recorded', async () => {
    const { t, admin } = await setup();
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { cookie: admin },
      payload: { first_name: 'Ilse', last_name: 'Brandt', email: 'ilse@example.com', whatsapp: '+1 602 555 0133', categories: [], active: true, role: 'staff', title: null },
    });
    expect(created.statusCode).toBe(200);
    const id = (created.json() as { member: { id: number } }).member.id;
    const staffTarget = { target_kind: 'staff', target_id: String(id) };
    expect(parsed(t)).toEqual([
      expect.objectContaining({ actor_kind: 'break_glass', action: 'staff.create', ...staffTarget, detail: {} }),
      expect.objectContaining({ actor_kind: 'break_glass', action: 'staff.pin_issue', ...staffTarget, detail: {} }),
    ]);

    const patch = (payload: object) => t.app.inject({ method: 'PATCH', url: `/api/staff/${id}`, headers: { cookie: admin }, payload });
    expect((await patch({ active: false })).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.deactivate', ...staffTarget, detail: {} }));
    expect((await patch({ active: true })).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.activate', ...staffTarget }));
    expect((await patch({ first_name: 'Ilsa', last_name: 'Brandt', whatsapp: '(602) 555-0144' })).statusCode).toBe(200);
    // last_name was sent unchanged, so only the fields that changed are named.
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.update', ...staffTarget, detail: { fields: 'first_name,whatsapp' } }));
    expect((await patch({ role: 'admin', title: 'Front desk lead' })).statusCode).toBe(200);
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.update', ...staffTarget, detail: { fields: 'role,title' } }));
    const before = rows(t).length;
    expect((await patch({ first_name: 'Ilsa' })).statusCode).toBe(200);
    expect(rows(t)).toHaveLength(before);

    expect((await t.app.inject({ method: 'POST', url: `/api/staff/${id}/pin`, headers: { cookie: admin } })).json()).toEqual({ ok: true });
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.pin_issue', ...staffTarget }));

    const all = JSON.stringify(rows(t));
    for (const detail of ['Ilse', 'Ilsa', 'Brandt', 'example.com', '5550', 'Front desk']) expect(all).not.toContain(detail);
  });
});

/** Makes every audit insert fail, as a full disk or a broken migration would. Connection-scoped: gone with the app. */
const REFUSED = 'audit refused for the test';
const refuseAudit = (app: TestApp) =>
  app.db.exec(`CREATE TEMP TRIGGER test_refuse_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, '${REFUSED}'); END;`);
const allowAudit = (app: TestApp) => app.db.exec('DROP TRIGGER temp.test_refuse_audit');
const sessionCount = (app: TestApp) => app.db.prepare('SELECT COUNT(*) FROM sessions').pluck().get() as number;
const INTERNAL = { error: 'internal' };

describe('when the audit log refuses an entry', () => {
  it('the change it records is not made either', async () => {
    const { t, admin } = await setup();
    const number = '+16025550121';
    const agent = seedAgent(t.db, { whatsapp: number, pin_hash: bcrypt.hashSync('0042', 4) });
    const agentCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: agent.id, role: 'staff' });
    const agentRow = () => t.db.prepare('SELECT first_name, active FROM agents WHERE id = ?').get(agent.id);
    const agentBefore = agentRow();
    const llmBefore = getSettings(t.db).llm_model;
    const agentsBefore = t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get() as number;
    const sessionsBefore = sessionCount(t);
    refuseAudit(t);

    // A settings change: the setting is unchanged.
    const llm = await t.app.inject({ method: 'PUT', url: '/api/settings/llm', headers: { cookie: admin }, payload: { provider: 'openai', model: 'model-zz' } });
    expect(llm.statusCode).toBe(500);
    expect(llm.json()).toEqual(INTERNAL);
    expect(getSettings(t.db).llm_model).toBe(llmBefore);

    // A staff create: no agent row, and no PIN sent.
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/staff',
      headers: { cookie: admin },
      payload: { first_name: 'Tamsin', last_name: 'Holloway', email: 'tamsin@example.com', whatsapp: '+1 602 555 0122', categories: [], active: true, role: 'staff', title: null },
    });
    expect(created.statusCode).toBe(500);
    expect(t.db.prepare('SELECT COUNT(*) FROM agents').pluck().get()).toBe(agentsBefore);
    expect(t.deps.pins.issued).toEqual([]);

    // An admin sign-in and a PIN sign-in: no session row and no cookie.
    const adminLogin = await t.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: ADMIN, remoteAddress: freshIp() });
    expect(adminLogin.statusCode).toBe(500);
    expect(adminLogin.json()).toEqual(INTERNAL);
    expect(adminLogin.headers['set-cookie']).toBeUndefined();
    expect(sessionCount(t)).toBe(sessionsBefore);
    const pinLogin = await t.app.inject({ method: 'POST', url: '/api/auth/agent/login', payload: { whatsapp: number, pin: '0042' }, remoteAddress: freshIp() });
    expect(pinLogin.statusCode).toBe(500);
    expect(pinLogin.json()).toEqual(INTERNAL);
    expect(pinLogin.headers['set-cookie']).toBeUndefined();
    expect(sessionCount(t)).toBe(sessionsBefore);

    // A staff patch that renames and deactivates: the row is unchanged and the agent's session still works.
    const patched = await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/${agent.id}`,
      headers: { cookie: admin },
      payload: { first_name: 'X', active: false },
    });
    expect(patched.statusCode).toBe(500);
    expect(patched.json()).toEqual(INTERNAL);
    expect(agentRow()).toEqual(agentBefore);
    expect(sessionCount(t)).toBe(sessionsBefore);
    expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie: agentCookie } })).statusCode).toBe(200);

    // A failed sign-in that cannot be recorded answers 500 rather than 401: accepted.
    const wrong = await t.app.inject({ method: 'POST', url: '/api/auth/admin/login', payload: { ...ADMIN, password: 'wrong' }, remoteAddress: freshIp() });
    expect(wrong.statusCode).toBe(500);
    expect(rows(t)).toEqual([]);
  });

  it('a sign-out still ends the session, and the refusal is logged by error class only', async () => {
    const cap = captureLogger();
    t = await buildTestApp({ log: cap.log });
    const agent = seedAgent(t.db);
    const agentCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: agent.id, role: 'staff' });
    const admin = authCookie(t.app, t.db, { kind: 'owner' });
    refuseAudit(t);

    for (const cookie of [agentCookie, admin]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
      // The cookie is cleared: emptied and expired.
      expect(String(res.headers['set-cookie'])).toMatch(new RegExp(`^${SESSION_COOKIE}=;.*Expires=Thu, 01 Jan 1970`));
      expect((await t.app.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    }
    expect(sessionCount(t)).toBe(0);
    expect(rows(t)).toEqual([]);

    const refusals = cap.lines().filter((l) => l.msg === 'sign-out not audited');
    expect(refusals).toEqual([expect.objectContaining({ err: 'SqliteError' }), expect.objectContaining({ err: 'SqliteError' })]);
    expect(cap.text()).not.toContain(REFUSED);
  });

  it('no PIN goes out without its entry, and a failed send is still reported', async () => {
    const { t, admin } = await setup();
    // The real PIN service over the fake WhatsApp sender, so a send and a stored PIN are both visible.
    (t.deps as AppDeps).pins = createAgentPins(t.deps);
    const oldHash = bcrypt.hashSync('0042', 4);
    const agent = seedAgent(t.db, { whatsapp: '+16025550123', pin_hash: oldHash });
    const pinHash = () => t.db.prepare('SELECT pin_hash FROM agents WHERE id = ?').pluck().get(agent.id);
    const sendPin = () => t.app.inject({ method: 'POST', url: `/api/staff/${agent.id}/pin`, headers: { cookie: admin } });
    refuseAudit(t);

    const refused = await sendPin();
    expect(refused.statusCode).toBe(500);
    expect(refused.json()).toEqual(INTERNAL);
    expect(t.deps.waSender.sent).toEqual([]);
    expect(pinHash()).toBe(oldHash);

    // The entry records the issue; a send that then fails is still reported to the admin, and changes no PIN.
    allowAudit(t);
    t.deps.waSender.linked = false;
    const unsent = await sendPin();
    expect(unsent.statusCode).toBe(200);
    expect(unsent.json()).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(newest(t)).toEqual(expect.objectContaining({ action: 'staff.pin_issue', target_kind: 'staff', target_id: String(agent.id) }));
    expect(pinHash()).toBe(oldHash);
  });
});

describe('GET /api/audit', () => {
  it('only admins can read it', async () => {
    const { t, admin } = await setup();
    recordAudit(t.db, { actor: { kind: 'system' }, action: 'session.sign_out' });
    const agent = seedAgent(t.db);
    const agentCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: agent.id, role: 'staff' });
    const asAgent = await t.app.inject({ url: '/api/audit', headers: { cookie: agentCookie } });
    expect(asAgent.statusCode).toBe(403);
    expect(asAgent.json()).toEqual({ error: 'forbidden' });
    const signedOut = await t.app.inject({ url: '/api/audit' });
    expect(signedOut.statusCode).toBe(401);
    expect(signedOut.json()).toEqual({ error: 'unauthorized' });
    const asAdmin = await t.app.inject({ url: '/api/audit', headers: { cookie: admin } });
    expect(asAdmin.statusCode).toBe(200);
    expect((asAdmin.json() as AuditPage).entries).toHaveLength(1);
  });

  it('newest first, paged by before, filtered by action', async () => {
    const { t, admin } = await setup();
    tx(t.db, () => {
      for (let i = 0; i < 60; i++) {
        if (i % 6 === 0) recordAudit(t.db, { actor: { kind: 'break_glass' }, action: 'settings.change', detail: { key: 'llm_model' } });
        else recordAudit(t.db, { actor: { kind: 'system' }, action: 'session.sign_out' });
      }
    });
    const get = (query: string) => t.app.inject({ url: `/api/audit${query}`, headers: { cookie: admin } });

    const first = (await get('')).json() as AuditPage;
    expect(first.entries).toHaveLength(50);
    const ids = first.entries.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(first.next_before).toBe(ids.at(-1));

    const second = (await get(`?before=${first.next_before}`)).json() as AuditPage;
    expect(second.entries).toHaveLength(10);
    expect(second.next_before).toBeNull();
    expect(Math.max(...second.entries.map((e) => e.id))).toBeLessThan(ids.at(-1)!);

    const filtered = (await get('?action=settings.change')).json() as AuditPage;
    expect(filtered.entries).toHaveLength(10);
    expect(new Set(filtered.entries.map((e) => e.action))).toEqual(new Set(['settings.change']));
    expect(filtered.entries[0]).toMatchObject({ actor_kind: 'break_glass', actor_name: 'Owner (break-glass)', detail: { key: 'llm_model' } });
    expect(filtered.next_before).toBeNull();

    const small = (await get('?limit=7')).json() as AuditPage;
    expect(small.entries).toHaveLength(7);
    expect(small.next_before).toBe(small.entries[6]!.id);
  });

  it('limit is at most 200, and a bad query is refused', async () => {
    const { t, admin } = await setup();
    tx(t.db, () => {
      for (let i = 0; i < 205; i++) recordAudit(t.db, { actor: { kind: 'system' }, action: 'session.sign_out' });
    });
    const get = (query: string) => t.app.inject({ url: `/api/audit${query}`, headers: { cookie: admin } });
    expect(((await get('?limit=500')).json() as AuditPage).entries).toHaveLength(200);
    for (const bad of ['?limit=0', '?limit=x', '?before=-1', '?action=session.nope', '?actor_id=abc']) {
      const res = await get(bad);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json(), bad).toMatchObject({ error: 'invalid_query' });
      // The error body names the parameter, never echoes what was sent.
      expect(JSON.stringify(res.json()), bad).not.toContain('nope');
    }
  });
});
