import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import { countDrop } from '../channels/drops.js';
import { isDemoAllowlisted } from '../gate/allowlist.js';
import { outreachPaused } from '../gate/gate.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

describe('the gate routes', () => {
  it('gate settings and the allowlist are admin-only and audited without the phone', async () => {
    const captured = captureLogger();
    captured.log.level = 'debug';
    t = await buildTestApp({ log: captured.log });
    const { app, db } = t;
    const owner = authCookie(app, db, { kind: 'owner' });
    const admin = seedAgent(db, { role: 'admin', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
    const adminCookie = authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    const member = seedAgent(db, { role: 'staff', email: 'pell.ruddock@example.com', whatsapp: '+16025550174' });
    const memberCookie = authCookie(app, db, { kind: 'staff', staff_id: member.id, role: 'staff' });
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, cookie?: string, payload?: unknown) =>
      app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload !== undefined ? { payload: payload as object } : {}) });

    const routes: ['GET' | 'POST' | 'DELETE', string, unknown?][] = [
      ['GET', '/api/gate'],
      ['POST', '/api/gate/outreach/pause'],
      ['POST', '/api/gate/outreach/resume'],
      ['POST', '/api/gate/demo-allowlist', { phone: '+16025550142', label: 'Demo phone' }],
      ['DELETE', '/api/gate/demo-allowlist/%2B16025550142'],
    ];
    for (const [method, url, body] of routes) {
      expect((await call(method, url, undefined, body)).statusCode, `${method} ${url} signed out`).toBe(401);
      const staff = await call(method, url, memberCookie, body);
      expect(staff.statusCode, `${method} ${url} staff`).toBe(403);
      expect(staff.json()).toEqual({ error: 'forbidden' });
    }
    expect(outreachPaused(db)).toBe(false);
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(false);

    const empty = await call('GET', '/api/gate', owner);
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ outreach_paused: false, batch_caps: {}, allowlist: [] });

    // The kill switch, by the owner and by a staff admin.
    const paused = await call('POST', '/api/gate/outreach/pause', adminCookie);
    expect(paused.statusCode).toBe(200);
    expect(paused.json()).toMatchObject({ outreach_paused: true });
    expect(outreachPaused(db)).toBe(true);
    expect((await call('POST', '/api/gate/outreach/resume', owner)).json()).toMatchObject({ outreach_paused: false });
    expect(outreachPaused(db)).toBe(false);

    // A number in any common form is kept as E.164; the same number twice is a conflict.
    const added = await call('POST', '/api/gate/demo-allowlist', adminCookie, { phone: '(602) 555-0142', label: 'Demo phone' });
    expect(added.statusCode).toBe(200);
    expect(added.json().allowlist).toEqual([{ phone: '+16025550142', label: 'Demo phone', added_at: expect.any(String) }]);
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(true);
    expect((await call('POST', '/api/gate/demo-allowlist', owner, { phone: '+16025550142', label: 'Again' })).statusCode).toBe(409);
    // A bad body names its fields, never what was sent.
    // Sixteen digits: no phone number has that many.
    const bad = await call('POST', '/api/gate/demo-allowlist', owner, { phone: '+6025550199999999', label: '' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toContain('5550199');
    expect(bad.json()).toEqual({ error: 'invalid_request', message: 'invalid: phone, label' });
    // The settings card sends what was typed, so a mistyped US number must be refused here (REV-156-157 B2).
    for (const phone of ['555 555 0123', '602 155 0123']) {
      const typo = await call('POST', '/api/gate/demo-allowlist', owner, { phone, label: 'Typo' });
      expect(typo.statusCode, phone).toBe(400);
      expect(typo.body, phone).not.toContain('0123');
    }
    expect((await call('GET', '/api/gate', memberCookie)).statusCode).toBe(403);

    const removed = await call('DELETE', '/api/gate/demo-allowlist/%2B16025550142', owner);
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ outreach_paused: false, batch_caps: {}, allowlist: [] });
    expect(isDemoAllowlisted(db, '+16025550142')).toBe(false);
    expect((await call('DELETE', '/api/gate/demo-allowlist/%2B16025550142', owner)).statusCode).toBe(404);

    // Audited by action and actor, with no detail: the phone is in no audit row, and in no log line.
    const audit = db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'gate.%' ORDER BY id").all();
    expect(audit).toEqual([
      { actor_kind: 'staff', actor_id: admin.id, action: 'gate.outreach_pause', target_kind: null, target_id: null, detail: '{}' },
      { actor_kind: 'break_glass', actor_id: null, action: 'gate.outreach_resume', target_kind: null, target_id: null, detail: '{}' },
      { actor_kind: 'staff', actor_id: admin.id, action: 'gate.allowlist_add', target_kind: null, target_id: null, detail: '{}' },
      { actor_kind: 'break_glass', actor_id: null, action: 'gate.allowlist_remove', target_kind: null, target_id: null, detail: '{}' },
    ]);
    const auditText = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    const logText = captured.text();
    for (const value of ['5550142', '555-0142', '5550199', 'Demo phone']) {
      expect(auditText, value).not.toContain(value);
      expect(logText, value).not.toContain(value);
    }
  });

  it('a failing DELETE is still logged, without the phone', async () => {
    const captured = captureLogger();
    captured.log.level = 'debug';
    t = await buildTestApp({ log: captured.log });
    const owner = authCookie(t.app, t.db, { kind: 'owner' });
    t.db.exec('DROP TABLE demo_allowlist');
    const res = await t.app.inject({ method: 'DELETE', url: '/api/gate/demo-allowlist/%2B16025550142', headers: { cookie: owner } });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('5550142');
    // The route's own request lines (which carry the URL) stay out; its failure does not.
    const failures = captured.lines().filter((l) => l.msg === 'request failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ level: 50, err_class: 'SqliteError' });
    expect(failures[0]).not.toHaveProperty('err');
    expect(captured.lines().filter((l) => l.msg === 'incoming request' || l.msg === 'request completed')).toEqual([]);
    expect(captured.text()).not.toContain('5550142');
  });

  it('drops are admin-only', async () => {
    // Tuesday 2026-11-10, 10:00 in Phoenix (17:00 UTC): the practice day is the 10th whatever UTC says.
    const restore = freezeClock('2026-11-10T17:00:00.000Z');
    try {
      t = await buildTestApp();
      const { app, db } = t;
      const owner = authCookie(app, db, { kind: 'owner' });
      const admin = seedAgent(db, { role: 'admin', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
      const adminCookie = authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
      const member = seedAgent(db, { role: 'staff', email: 'pell.ruddock@example.com', whatsapp: '+16025550174' });
      const memberCookie = authCookie(app, db, { kind: 'staff', staff_id: member.id, role: 'staff' });
      const get = (cookie?: string) => app.inject({ method: 'GET', url: '/api/gate/drops', ...(cookie ? { headers: { cookie } } : {}) });

      countDrop(db, 'whatsapp', 'not_allowlisted', '2026-11-10');
      countDrop(db, 'whatsapp', 'not_allowlisted', '2026-11-10');
      // The 14 practice days are the 28th through today; the 27th is outside them.
      countDrop(db, 'whatsapp', 'not_allowlisted', '2026-10-28');
      countDrop(db, 'whatsapp', 'not_allowlisted', '2026-10-27');

      expect((await get()).statusCode).toBe(401);
      const staff = await get(memberCookie);
      expect(staff.statusCode).toBe(403);
      expect(staff.json()).toEqual({ error: 'forbidden' });

      const days = [
        { day: '2026-10-28', channel: 'whatsapp', reason: 'not_allowlisted', count: 1 },
        { day: '2026-11-10', channel: 'whatsapp', reason: 'not_allowlisted', count: 2 },
      ];
      for (const cookie of [owner, adminCookie]) {
        const res = await get(cookie);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ days });
      }
    } finally {
      restore();
    }
  });
});
