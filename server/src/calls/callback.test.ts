import { Worker } from 'node:worker_threads';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, makeDeps, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { bookedCounts, getCallbackHours } from '../callbacks/book.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type CrmPatientRow, type PracticeProfile } from '../contracts.js';
import { getConversation, openPatientConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { PatientNote } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { asapTime } from './callback.js';

// FD-65's staff Call back. Real database and Dentrix mock; the calls are written straight into the record. Invented
// staff and numbers. The clock is pinned to a Tuesday at 10:00 practice time (open 07:30-16:30).
const TODAY = '2026-11-10';
const phx = (date: string, time: string): string => zonedInstant(date, time, PRACTICE_TIME_ZONE).toISOString();
let clockMs = Date.parse(phx(TODAY, '10:00'));
// Sessions last a day, so a test can move the clock hours ahead.
const DAY_MS = 24 * 3_600_000;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  setClockForTests(null);
});

interface Setup {
  t: TestApp;
  mocks: RunningMocks;
  staffId: number;
  owner: string;
  member: string;
}

async function setup(): Promise<Setup> {
  clockMs = Date.parse(phx(TODAY, '10:00'));
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(t.deps)).ok).toBe(true);
  createTeam(t.db, { key: 'front_office', name: 'Front office' });
  createTeam(t.db, { key: 'billing', name: 'Billing' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    mocks,
    staffId: member.id,
    owner: authCookie(t.app, t.db, { kind: 'owner' }, DAY_MS),
    member: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }, DAY_MS),
  };
}

function req(t: TestApp, method: 'GET' | 'POST', url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> {
  const opts: InjectOptions = { method, url, headers: cookie ? { cookie } : {} };
  if (payload !== undefined) opts.payload = payload as InjectOptions['payload'];
  return t.app.inject(opts);
}

let seq = 0;
/** An ended inbound call on its own voice thread: the caller's number is the thread's address. */
function insertCall(db: Db, o: { phone?: string; patient_id?: string | null } = {}): { id: number; phone: string; conversation_id: number } {
  seq += 1;
  const phone = o.phone ?? `+160255502${String(seq).padStart(2, '0')}`;
  const conv = openPatientConversation(db, { channel: 'voice', address: phone, patient_id: o.patient_id ?? null }, { kind: 'system' }).conversation;
  const at = phx(TODAY, '09:00');
  const id = Number(
    db
      .prepare(
        `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, patient_id, handoff_team, handoff_via,
                            message_floor, message_ceiling, event_floor, turn_floor, facts, started_at, ended_at, duration_s, created_at, updated_at)
         VALUES (?, ?, 'inbound', 'ended', 'agent', 'agent', 'answered', ?, NULL, NULL, 0, NULL, 0, 0, '{"identity":"unverified"}', ?, ?, 20, ?, ?)`,
      )
      .run(`call_cb_${seq}`, conv.id, o.patient_id ?? null, at, at, at, at).lastInsertRowid,
  );
  return { id, phone, conversation_id: conv.id };
}

/** A patient on file for exactly one number, English-speaking. */
function patient(db: Db, skip = 0): CrmPatientRow & { phone: string } {
  const rows = db
    .prepare(
      `SELECT * FROM crm_patients WHERE status = 'active' AND preferred_language = 'en'
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`,
    )
    .all() as (CrmPatientRow & { phone: string })[];
  const p = rows[skip];
  if (!p) throw new Error('no such patient in the dataset');
  return p;
}

const row = (t: TestApp, id: number): ConversationRow => getConversation(t.db, id) as ConversationRow;
const callbackRows = (db: Db) => db.prepare('SELECT * FROM callbacks ORDER BY id').all() as { id: number; phone: string; conversation_id: number; patient_id: string | null; source: string; team_key: string; at: string; state: string }[];
const backAt = (time: string, date = TODAY): string => phx(date, time);

describe('a staff Call back', () => {
  it("Call back from a call books a staff callback for the caller's number with the team's item, both promises and a Dentrix note", async () => {
    const { t, mocks, member } = await setup();
    const p = patient(t.db);
    const c = insertCall(t.db, { phone: p.phone, patient_id: p.id });
    const at = backAt('15:00');

    const res = await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at });
    expect(res.statusCode).toBe(200);
    const cb = (res.json() as { callback: Record<string, unknown> }).callback;
    expect(cb).toMatchObject({ team_key: 'billing', at, patient_id: p.id, conversation_id: c.conversation_id, state: 'booked', outcome: null, note_state: 'written', source: 'staff' });

    expect(callbackRows(t.db)).toMatchObject([{ id: cb.id, phone: p.phone, conversation_id: c.conversation_id, source: 'staff', team_key: 'billing' }]);
    // The team's item, and FD-23's callback promise on the item and on the thread.
    const billing = t.db.prepare("SELECT id FROM teams WHERE key = 'billing'").pluck().get() as number;
    expect(row(t, cb.item_id as number)).toMatchObject({ kind: 'operations', team_id: billing, title: 'Billing callback today at 3:00 PM', promise_kind: 'callback', promise_due_at: at });
    expect(row(t, c.conversation_id)).toMatchObject({ promise_kind: 'callback', promise_due_at: at });
    // The Dentrix note, written by staff.
    const notes = mocks.store.list<PatientNote>('patient_note').filter((n) => n.patient_id === p.id);
    expect(notes.map((n) => [n.text, n.category, n.author])).toEqual([['Billing callback today at 3:00 PM', 'callback', 'staff']]);
  });

  it('asap is the next quarter hour 15 minutes out while open, else the next opening', () => {
    const P = DEFAULT_PRACTICE_PROFILE; // Mon-Fri 07:30-16:30, 2026-11-10 is a Tuesday
    const asap = (date: string, time: string, p: PracticeProfile = P): string => asapTime(zonedInstant(date, time, PRACTICE_TIME_ZONE), p).toISOString();
    // Open: exactly a quarter hour 15 minutes out, else rounded up.
    expect(asap(TODAY, '10:00')).toBe(phx(TODAY, '10:15'));
    expect(asap(TODAY, '10:01')).toBe(phx(TODAY, '10:30'));
    expect(asap(TODAY, '10:14')).toBe(phx(TODAY, '10:30'));
    expect(asapTime(new Date(zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime() + 1_000), P).toISOString()).toBe(phx(TODAY, '10:30'));
    // Before opening, and a quarter hour that would land on closing (closing is exclusive): the next opening.
    expect(asap(TODAY, '06:00')).toBe(phx(TODAY, '07:30'));
    expect(asap(TODAY, '16:10')).toBe(phx('2026-11-11', '07:30'));
    expect(asap(TODAY, '16:20')).toBe(phx('2026-11-11', '07:30'));
    expect(asap(TODAY, '23:00')).toBe(phx('2026-11-11', '07:30'));
    // A weekend and a holiday skip to the next open day.
    expect(asap('2026-11-13', '16:20')).toBe(phx('2026-11-16', '07:30'));
    expect(asap('2026-11-14', '11:00')).toBe(phx('2026-11-16', '07:30'));
    expect(asap(TODAY, '16:20', { ...P, holidays: ['2026-11-11'] })).toBe(phx('2026-11-12', '07:30'));
    // An opening that is not on a quarter hour is rounded up to one.
    const odd: PracticeProfile = { ...P, hours: { ...P.hours, wed: { open: '07:10', close: '16:30' } } };
    expect(asap(TODAY, '17:00', odd)).toBe(phx('2026-11-11', '07:15'));
  });

  it("a patient Call back uses the mirror's phone; with none it is no_phone", async () => {
    const { t, member } = await setup();
    const p = patient(t.db);
    const at = backAt('15:00');
    const res = await req(t, 'POST', '/api/calls/callback', member, { patient_id: p.id, team_key: 'front_office', at });
    expect(res.statusCode).toBe(200);
    const cb = (res.json() as { callback: { id: number; conversation_id: number; patient_id: string } }).callback;
    expect(cb.patient_id).toBe(p.id);
    expect(callbackRows(t.db)).toMatchObject([{ id: cb.id, phone: p.phone, source: 'staff', team_key: 'front_office' }]);
    // The patient's voice thread, opened for the patient.
    expect(row(t, cb.conversation_id)).toMatchObject({ kind: 'patient', channel: 'voice', address: p.phone, patient_id: p.id });

    const bare = patient(t.db, 1);
    t.db.prepare('UPDATE crm_patients SET phone = NULL WHERE id = ?').run(bare.id);
    const threads = (t.db.prepare('SELECT count(*) FROM conversations').pluck().get() as number);
    const none = await req(t, 'POST', '/api/calls/callback', member, { patient_id: bare.id, team_key: 'front_office', at });
    expect([none.statusCode, none.json()]).toEqual([400, { error: 'no_phone' }]);
    expect(t.db.prepare('SELECT count(*) FROM conversations').pluck().get()).toBe(threads);
    expect(callbackRows(t.db)).toHaveLength(1);

    // Neither, both, and an unknown call or patient.
    for (const body of [{ team_key: 'billing', at }, { call_id: 1, patient_id: p.id, team_key: 'billing', at }]) {
      const bad = await req(t, 'POST', '/api/calls/callback', member, body);
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: 'invalid_request' });
      expect(bad.body).toContain('call_id');
      expect(bad.body).toContain('patient_id');
    }
    const ghostPatient = await req(t, 'POST', '/api/calls/callback', member, { patient_id: 'pat_nobody', team_key: 'billing', at });
    expect([ghostPatient.statusCode, ghostPatient.json()]).toEqual([404, { error: 'not_found' }]);
    const ghostCall = await req(t, 'POST', '/api/calls/callback', member, { call_id: 99999, team_key: 'billing', at });
    expect([ghostCall.statusCode, ghostCall.json()]).toEqual([404, { error: 'not_found' }]);
    const team = await req(t, 'POST', '/api/calls/callback', member, { patient_id: p.id, team_key: 'marketing_desk', at });
    expect([team.statusCode, team.json()]).toEqual([400, { error: 'unknown_team' }]);
    expect(team.body).not.toContain('marketing_desk');
    expect(callbackRows(t.db)).toHaveLength(1);
  });

  it('two Call backs on one call at once book one; the other is 409 callback_exists', async () => {
    // Two connections to one database file: a booking is one write transaction, so only a second connection can race it.
    clockMs = Date.parse(phx(TODAY, '10:00'));
    setClockForTests(() => clockMs);
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    createTeam(tmp.db, { key: 'billing', name: 'Billing' });
    const staff = seedAgent(tmp.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
    const calls = [insertCall(tmp.db), insertCall(tmp.db), insertCall(tmp.db)];
    void deps;

    const gate = new Int32Array(new SharedArrayBuffer(4));
    // Three calls, two workers each, all released in the same instant.
    const workers = calls.flatMap((c) =>
      [0, 1].map(
        () =>
          new Worker(new URL('./callback.race.worker.mjs', import.meta.url), {
            workerData: { file: tmp.file, callId: c.id, staffId: staff.id, teamKey: 'billing', at: backAt('15:00'), clockMs, start: gate.buffer },
          }),
      ),
    );
    const results = workers.map(
      (w) =>
        new Promise<{ id?: number; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { id?: number; error?: string });
          });
        }),
    );
    // A worker that fails to start fails the test here, not by a timeout.
    await Promise.all(workers.map((w) => new Promise((resolve, reject) => (w.once('message', resolve), w.once('error', reject)))));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const out = await Promise.all(results);
    for (let i = 0; i < calls.length; i += 1) {
      const pair = out.slice(i * 2, i * 2 + 2);
      expect(pair.map((o) => (o.id !== undefined ? 'booked' : o.error)).sort()).toEqual(['booked', 'callback_exists']);
    }
    expect(callbackRows(tmp.db).map((r) => r.conversation_id).sort()).toEqual(calls.map((c) => c.conversation_id).sort());
  });

  it('a time off the quarter hour, past, while closed or over 14 days out is refused', async () => {
    const { t, member } = await setup();
    const c = insertCall(t.db);
    const refused = async (at: string): Promise<[number, unknown]> => {
      const res = await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at });
      return [res.statusCode, res.json()];
    };
    const bad = [400, { error: 'bad_time' }];
    // Each is wrong in one way only.
    expect(await refused(backAt('15:10'))).toEqual(bad); // open, ahead, near: off the quarter hour
    expect(await refused(backAt('09:00'))).toEqual(bad); // a quarter hour, open, within 14 days: in the past
    expect(await refused(backAt('17:00'))).toEqual(bad); // a quarter hour, ahead, within 14 days: closed
    expect(await refused(backAt('10:00', '2026-11-25'))).toEqual(bad); // a quarter hour, open, ahead: 15 days out
    expect(await refused('2026-11-10T15:00:00.000+00:00x')).toMatchObject([400, { error: 'invalid_request' }]);
    expect(callbackRows(t.db)).toEqual([]);
    expect(t.db.prepare("SELECT count(*) FROM audit_log WHERE action = 'call.callback'").pluck().get()).toBe(0);

    // Exactly 14 days out, open, on the quarter hour: booked.
    const ok = await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at: backAt('10:00', '2026-11-24') });
    expect(ok.statusCode).toBe(200);
  });

  it('Call back needs a signed-in user and is audited with the callback id only', async () => {
    const { t, staffId, owner, member } = await setup();
    const p = patient(t.db);
    const c = insertCall(t.db, { phone: p.phone, patient_id: p.id });
    const at = backAt('15:00');
    expect((await req(t, 'POST', '/api/calls/callback', null, { call_id: c.id, team_key: 'billing', at })).statusCode).toBe(401);
    expect((await req(t, 'GET', '/api/calls/callback-slots?team_key=billing', null)).statusCode).toBe(401);
    expect(callbackRows(t.db)).toEqual([]);
    const audits = () => t.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'call.callback' ORDER BY id").all();
    expect(audits()).toEqual([]);

    const first = await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at });
    const id1 = (first.json() as { callback: { id: number } }).callback.id;
    // The owner books for a patient: break-glass, and the target is the patient.
    const other = patient(t.db, 1);
    const second = await req(t, 'POST', '/api/calls/callback', owner, { patient_id: other.id, team_key: 'front_office', at });
    expect(second.statusCode).toBe(200);
    const id2 = (second.json() as { callback: { id: number } }).callback.id;
    expect(audits()).toEqual([
      { actor_kind: 'staff', actor_id: staffId, target_kind: 'call', target_id: String(c.id), detail: JSON.stringify({ callback_id: id1 }) },
      { actor_kind: 'break_glass', actor_id: null, target_kind: 'patient', target_id: other.id, detail: JSON.stringify({ callback_id: id2 }) },
    ]);
    // A refused one is not audited, and nothing in a row names a number.
    expect((await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at })).statusCode).toBe(409);
    expect(audits()).toHaveLength(2);
    expect(JSON.stringify(audits())).not.toContain(p.phone);
  });

  it('a booked callback whose time has passed does not block a new one', async () => {
    const { t, member } = await setup();
    const c = insertCall(t.db);
    const book = (time: string) => req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at: backAt(time) });
    const first = await book('11:00');
    expect(first.statusCode).toBe(200);
    // While its time is ahead, another is refused; a callback already done blocks nothing.
    const blocked = await book('15:00');
    expect([blocked.statusCode, blocked.json()]).toEqual([409, { error: 'callback_exists' }]);
    clockMs = Date.parse(phx(TODAY, '11:30'));
    const later = await book('15:00');
    expect(later.statusCode).toBe(200);
    expect(callbackRows(t.db).map((r) => [r.state, r.at])).toEqual([
      ['booked', backAt('11:00')],
      ['booked', backAt('15:00')],
    ]);
    // Outcome recorded: the next one is not blocked either.
    const done = (later.json() as { callback: { id: number } }).callback.id;
    expect((await req(t, 'POST', `/api/callbacks/${done}/outcome`, member, { outcome: 'reached' })).statusCode).toBe(200);
    expect((await book('16:00')).statusCode).toBe(200);
  });

  it('the slots route offers asap and the team\'s open times, at most three', async () => {
    const { t, member } = await setup();
    const url = (team: string) => `/api/calls/callback-slots?team_key=${team}`;
    // No hours for the team: asap only.
    const none = await req(t, 'GET', url('billing'), member);
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ asap: phx(TODAY, '10:15'), slots: [] });

    const hours = { teams: { billing: { days: { tue: [['13:00', '14:00']], wed: [['09:00', '10:00']] }, per_slot: 1 } }, lead_minutes: 30 };
    t.db.prepare("INSERT INTO settings (key, value) VALUES ('callback_hours', ?)").run(JSON.stringify(hours));
    expect(getCallbackHours(t.db).teams.billing).toBeDefined();
    const some = await req(t, 'GET', url('billing'), member);
    expect(some.json()).toEqual({
      asap: phx(TODAY, '10:15'),
      slots: [
        { at: phx(TODAY, '13:00'), label: 'today at 1:00 PM' },
        { at: phx(TODAY, '13:15'), label: 'today at 1:15 PM' },
        { at: phx(TODAY, '13:30'), label: 'today at 1:30 PM' },
      ],
    });
    // A booked slot is not offered again.
    const c = insertCall(t.db);
    expect((await req(t, 'POST', '/api/calls/callback', member, { call_id: c.id, team_key: 'billing', at: phx(TODAY, '13:00') })).statusCode).toBe(200);
    expect(bookedCounts(t.db, 'billing', phx(TODAY, '00:00')).get(phx(TODAY, '13:00'))).toBe(1);
    expect(((await req(t, 'GET', url('billing'), member)).json() as { slots: { at: string }[] }).slots[0]?.at).toBe(phx(TODAY, '13:15'));

    const unknown = await req(t, 'GET', url('marketing_desk'), member);
    expect([unknown.statusCode, unknown.json()]).toEqual([400, { error: 'unknown_team' }]);
    expect((await req(t, 'GET', '/api/calls/callback-slots', member)).statusCode).toBe(400);
  });
});
