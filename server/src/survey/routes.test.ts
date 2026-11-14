import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import { recordInbound } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';

// The clock is Tuesday 2026-11-10 10:00 in Phoenix, 17:00Z. Patients are invented; the numbers are +1 602 555 01xx.
const NOW = Date.parse('2026-11-10T17:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const EN = 'Thanks for contacting us. How did we do? Reply 1 (poor) to 5 (great). Reply STOP to opt out.';
const ES = 'Gracias por escribirnos. ¿Cómo lo hicimos? Responda del 1 (mal) al 5 (excelente). Responda STOP para no recibir más.';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

async function rig() {
  setClockForTests(() => NOW);
  t = await buildTestApp();
  const { app, db } = t;
  const admin = seedAgent(db, { first_name: 'Wren', last_name: 'Invented', role: 'admin' });
  const staff = seedAgent(db, { first_name: 'Quill', last_name: 'Invented', role: 'staff' });
  const cookies = {
    owner: authCookie(app, db, { kind: 'owner' }),
    admin: authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(app, db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'PUT', payload?: unknown, cookie?: string) =>
    app.inject({ method, url: '/api/survey/settings', ...(cookie ? { headers: { cookie } } : {}), ...(payload !== undefined ? { payload: payload as object } : {}) }).then((res) => ({ status: res.statusCode, body: res.json() as Record<string, unknown> }));
  const audit = () => db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'survey.settings' ORDER BY id").all();
  return { db, admin, cookies, call, audit };
}

let seq = 40;
function answer(db: TestApp['db'], answeredAt: string, o: { demo?: boolean; state?: string } = {}): void {
  seq += 1;
  const conversation = recordInbound(db, { channel: 'sms', address: `+160255501${seq}`, body: 'hello' }).conversation.id;
  const answered = (o.state ?? 'answered') === 'answered';
  db.prepare(
    `INSERT INTO survey_requests (conversation_id, resolved_at, handled_by, channel, address_key, state, send_at, sent_at, score, answered_at, demo, created_at)
     VALUES (?, ?, 'assistant', 'sms', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(conversation, answeredAt, `key_${seq}`, o.state ?? 'answered', answeredAt, answeredAt, answered ? 5 : null, answered ? answeredAt : null, o.demo ? 1 : 0, answeredAt);
}

describe('the survey routes', () => {
  it('admins read and change it, audited; staff 403', async () => {
    const r = await rig();

    // signed out 401, staff 403, on both routes
    for (const method of ['GET', 'PUT'] as const) {
      const body = { enabled: true, delay_minutes: 60 };
      const out = await r.call(method, method === 'PUT' ? body : undefined);
      expect([out.status, out.body]).toEqual([401, { error: 'unauthorized' }]);
      const member = await r.call(method, method === 'PUT' ? body : undefined, r.cookies.staff);
      expect(member.status, `${method} as staff`).toBe(403);
    }
    expect(await r.audit()).toEqual([]);
    expect((await r.call('GET', undefined, r.cookies.staff)).body).not.toHaveProperty('settings');

    // off by default, with the two texts, and answers counted over the last 30 days by the clock
    answer(r.db, new Date(NOW - 29 * DAY).toISOString());
    answer(r.db, new Date(NOW - 1000).toISOString(), { demo: true });
    answer(r.db, new Date(NOW - 31 * DAY).toISOString());
    answer(r.db, new Date(NOW - DAY).toISOString(), { state: 'sent' });
    for (const who of ['owner', 'admin'] as const) {
      const got = await r.call('GET', undefined, r.cookies[who]);
      expect([got.status, got.body], who).toEqual([200, { settings: { enabled: false, delay_minutes: 60 }, preview: { en: EN, es: ES }, answered_30d: 2 }]);
    }

    // an admin turns it on; the change is stored and audited by who, the action and the new state: never the delay
    const put = await r.call('PUT', { enabled: true, delay_minutes: 240 }, r.cookies.admin);
    expect([put.status, put.body]).toEqual([200, { settings: { enabled: true, delay_minutes: 240 } }]);
    expect((await r.call('GET', undefined, r.cookies.admin)).body).toMatchObject({ settings: { enabled: true, delay_minutes: 240 } });
    expect(r.db.prepare("SELECT value FROM settings WHERE key = 'survey_settings'").pluck().get()).toBe('{"enabled":true,"delay_minutes":240}');
    // the owner changes it too, and a change of only the delay is audited as well
    expect((await r.call('PUT', { enabled: true, delay_minutes: 1440 }, r.cookies.owner)).status).toBe(200);
    expect((await r.call('PUT', { enabled: false, delay_minutes: 15 }, r.cookies.admin)).body).toEqual({ settings: { enabled: false, delay_minutes: 15 } });
    expect(r.audit()).toEqual([
      { actor_kind: 'staff', actor_id: r.admin.id, action: 'survey.settings', target_kind: 'settings', target_id: 'survey', detail: '{"enabled":true}' },
      { actor_kind: 'break_glass', actor_id: null, action: 'survey.settings', target_kind: 'settings', target_id: 'survey', detail: '{"enabled":true}' },
      { actor_kind: 'staff', actor_id: r.admin.id, action: 'survey.settings', target_kind: 'settings', target_id: 'survey', detail: '{"enabled":false}' },
    ]);
  });

  it('a body that is not exactly the two fields is refused with invalid_input and changes nothing', async () => {
    const r = await rig();
    const bad: unknown[] = [
      {},
      { enabled: true },
      { delay_minutes: 60 },
      { enabled: 'yes', delay_minutes: 60 },
      { enabled: 1, delay_minutes: 60 },
      { enabled: true, delay_minutes: '60' },
      { enabled: true, delay_minutes: 14 },
      { enabled: true, delay_minutes: 1441 },
      { enabled: true, delay_minutes: 0 },
      { enabled: true, delay_minutes: -60 },
      { enabled: true, delay_minutes: 60.5 },
      { enabled: true, delay_minutes: null },
      { enabled: true, delay_minutes: 60, extra: 1 },
      [true, 60],
    ];
    for (const payload of bad) {
      const res = await r.call('PUT', payload, r.cookies.admin);
      expect([res.status, res.body], JSON.stringify(payload)).toEqual([400, { error: 'invalid_input' }]);
    }
    expect(r.db.prepare("SELECT COUNT(*) FROM settings WHERE key = 'survey_settings'").pluck().get()).toBe(0);
    expect(r.audit()).toEqual([]);
    // the bounds themselves are allowed
    for (const delay of [15, 1440]) expect((await r.call('PUT', { enabled: false, delay_minutes: delay }, r.cookies.admin)).status).toBe(200);
  });
});
