import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { callRig, callRow, mockCall, OPEN_AT, settle, soloPatient, until, type CallRig } from '../../test/calls.js';
import { captureLogger, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { CallOutcome } from '../contracts.js';
import { addEvent, getConversation, listEvents, openPatientConversation, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { sendThroughGate } from '../gate/gate.js';
import { readablePhone } from '../lib/phone.js';
import { setClockForTests } from '../lib/clock.js';
import { setCallee } from '../mocks/voice/calls.js';
import { callOutcome, CALL_LOST_AFTER_MS, finishCall, type CallEndHandler, type OutcomeFacts } from './finish.js';
import { callLine } from './texts.js';

// FD-64's end of a call: the record, the outcome, what follows the commit, and the sweep. Invented numbers only.
const CALLER = '+16025550175';
const T0 = Date.parse(OPEN_AT);

const base: OutcomeFacts = { direction: 'inbound', answered_by: 'agent', handoff_vias: [], booked: false, rescheduled: false, new_patient: false, callback: false, forwarded: false, voicemail: false };

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  setClockForTests(null);
});

function store(log = captureLogger()): { deps: TestDeps; db: Db; tmp: TmpDb; log: typeof log } {
  setClockForTests(() => T0);
  const { deps, tmp } = makeDeps({ log: log.log });
  cleanups.push(() => tmp.cleanup());
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  return { deps, db: tmp.db, tmp, log };
}

/** A calls row on a new voice thread, live, with its floors at the thread's current ids. */
function insertCall(db: Db, o: { direction?: 'inbound' | 'outbound'; answered_by?: string | null; handled_by?: string | null; started_at?: string; provider?: string } = {}): { id: number; conversation: number } {
  const conv = openPatientConversation(db, { channel: 'voice', address: CALLER }, { kind: 'system' }).conversation;
  const at = o.started_at ?? new Date(T0).toISOString();
  const max = (t: string): number => db.prepare(`SELECT COALESCE(MAX(id), 0) FROM ${t} WHERE conversation_id = ?`).pluck().get(conv.id) as number;
  const id = Number(
    db
      .prepare(
        `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
         VALUES (?, ?, ?, 'in_progress', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(o.provider ?? `call_t${Math.random().toString(36).slice(2)}`, conv.id, o.direction ?? 'inbound', o.answered_by === undefined ? 'agent' : o.answered_by, o.handled_by === undefined ? 'agent' : o.handled_by, max('conversation_messages'), max('conversation_events'), max('assistant_turns'), at, at, at).lastInsertRowid,
  );
  return { id, conversation: conv.id };
}

describe('the outcome', () => {
  it('each outcome comes from the call\'s events and turns', async () => {
    const cases: [Partial<OutcomeFacts>, CallOutcome][] = [
      [{ handoff_vias: ['card:money', 'card:emergency'], booked: true }, 'urgent_handoff'],
      [{ booked: true, new_patient: true }, 'new_patient_booked'],
      [{ booked: true }, 'booked'],
      [{ rescheduled: true }, 'rescheduled'],
      [{ handoff_vias: ['card:prescription'] }, 'handed_off'],
      [{ callback: true }, 'handed_off'],
      [{ forwarded: true }, 'handed_off'],
      [{ answered_by: 'voicemail', voicemail: true, handled_by: null } as Partial<OutcomeFacts>, 'voicemail'],
      [{ direction: 'outbound', answered_by: 'machine' }, 'voicemail'],
      [{ answered_by: null }, 'missed'],
      [{ answered_by: 'voicemail' }, 'missed'],
      [{ direction: 'outbound', answered_by: null }, 'no_answer'],
      [{ answered_by: 'desk' }, 'answered'],
      [{}, 'answered'],
    ];
    for (const [facts, outcome] of cases) expect(callOutcome({ ...base, ...facts }), JSON.stringify(facts)).toBe(outcome);

    // From the store: a move after the call's floor, a hand-off before it is not the call's.
    const s = store();
    const before = openPatientConversation(s.db, { channel: 'voice', address: CALLER }, { kind: 'system' }).conversation;
    addEvent(s.db, before.id, 'handoff', { team: 'front_office', via: 'card:emergency' }, { kind: 'assistant' });
    const call = insertCall(s.db);
    addEvent(s.db, call.conversation, 'visit_booked', { appointment_id: 'appt_test_1', rescheduled: true, via: 'move_visit' }, { kind: 'assistant' });
    updateConversation(s.db, call.conversation, { identity: 'verified', patient_id: 'pat_test_1' }, { kind: 'assistant' });
    const ended = await finishCall(s.deps, call.id, { end_reason: 'completed', duration_s: 95 });
    expect(ended).toMatchObject({ outcome: 'rescheduled', end_reason: 'completed', patient_id: 'pat_test_1' });
    const row = s.db.prepare('SELECT facts, duration_s, handoff_via FROM calls WHERE id = ?').get(call.id) as { facts: string; duration_s: number; handoff_via: string | null };
    expect(JSON.parse(row.facts)).toEqual({ appointment_id: 'appt_test_1', rescheduled: true, callback_id: null, identity: 'verified', forwarded: false });
    expect(row).toMatchObject({ duration_s: 95, handoff_via: null });
    // Verification lasted the call.
    expect(getConversation(s.db, call.conversation)).toMatchObject({ identity: 'unverified' });
    expect(listEvents(s.db, call.conversation).filter((e) => e.type === 'call_ended').map((e) => e.detail)).toEqual([{ call_id: call.id, outcome: 'rescheduled' }]);
  });

  it('a missed inbound call is handed off to the front office; an answered one is not', async () => {
    const s = store();
    const missed = insertCall(s.db, { answered_by: null, handled_by: null });
    expect(await finishCall(s.deps, missed.id, { end_reason: 'completed', duration_s: 0 })).toMatchObject({ outcome: 'missed' });
    expect(listEvents(s.db, missed.conversation).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([{ team: 'front_office', via: 'missed_call' }]);
    const answered = insertCall(s.db, { answered_by: 'desk', handled_by: 'staff' });
    await finishCall(s.deps, answered.id, { end_reason: 'completed', duration_s: 30 });
    expect(listEvents(s.db, answered.conversation).filter((e) => e.type === 'handoff')).toHaveLength(1);
  });
});

describe('the end of a call', () => {
  it('an ended status and the sweep at once finish the call once', async () => {
    const s = store();
    // Live for over 30 minutes of practice time, so the sweep takes it too.
    const call = insertCall(s.db, { started_at: new Date(T0 - CALL_LOST_AFTER_MS - 60_000).toISOString() });
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = ['status', 'sweep'].map(
      (role) =>
        new Worker(new URL('./finish.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: s.tmp.file, clock: T0, callId: call.id, role, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ ended?: number[]; ran?: number; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { ended: number[]; ran: number });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);
    expect(results.map((r) => r.error ?? null)).toEqual([null, null]);
    expect(results.flatMap((r) => r.ended)).toEqual([call.id]);
    expect(results.reduce((n, r) => n + (r.ran ?? 0), 0)).toBe(1);
    expect(listEvents(s.db, call.conversation).filter((e) => e.type === 'call_ended')).toHaveLength(1);
    expect(s.db.prepare('SELECT state FROM calls WHERE id = ?').pluck().get(call.id)).toBe('ended');
  });

  it('end handlers run once, after the commit, and one failing does not stop the others', async () => {
    const s = store();
    const call = insertCall(s.db);
    const seen: string[] = [];
    const handlers: CallEndHandler[] = [
      { key: 'first', run: async (deps, c) => void seen.push(`first:${deps.db.prepare('SELECT state FROM calls WHERE id = ?').pluck().get(c.id)}`) },
      {
        key: 'broken',
        run: async () => {
          // The kind of message an error could carry: it must never reach a log.
          throw new Error('Wren Halloway asked about a crown');
        },
      },
      { key: 'last', run: async (_deps, c) => void seen.push(`last:${c.outcome}`) },
    ];
    expect(await finishCall(s.deps, call.id, { end_reason: 'completed', duration_s: 12 }, handlers)).not.toBeNull();
    expect(await finishCall(s.deps, call.id, { end_reason: 'completed', duration_s: 12 }, handlers)).toBeNull();
    expect(seen).toEqual(['first:ended', 'last:answered']);
    const failed = s.log.lines().filter((l) => l.msg === 'call end handler failed');
    expect(failed).toEqual([expect.objectContaining({ call_id: call.id, handler: 'broken', err_class: 'Error' })]);
    expect(s.log.text()).not.toContain('Wren');
  });

  it('a machine gets the voicemail line with no visit detail, then a hang-up', async () => {
    const r: CallRig = await callRig({ at: OPEN_AT });
    cleanups.push(() => r.close());
    const p = soloPatient(r.db);
    const visit = r.db.prepare("SELECT date FROM crm_appointments WHERE patient_id = ? ORDER BY date LIMIT 1").pluck().get(p.id) as string | undefined;
    setCallee(r.m.ctx, p.phone, 'machine');
    const conv = openPatientConversation(r.db, { channel: 'voice', address: p.phone, patient_id: p.id }, { kind: 'system' }).conversation;
    const dial = await sendThroughGate(r.deps, {
      conversationId: conv.id,
      content: { body: 'Hi, this is the practice calling about your recall visit.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
    });
    const id = dial.message?.provider_message_id as string;
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    await settle(r);
    const line = callLine('voicemail', 'en', { humanName: 'x', practiceName: 'Atlantic Dental', practicePhone: readablePhone('+16025550100'), firstName: p.first_name });
    // A machine never hears the dial's opening (only a person does): the voicemail line is the one turn.
    expect(mockCall(r, id).turns.map((t) => [t.speaker, t.text])).toEqual([['agent', line]]);
    if (visit) expect(line).not.toContain(visit.slice(5));
    expect(line).toContain(p.first_name);
    expect(mockCall(r, id)).toMatchObject({ state: 'ended', hung_up_by: 'practice' });
    expect(callRow(r.db, id)).toMatchObject({ direction: 'outbound', answered_by: 'machine', outcome: 'voicemail' });
    expect(r.db.prepare('SELECT delivery FROM conversation_messages WHERE id = ?').pluck().get(dial.message!.id)).toBe('delivered');
  });
});
