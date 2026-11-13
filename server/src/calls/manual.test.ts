import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, captureLogger, makeDeps, seedAgent, type TestApp } from '../../test/helpers.js';
import type { ManualCallInput } from '../contracts.js';
import { listEvents, listMessages } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { logManualCall } from './manual.js';
import { callDetail, callStats, listCalls } from './read.js';

// FD-103's hand-logged staff calls. Invented staff, patients and numbers; the clock is frozen at a Tuesday, 10:30
// practice time (17:30Z; Phoenix is UTC-7 all year).
const NOW_MS = Date.parse('2026-11-10T17:30:00.000Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const iso = (ms: number): string => new Date(ms).toISOString();
const PHONE = '+16025550142';
const REF_A = '3f0c6a52-8d4e-4b57-9f0a-0b1c2d3e4f50';
const REF_B = '9a7b1c2d-3e4f-4a50-8b61-72839405a6b7';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  setClockForTests(null);
});

function store() {
  setClockForTests(() => NOW_MS);
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ log: log.log });
  cleanups.push(() => tmp.cleanup());
  addCrmPatient(tmp.db, { id: 'pat_man_1', first_name: 'Wren', phone: '(602) 555-0142' });
  const staff = seedAgent(tmp.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return { deps, db: tmp.db, tmp, log, staff, actor: { kind: 'staff', id: staff.id } as const };
}

function input(o: Partial<ManualCallInput> = {}): ManualCallInput {
  return { patient_id: 'pat_man_1', direction: 'inbound', started_at: iso(NOW_MS - 30 * MIN), duration_min: 12, outcome: 'answered', note: '', client_ref: REF_A, ...o };
}

const count = (db: ReturnType<typeof store>['db'], sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;

describe('a hand-logged call', () => {
  it("a logged call sits on the patient's voice thread, with events at its times and no transcript", () => {
    const s = store();
    const { call, created } = logManualCall(s.deps, input({ note: 'Asked about Friday. Will confirm by text.' }), s.actor);
    expect(created).toBe(true);
    const row = s.db.prepare('SELECT * FROM calls WHERE id = ?').get(call.id) as Record<string, unknown>;
    expect(row).toMatchObject({
      provider_call_id: `manual:${REF_A}`,
      source: 'manual',
      direction: 'inbound',
      after_hours: 0,
      coverage: null,
      state: 'ended',
      answered_by: 'desk',
      handled_by: 'staff',
      end_reason: 'completed',
      outcome: 'answered',
      patient_id: 'pat_man_1',
      dial_message_id: null,
      handoff_team: null,
      handoff_via: null,
      started_at: '2026-11-10T17:00:00.000Z',
      answered_at: '2026-11-10T17:00:00.000Z',
      ended_at: '2026-11-10T17:12:00.000Z',
      duration_s: 720,
    });
    // The thread's words are never the call's: the ceiling is the floor.
    expect(row.message_ceiling).toBe(row.message_floor);
    // ids and codes only
    expect(JSON.parse(row.facts as string)).toEqual({ logged_by: s.staff.id });

    const conv = s.db.prepare('SELECT id, kind, channel, address, patient_id FROM conversations WHERE id = ?').get(row.conversation_id) as Record<string, unknown>;
    expect(conv).toMatchObject({ kind: 'patient', channel: 'voice', address: PHONE, patient_id: 'pat_man_1' });
    expect(call.conversation_id).toBe(conv.id);

    const events = listEvents(s.db, call.conversation_id).filter((e) => e.type.startsWith('call_'));
    expect(events.map((e) => [e.type, e.at, e.detail])).toEqual([
      ['call_started', '2026-11-10T17:00:00.000Z', { call_id: call.id, direction: 'inbound' }],
      ['call_ended', '2026-11-10T17:12:00.000Z', { call_id: call.id, outcome: 'answered' }],
    ]);
    expect(listEvents(s.db, call.conversation_id).some((e) => e.type === 'visit_booked')).toBe(false);

    // No transcript, no call turn, and the note is an internal one by the staff member.
    expect(callDetail(s.db, call.id)?.transcript).toEqual([]);
    const messages = listMessages(s.db, call.conversation_id);
    expect(messages.filter((m) => m.kind === 'call_turn')).toEqual([]);
    expect(messages.map((m) => [m.kind, m.direction, m.author_kind, m.author_id, m.body])).toEqual([['note', 'internal', 'staff', s.staff.id, 'Asked about Friday. Will confirm by text.']]);
  });

  it('each outcome and direction maps to the call as the table says; an empty note writes none', () => {
    const s = store();
    const cases: [ManualCallInput['direction'], ManualCallInput['outcome'], string | null, string | null, string, string | null][] = [
      ['inbound', 'answered', 'desk', 'completed', 'answered', '2026-11-10T17:00:00.000Z'],
      ['outbound', 'answered', 'person', 'completed', 'answered', '2026-11-10T17:00:00.000Z'],
      ['inbound', 'booked', 'desk', 'completed', 'booked', '2026-11-10T17:00:00.000Z'],
      ['outbound', 'booked', 'person', 'completed', 'booked', '2026-11-10T17:00:00.000Z'],
      ['inbound', 'rescheduled', 'desk', 'completed', 'rescheduled', '2026-11-10T17:00:00.000Z'],
      ['outbound', 'rescheduled', 'person', 'completed', 'rescheduled', '2026-11-10T17:00:00.000Z'],
      ['inbound', 'voicemail', 'voicemail', 'voicemail', 'voicemail', null],
      ['outbound', 'voicemail', 'voicemail', 'voicemail', 'voicemail', null],
      ['inbound', 'no_answer', null, 'no_answer', 'no_answer', null],
      ['outbound', 'no_answer', null, 'no_answer', 'no_answer', null],
    ];
    cases.forEach(([direction, outcome, answeredBy, endReason, stored, answeredAt], i) => {
      const ref = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      // A whitespace-only note counts as none.
      const { call } = logManualCall(s.deps, input({ direction, outcome, client_ref: ref, note: '   \n ' }), s.actor);
      const row = s.db.prepare('SELECT answered_by, end_reason, outcome, answered_at, direction, handled_by FROM calls WHERE id = ?').get(call.id);
      expect(row, `${direction} ${outcome}`).toEqual({ answered_by: answeredBy, end_reason: endReason, outcome: stored, answered_at: answeredAt, direction, handled_by: 'staff' });
    });
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_messages WHERE kind = 'note'")).toBe(0);
    // One thread for all of them: the patient's voice thread.
    expect(count(s.db, "SELECT COUNT(*) FROM conversations WHERE channel = 'voice'")).toBe(1);
  });

  it('a call at night is after hours, and an existing thread is the one used', () => {
    const s = store();
    // Monday 20:00 practice time (03:00Z the next day): closed.
    const { call } = logManualCall(s.deps, input({ started_at: '2026-11-10T03:00:00.000Z', duration_min: 4 }), s.actor);
    expect(call.after_hours).toBe(true);
    const day = logManualCall(s.deps, input({ client_ref: REF_B }), s.actor);
    expect(day.call.after_hours).toBe(false);
    expect(day.call.conversation_id).toBe(call.conversation_id);
  });

  it('it lists under Calls → Staff and counts in callStats as staff-answered', () => {
    const s = store();
    const inbound = logManualCall(s.deps, input(), s.actor).call;
    const outbound = logManualCall(s.deps, input({ direction: 'outbound', outcome: 'voicemail', client_ref: REF_B }), s.actor).call;
    const staff = listCalls(s.db, { filter: 'staff', day: null, patient_id: null, before: null, limit: 50 }).calls;
    expect(staff.map((c) => c.id)).toEqual([outbound.id, inbound.id]);
    expect(listCalls(s.db, { filter: 'agent', day: null, patient_id: null, before: null, limit: 50 }).calls).toEqual([]);
    expect(listCalls(s.db, { filter: 'all', day: null, patient_id: 'pat_man_1', before: null, limit: 50 }).calls).toHaveLength(2);
    expect(staff[1]).toMatchObject({ handled_by: 'staff', state: 'ended', outcome: 'answered', duration_s: 720, patient_id: 'pat_man_1', caller: PHONE, summary: 'Answered · Caller ID match' });
    expect(staff[0]).toMatchObject({ direction: 'outbound', summary: 'Left a voicemail · Caller ID match' });
    // What the function returned is what the list shows.
    expect(inbound).toEqual(staff[1]);

    const stats = callStats(s.db, { from: '2026-11-10', to: '2026-11-10' }, getPracticeProfile(s.db));
    expect(stats).toMatchObject({ calls: 2, inbound: 1, outbound: 1, staff_answered: 1, agent_answered: 0, agent_pct: 0, voicemails: 1 });
  });
});

describe('a retry', () => {
  it('a retry returns the same call; two at once make one', async () => {
    const s = store();
    const first = logManualCall(s.deps, input({ note: 'First words.' }), s.actor);
    // The first write wins, whatever the retry says.
    const again = logManualCall(s.deps, input({ outcome: 'voicemail', duration_min: 3, note: 'Different words.' }), s.actor);
    expect(again.created).toBe(false);
    expect(again.call).toEqual(first.call);
    expect(count(s.db, 'SELECT COUNT(*) FROM calls')).toBe(1);
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_messages WHERE kind = 'note'")).toBe(1);
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_events WHERE type IN ('call_started', 'call_ended')")).toBe(2);

    // Two connections on one database file (the driver is synchronous, so one process cannot interleave).
    const racing = input({ client_ref: REF_B, note: 'Raced.' });
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = [0, 1].map(
      () =>
        new Worker(new URL('./manual.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: s.tmp.file, clockMs: NOW_MS, input: racing, staffId: s.staff.id, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ id?: number; created?: boolean; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { id: number; created: boolean });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);
    expect(results.map((r) => r.error ?? null)).toEqual([null, null]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(count(s.db, 'SELECT COUNT(*) FROM calls WHERE provider_call_id = ?', `manual:${REF_B}`)).toBe(1);
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_messages WHERE kind = 'note' AND body = 'Raced.'")).toBe(1);
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_events WHERE type = 'call_started'")).toBe(2);
    expect(count(s.db, "SELECT COUNT(*) FROM conversation_events WHERE type = 'call_ended'")).toBe(2);
  });
});

// ───────────── the route ─────────────

interface Rig {
  t: TestApp;
  owner: string;
  member: string;
  memberId: number;
  log: ReturnType<typeof captureLogger>;
}

async function rig(): Promise<Rig> {
  setClockForTests(() => NOW_MS);
  const log = captureLogger();
  const t = await buildTestApp({ log: log.log });
  cleanups.push(() => t.cleanup());
  addCrmPatient(t.db, { id: 'pat_man_1', first_name: 'Wren', phone: '(602) 555-0142' });
  addCrmPatient(t.db, { id: 'pat_man_nophone', first_name: 'Odell', phone: null });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    log,
    memberId: member.id,
    owner: authCookie(t.app, t.db, { kind: 'owner' }, DAY),
    member: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }, DAY),
  };
}

const post = (r: Rig, cookie: string | null, payload: unknown) =>
  r.t.app.inject({ method: 'POST', url: '/api/calls/manual', headers: cookie ? { cookie } : {}, payload: payload as Record<string, unknown> });

describe('the route', () => {
  it('owner 403; time, duration and patient checks', async () => {
    const r = await rig();
    const calls = (): number => count(r.t.db, 'SELECT COUNT(*) FROM calls');
    const ok = (o: Partial<ManualCallInput>): ManualCallInput => input({ client_ref: crypto.randomUUID(), ...o });

    // Who.
    expect((await post(r, null, ok({}))).statusCode).toBe(401);
    expect((await post(r, r.owner, ok({}))).statusCode).toBe(403);
    expect(calls()).toBe(0);
    const good = await post(r, r.member, ok({ note: 'Hello' }));
    expect(good.statusCode).toBe(200);
    expect(Object.keys(good.json())).toEqual(['call']);
    expect(good.json().call).toMatchObject({ handled_by: 'staff', outcome: 'answered', duration_s: 720 });
    expect(calls()).toBe(1);

    // Times: refused with invalid_time, and nothing is written.
    const refused = async (o: Partial<ManualCallInput>, status: number, code: string): Promise<void> => {
      const before = calls();
      const res = await post(r, r.member, ok(o));
      expect([res.statusCode, res.json().error], JSON.stringify(o)).toEqual([status, code]);
      expect(calls()).toBe(before);
    };
    await refused({ started_at: iso(NOW_MS - 7 * DAY - MIN) }, 400, 'invalid_time');
    await refused({ started_at: iso(NOW_MS + 2 * MIN), duration_min: 1 }, 400, 'invalid_time');
    // Started in the past, but ending after now.
    await refused({ started_at: iso(NOW_MS - 3 * MIN), duration_min: 5 }, 400, 'invalid_time');
    // Exactly at the edges both ways: seven days old; ending now.
    expect((await post(r, r.member, ok({ started_at: iso(NOW_MS - 7 * DAY), duration_min: 5 }))).statusCode).toBe(200);
    expect((await post(r, r.member, ok({ started_at: iso(NOW_MS - 5 * MIN), duration_min: 5 }))).statusCode).toBe(200);
    expect((await post(r, r.member, ok({ started_at: iso(NOW_MS - 120 * MIN), duration_min: 120 }))).statusCode).toBe(200);
    // Duration and note.
    await refused({ duration_min: 0 }, 400, 'invalid_request');
    await refused({ duration_min: 121 }, 400, 'invalid_request');
    await refused({ duration_min: 2.5 }, 400, 'invalid_request');
    await refused({ note: 'x'.repeat(501) }, 400, 'invalid_request');
    expect((await post(r, r.member, ok({ note: 'x'.repeat(500) }))).statusCode).toBe(200);
    // Shape.
    await refused({ outcome: 'missed' as never }, 400, 'invalid_request');
    await refused({ client_ref: 'not-a-uuid' }, 400, 'invalid_request');
    await refused({ direction: 'sideways' as never }, 400, 'invalid_request');
    await refused({ started_at: 'yesterday' }, 400, 'invalid_request');
    expect((await post(r, r.member, { ...ok({}), extra: 1 })).statusCode).toBe(400);
    // Patient.
    await refused({ patient_id: 'pat_man_nobody' }, 404, 'not_found');
    await refused({ patient_id: 'pat_man_nophone' }, 400, 'no_phone');
    // The refusal names a code or fields, never the values.
    const bad = await post(r, r.member, ok({ note: 'x'.repeat(501), duration_min: 0 }));
    expect(bad.json()).toEqual({ error: 'invalid_request', message: 'invalid: duration_min, note' });

    // A retry through the route is the same call, and is not a second audit.
    const ref = crypto.randomUUID();
    const a = await post(r, r.member, ok({ client_ref: ref }));
    const b = await post(r, r.member, ok({ client_ref: ref, outcome: 'no_answer' }));
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(b.json().call).toEqual(a.json().call);
    expect(count(r.t.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'call.log' AND target_id = ?", String(a.json().call.id))).toBe(1);
  });

  it('audit and logs carry ids only', async () => {
    const r = await rig();
    const note = 'Quibble about the Zanzibar crown invoice.';
    const res = await post(r, r.member, input({ note, started_at: iso(NOW_MS - 20 * MIN) }));
    expect(res.statusCode).toBe(200);
    const id = res.json().call.id as number;
    const rows = r.t.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'call.log'").all();
    expect(rows).toEqual([{ actor_kind: 'staff', actor_id: r.memberId, target_kind: 'call', target_id: String(id), detail: JSON.stringify({ call: id }) }]);

    const everything = [JSON.stringify(r.t.db.prepare('SELECT * FROM audit_log').all()), r.log.text()];
    for (const text of everything) {
      for (const secret of [note, 'Zanzibar', PHONE, '602', 'Wren']) expect(text, secret).not.toContain(secret);
    }
    // The answer to the staff member who typed it is theirs; the note is not part of the call's list item.
    expect(res.body).not.toContain(note);
    const lines = r.log.lines().filter((l) => l.msg === 'call logged');
    expect(lines).toHaveLength(1);
    const convId = res.json().call.conversation_id;
    expect(lines[0]).toMatchObject({ call_id: id, conversation_id: convId, outcome: 'answered', status: 'created' });
    // The record's own columns: ids and codes only.
    expect(r.t.db.prepare('SELECT facts, actions FROM calls WHERE id = ?').get(id)).toEqual({ facts: JSON.stringify({ logged_by: r.memberId }), actions: '[]' });
  });
});

