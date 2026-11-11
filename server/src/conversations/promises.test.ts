import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRACTICE_TIME_ZONE, type ConversationRow, type PracticeProfile } from '../contracts.js';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { now, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import {
  addDraft,
  addEvent,
  addNote,
  getConversation,
  listEvents,
  openOperationsItem,
  recordInbound,
  recordOutbound,
  setDelivery,
  settleDraft,
  updateConversation,
} from './core.js';
import {
  DEFAULT_PROMISE_TARGETS,
  derivePromise,
  getPromiseTargets,
  promiseState,
  recomputePromise,
  setExplicitPromise,
  setPromiseTargets,
  startPromiseSweeper,
  sweepPromises,
} from './promises.js';
import { createTeam } from './teams.js';
import type { Actor } from './types.js';

// A switch that makes core's calls to recomputePromise throw, to show that the write around the call rolls back.
const recompute = vi.hoisted(() => ({ failing: false }));
vi.mock('./promises.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./promises.js')>();
  return {
    ...real,
    recomputePromise: (...args: Parameters<typeof real.recomputePromise>) => {
      if (recompute.failing) throw new Error('recompute failed');
      return real.recomputePromise(...args);
    },
  };
});

// Mon–Fri 08:00–17:00, Sat 09:00–13:00, Sunday closed, Thursday 2026-11-26 a holiday.
const profile: PracticeProfile = {
  ...DEFAULT_PRACTICE_PROFILE,
  hours: {
    mon: { open: '08:00', close: '17:00' },
    tue: { open: '08:00', close: '17:00' },
    wed: { open: '08:00', close: '17:00' },
    thu: { open: '08:00', close: '17:00' },
    fri: { open: '08:00', close: '17:00' },
    sat: { open: '09:00', close: '13:00' },
    sun: null,
  },
  holidays: ['2026-11-26'],
};

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
  setDemoOffsetMs(0);
  vi.useRealTimers();
  recompute.failing = false;
});

/** Pins the practice clock to a wall time in Phoenix; call again to move it. */
function at(date: string, time: string): Date {
  const d = zonedInstant(date, time, PRACTICE_TIME_ZONE);
  setClockForTests(() => d.getTime());
  return d;
}
const iso = (date: string, time: string): string => zonedInstant(date, time, PRACTICE_TIME_ZONE).toISOString();

function fresh() {
  tmp = tmpDb();
  savePracticeProfile(tmp.db, profile);
  const staff = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Tester' });
  return { db: tmp.db, staff, STAFF: { kind: 'staff', id: staff.id } as const };
}

const SYSTEM: Actor = { kind: 'system' };
const ASSISTANT: Actor = { kind: 'assistant' };
const PHONE = '+16025550142';

/** A patient thread the assistant has handled until now: an inbound message, assistant on. */
function thread(db: TmpDb['db'], address = PHONE): ConversationRow {
  return recordInbound(db, { channel: 'sms', address, body: 'hello', provider_message_id: `p-${address}` }).conversation;
}

const promiseOf = (db: TmpDb['db'], id: number) => {
  const c = getConversation(db, id)!;
  return { kind: c.promise_kind, due: c.promise_due_at, breached: c.promise_breached_at };
};
const eventTypes = (db: TmpDb['db'], id: number) => listEvents(db, id).map((e) => e.type);
const staffReply = (db: TmpDb['db'], id: number, author: Actor) =>
  recordOutbound(db, id, { body: 'reply', author, delivery: 'sent' });
/**
 * A hand-off as HAND_OFF.run writes it (actions/builtin.ts), in its one transaction and its order: the team (and the
 * priority), the note, then the `handoff` event, by the assistant. The assistant is left as it is, as for the money card.
 */
function handOff(db: TmpDb['db'], id: number, teamId: number, team: string, priority?: 'urgent'): void {
  db.transaction(() => {
    updateConversation(db, id, { team_id: teamId, ...(priority ? { priority } : {}) }, ASSISTANT);
    addNote(db, id, 'A question for the team.', ASSISTANT);
    addEvent(db, id, 'handoff', { team, via: 'card:money' }, ASSISTANT);
  }).immediate();
}

describe('reply-time promises', () => {
  it('a handoff starts a 15-minute first-reply promise in business minutes', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null }); // the assistant is answering

    at('2026-11-10', '10:00'); // Tuesday
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-10', '10:15'), breached: null });
    const promiseEvents = listEvents(db, c.id).filter((e) => e.type === 'promise');
    expect(promiseEvents).toHaveLength(1);
    expect(promiseEvents[0]).toMatchObject({ actor_kind: 'system', detail: { kind: 'first_reply', due_at: iso('2026-11-10', '10:15') } });

    // Friday 16:50: ten minutes today, five on Saturday morning
    const late = thread(db, '+14805550143');
    at('2026-11-13', '16:50');
    updateConversation(db, late.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, late.id).due).toBe(iso('2026-11-14', '09:05'));

    // the handoff time is the clock of the promise: a later unrelated change does not move it
    at('2026-11-13', '16:55');
    updateConversation(db, late.id, { assignee_id: null }, SYSTEM);
    expect(promiseOf(db, late.id).due).toBe(iso('2026-11-14', '09:05'));
  });

  it('urgent and clinical handoffs use their own targets', () => {
    const { db } = fresh();
    const clinical = createTeam(db, { key: 'clinical', name: 'Clinical team' });
    const billing = createTeam(db, { key: 'billing', name: 'Billing team' });
    at('2026-11-10', '09:00');
    const urgent = thread(db);
    const clin = thread(db, '+14805550143');
    const plain = thread(db, '+16235550144');
    updateConversation(db, urgent.id, { priority: 'urgent' }, SYSTEM);
    updateConversation(db, clin.id, { team_id: clinical.id }, SYSTEM);
    updateConversation(db, plain.id, { team_id: billing.id }, SYSTEM);

    at('2026-11-10', '10:00');
    for (const c of [urgent, clin, plain]) updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, urgent.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:05') });
    expect(promiseOf(db, clin.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:30') });
    expect(promiseOf(db, plain.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });

    // a priority raised after the handoff counts from the handoff, not from the raise
    at('2026-11-10', '10:02');
    updateConversation(db, plain.id, { priority: 'urgent' }, SYSTEM);
    expect(promiseOf(db, plain.id).due).toBe(iso('2026-11-10', '10:05'));
    // moving a conversation to the clinical team changes the target the same way
    updateConversation(db, plain.id, { priority: 'normal', team_id: clinical.id }, SYSTEM);
    expect(promiseOf(db, plain.id).due).toBe(iso('2026-11-10', '10:30'));
    // urgent beats clinical
    updateConversation(db, clin.id, { priority: 'urgent' }, SYSTEM);
    expect(promiseOf(db, clin.id).due).toBe(iso('2026-11-10', '10:05'));
  });

  it('a staff reply turns it into resolution, and a new message from the patient into next reply', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, c.id).kind).toBe('first_reply');

    at('2026-11-10', '10:05');
    staffReply(db, c.id, STAFF);
    // one business day from the handoff: Wednesday 10:00
    expect(promiseOf(db, c.id)).toEqual({ kind: 'resolution', due: iso('2026-11-11', '10:00'), breached: null });

    at('2026-11-10', '10:20');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'one more thing', provider_message_id: 'p-2' });
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'next_reply', due: iso('2026-11-10', '10:50') });
    // a second message does not move the promise: it runs from the oldest unanswered one
    at('2026-11-10', '10:25');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'and this', provider_message_id: 'p-3' });
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'next_reply', due: iso('2026-11-10', '10:50') });

    at('2026-11-10', '10:30');
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'resolution', due: iso('2026-11-11', '10:00') });
  });

  it('a business-phone reply counts as a staff reply', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const phone = thread(db);
    const owner = thread(db, '+14805550143');
    const bot = thread(db, '+16235550144');
    at('2026-11-10', '10:00');
    for (const c of [phone, owner, bot]) updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);

    at('2026-11-10', '10:05');
    staffReply(db, phone.id, { kind: 'business_phone' });
    staffReply(db, owner.id, { kind: 'break_glass' });
    recordOutbound(db, bot.id, { body: 'auto', author: { kind: 'assistant' }, delivery: 'sent' });
    recordOutbound(db, bot.id, { body: 'auto', author: { kind: 'workflow', key: 'recall' }, delivery: 'sent' });

    expect(promiseOf(db, phone.id).kind).toBe('resolution');
    expect(promiseOf(db, owner.id).kind).toBe('resolution');
    // the assistant and workflows are not staff: the patient still waits for a person
    expect(promiseOf(db, bot.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });
  });

  it('a staff reply the gate blocked does not answer the patient', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '10:05');
    recordOutbound(db, c.id, { body: 'reply', author: STAFF, delivery: 'blocked' });
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-10', '10:15'), breached: null });
  });

  it('a staff reply that fails to send brings the promise back', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '10:05');
    const m = recordOutbound(db, c.id, { body: 'reply', author: STAFF, delivery: 'pending' });
    expect(promiseOf(db, c.id).kind).toBe('resolution'); // a reply on its way answers the patient
    at('2026-11-10', '10:06');
    expect(setDelivery(db, m.id, 'failed')).toBe(true);
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-10', '10:15'), breached: null });
    // the same transaction wrote the change: one promise event more for the move back
    expect(listEvents(db, c.id).filter((e) => e.type === 'promise').map((e) => e.detail.kind)).toEqual(['first_reply', 'resolution', 'first_reply']);
  });

  it('a pending draft adds an approval promise and the earlier due wins', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:00');
    const quiet = thread(db);
    const waiting = thread(db, '+14805550143');

    // assistant on: the draft alone makes the promise
    at('2026-11-10', '09:30');
    const first = addDraft(db, quiet.id, 'draft one', { kind: 'assistant' });
    expect(promiseOf(db, quiet.id)).toMatchObject({ kind: 'approval', due: iso('2026-11-10', '09:45') });
    // the oldest pending draft sets the time, a later one does not move it
    at('2026-11-10', '09:40');
    const second = addDraft(db, quiet.id, 'draft two', { kind: 'assistant' });
    expect(promiseOf(db, quiet.id).due).toBe(iso('2026-11-10', '09:45'));
    settleDraft(db, first.id, 'discarded', STAFF);
    expect(promiseOf(db, quiet.id).due).toBe(iso('2026-11-10', '09:55')); // now the second one's
    settleDraft(db, second.id, 'sent', STAFF);
    expect(promiseOf(db, quiet.id)).toEqual({ kind: null, due: null, breached: null });

    // handoff at 10:00 (first reply 10:15), draft at 10:05 (approval 10:20): the first reply is earlier
    at('2026-11-10', '10:00');
    updateConversation(db, waiting.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '10:05');
    const draft = addDraft(db, waiting.id, 'draft', { kind: 'assistant' });
    expect(promiseOf(db, waiting.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });
    // a staff reply moves the other promise to tomorrow, so the approval is now the earlier one
    at('2026-11-10', '10:06');
    staffReply(db, waiting.id, STAFF);
    expect(promiseOf(db, waiting.id)).toMatchObject({ kind: 'approval', due: iso('2026-11-10', '10:20') });
    settleDraft(db, draft.id, 'discarded', STAFF);
    expect(promiseOf(db, waiting.id)).toMatchObject({ kind: 'resolution', due: iso('2026-11-11', '10:00') });
  });

  it('resolving clears it and reopening starts again', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '10:05');
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id).kind).toBe('resolution');

    at('2026-11-10', '11:00');
    updateConversation(db, c.id, { status: 'resolved' }, STAFF);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });
    expect(listEvents(db, c.id).filter((e) => e.type === 'promise').pop()?.detail).toEqual({ kind: null });

    // the patient writes again two days later; the assistant is still off, so a person must answer
    at('2026-11-12', '09:00');
    const again = recordInbound(db, { channel: 'sms', address: PHONE, body: 'hi again', provider_message_id: 'p-2' });
    expect(again.reopened).toBe(true);
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-12', '09:15'), breached: null });

    // a person reopening it starts it again too
    at('2026-11-12', '09:10');
    staffReply(db, c.id, STAFF);
    updateConversation(db, c.id, { status: 'resolved' }, STAFF);
    at('2026-11-12', '12:00');
    updateConversation(db, c.id, { status: 'open' }, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-12', '12:15') });

    // a snoozed conversation keeps its promise, and an inbound that wakes it does not restart the clock
    at('2026-11-12', '12:05');
    updateConversation(db, c.id, { status: 'snoozed', snoozed_until: iso('2026-11-13', '09:00') }, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-12', '12:15') });
    at('2026-11-12', '12:10');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'hello?', provider_message_id: 'p-3' });
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-12', '12:15') });
  });

  it('an explicit callback promise applies until cleared', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply' });

    // it replaces the derived promise, even a later one
    setExplicitPromise(db, c.id, { kind: 'callback', due_at: iso('2026-11-10', '14:00') }, STAFF);
    expect(promiseOf(db, c.id)).toEqual({ kind: 'callback', due: iso('2026-11-10', '14:00'), breached: null });
    at('2026-11-10', '10:10');
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'callback', due: iso('2026-11-10', '14:00') });
    expect(listEvents(db, c.id).find((e) => e.type === 'promise_set')).toMatchObject({
      actor_kind: 'staff',
      actor_id: STAFF.id,
      detail: { kind: 'callback', due_at: iso('2026-11-10', '14:00') },
    });

    // replaced by a later one
    setExplicitPromise(db, c.id, { kind: 'callback', due_at: iso('2026-11-10', '15:30') }, STAFF);
    expect(promiseOf(db, c.id).due).toBe(iso('2026-11-10', '15:30'));
    // cleared: the derived promise is back (a staff reply was sent, so resolution)
    setExplicitPromise(db, c.id, null, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'resolution', due: iso('2026-11-11', '10:00') });
    expect(listEvents(db, c.id).filter((e) => e.type === 'promise_set').pop()?.detail).toEqual({ kind: null });

    // set again, then resolved: it ends with the conversation and does not come back when it is reopened
    setExplicitPromise(db, c.id, { kind: 'due', due_at: iso('2026-11-10', '16:00') }, STAFF);
    expect(promiseOf(db, c.id).kind).toBe('due');
    updateConversation(db, c.id, { status: 'resolved' }, STAFF);
    expect(promiseOf(db, c.id).kind).toBeNull();
    at('2026-11-10', '11:00');
    updateConversation(db, c.id, { status: 'open' }, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '11:15') });

    // an explicit time needs to be a time
    expect(() => setExplicitPromise(db, c.id, { kind: 'callback', due_at: 'tomorrow' }, STAFF)).toThrow();
    // an operations item's own due replaces its default one
    const item = openOperationsItem(db, { ops_type: 'exception', title: 'Item', payload: {} }, SYSTEM).conversation;
    expect(promiseOf(db, item.id)).toMatchObject({ kind: 'due', due: iso('2026-11-11', '11:00') }); // exception target: one business day
    setExplicitPromise(db, item.id, { kind: 'due', due_at: iso('2026-11-10', '13:00') }, STAFF);
    expect(promiseOf(db, item.id)).toMatchObject({ kind: 'due', due: iso('2026-11-10', '13:00') });
  });

  it('the sweeper marks a breach once, and a new promise clears it', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    const other = thread(db, '+14805550143');
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    updateConversation(db, other.id, { assistant: 'off' }, SYSTEM);

    at('2026-11-10', '10:15'); // exactly due: not yet breached
    expect(sweepPromises(db, now())).toBe(0);
    expect(promiseOf(db, c.id).breached).toBeNull();

    at('2026-11-10', '10:16');
    expect(sweepPromises(db, now())).toBe(2);
    expect(promiseOf(db, c.id).breached).toBe(iso('2026-11-10', '10:16'));
    const breaches = () => listEvents(db, c.id).filter((e) => e.type === 'promise_breached');
    expect(breaches()).toHaveLength(1);
    expect(breaches()[0]).toMatchObject({ actor_kind: 'system', detail: { kind: 'first_reply' } });

    // a second sweep finds nothing new and leaves the first stamp alone
    at('2026-11-10', '10:30');
    expect(sweepPromises(db, now())).toBe(0);
    expect(promiseOf(db, c.id).breached).toBe(iso('2026-11-10', '10:16'));
    expect(breaches()).toHaveLength(1);

    // a reply makes a new promise, which starts without a breach
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'resolution', breached: null });
    // a resolved conversation is never marked
    updateConversation(db, other.id, { status: 'resolved' }, STAFF);
    // a snoozed one keeps its promise and is marked
    const snoozed = thread(db, '+16235550144');
    at('2026-11-10', '11:00');
    updateConversation(db, snoozed.id, { assistant: 'off' }, SYSTEM);
    updateConversation(db, snoozed.id, { status: 'snoozed', snoozed_until: iso('2026-11-11', '09:00') }, STAFF);
    at('2026-11-10', '11:20');
    expect(sweepPromises(db, now())).toBe(1);
    expect(promiseOf(db, snoozed.id).breached).toBe(iso('2026-11-10', '11:20'));
    expect(promiseOf(db, other.id).breached).toBeNull();

    // the same kind with a new due also clears the stamp: raising the priority pulls the due in, and the next sweep marks it afresh
    updateConversation(db, snoozed.id, { priority: 'urgent' }, STAFF);
    expect(promiseOf(db, snoozed.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-10', '11:05'), breached: null });
    at('2026-11-10', '11:21');
    expect(sweepPromises(db, now())).toBe(1);
    expect(promiseOf(db, snoozed.id).breached).toBe(iso('2026-11-10', '11:21'));
    expect(listEvents(db, snoozed.id).filter((e) => e.type === 'promise_breached')).toHaveLength(2);
  });

  it('the sweeper runs on its own timer and stops', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);

    vi.useFakeTimers();
    const sweeper = startPromiseSweeper({ db } as Parameters<typeof startPromiseSweeper>[0], 1000);
    vi.advanceTimersByTime(1000);
    expect(promiseOf(db, c.id).breached).toBeNull(); // 10:00, not due yet
    at('2026-11-10', '10:30');
    vi.advanceTimersByTime(1000);
    expect(promiseOf(db, c.id).breached).toBe(iso('2026-11-10', '10:30'));

    sweeper.stop();
    const d = thread(db, '+14805550143');
    at('2026-11-10', '10:40');
    updateConversation(db, d.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '11:00');
    vi.advanceTimersByTime(5000);
    expect(promiseOf(db, d.id).breached).toBeNull();
  });

  it('the sweeper follows demo time', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    at('2026-11-10', '10:05'); // the real clock stays here; only demo time moves

    vi.useFakeTimers();
    const sweeper = startPromiseSweeper({ db } as Parameters<typeof startPromiseSweeper>[0], 1000);
    vi.advanceTimersByTime(1000);
    expect(promiseOf(db, c.id).breached).toBeNull(); // due 10:15, now 10:05
    setDemoOffsetMs(30 * 60_000); // demo time 10:35
    vi.advanceTimersByTime(1000);
    sweeper.stop();
    expect(promiseOf(db, c.id).breached).toBe(now().toISOString());
    expect(promiseOf(db, c.id).breached).toBe(iso('2026-11-10', '10:35'));
  });

  it('a paused assistant keeps the first-reply promise until its pause ends', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'paused', assistant_paused_until: iso('2026-11-10', '10:30') }, SYSTEM);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });

    // the pause ran out: the assistant is active again, the sweeper drops the promise and nothing is marked
    at('2026-11-10', '10:31');
    expect(sweepPromises(db, now())).toBe(0);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });

    // a pause whose end is already past never starts a promise
    const d = thread(db, '+14805550143');
    updateConversation(db, d.id, { assistant: 'paused', assistant_paused_until: iso('2026-11-10', '10:00') }, SYSTEM);
    expect(promiseOf(db, d.id).kind).toBeNull();
    // paused again later: a new handoff, counted from the new pause
    at('2026-11-10', '11:00');
    updateConversation(db, c.id, { assistant: 'paused', assistant_paused_until: iso('2026-11-10', '12:00') }, SYSTEM);
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '11:15') });
  });
  // ── a hand-off that leaves the assistant on (PM consult 16; spec §11.1 "the holding message and the 15-minute promise")

  it('a hand-off that leaves the assistant on starts a first-reply promise in business minutes, until a staff reply answers it', () => {
    const { db, STAFF } = fresh();
    const billing = createTeam(db, { key: 'billing', name: 'Billing team' });
    // Tuesday 16:50, ten minutes before closing: five minutes today, ten on Wednesday morning
    at('2026-11-10', '16:50');
    const c = thread(db);
    at('2026-11-10', '16:55');
    handOff(db, c.id, billing.id, 'billing');
    expect(getConversation(db, c.id)?.assistant).toBe('on');
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-11', '08:10'), breached: null });
    expect(listEvents(db, c.id).filter((e) => e.type === 'promise').map((e) => e.detail)).toEqual([{ kind: 'first_reply', due_at: iso('2026-11-11', '08:10') }]);

    // the assistant's own reply answers nothing, and neither does a staff reply the gate blocked
    at('2026-11-11', '08:01');
    recordOutbound(db, c.id, { body: 'reply', author: { kind: 'assistant' }, delivery: 'sent' });
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-11', '08:10') });
    at('2026-11-11', '08:02');
    recordOutbound(db, c.id, { body: 'reply', author: STAFF, delivery: 'blocked' });
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-11', '08:10') });

    // a staff reply does, and nothing is owed after it while the assistant is on
    at('2026-11-11', '08:03');
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });
    at('2026-11-11', '08:04');
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'thanks', provider_message_id: 'p-again' });
    expect(promiseOf(db, c.id).kind).toBeNull();
  });

  it('a second hand-off before any staff reply keeps the first one\'s clock; one after a staff reply starts a new one', () => {
    const { db, STAFF } = fresh();
    const billing = createTeam(db, { key: 'billing', name: 'Billing team' });
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    handOff(db, c.id, billing.id, 'billing');
    at('2026-11-10', '10:05');
    handOff(db, c.id, billing.id, 'billing');
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });
    expect(eventTypes(db, c.id).filter((t) => t === 'promise')).toHaveLength(1);

    at('2026-11-10', '10:06');
    staffReply(db, c.id, STAFF);
    expect(promiseOf(db, c.id).kind).toBeNull();
    at('2026-11-10', '10:20');
    handOff(db, c.id, billing.id, 'billing');
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:35') });

    // a staff reply at the hand-off's own instant answers it
    const d = thread(db, '+14805550143');
    at('2026-11-10', '11:00');
    staffReply(db, d.id, STAFF);
    handOff(db, d.id, billing.id, 'billing');
    expect(promiseOf(db, d.id).kind).toBeNull();
  });

  it('an urgent hand-off that leaves the assistant on uses the urgent target', () => {
    const { db } = fresh();
    const front = createTeam(db, { key: 'front_office', name: 'Front office' });
    const clinical = createTeam(db, { key: 'clinical', name: 'Clinical team' });
    at('2026-11-10', '09:50');
    const urgent = thread(db);
    const clin = thread(db, '+14805550143');
    at('2026-11-10', '10:00');
    handOff(db, urgent.id, front.id, 'front_office', 'urgent');
    handOff(db, clin.id, clinical.id, 'clinical');
    expect(getConversation(db, urgent.id)?.assistant).toBe('on');
    expect(promiseOf(db, urgent.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:05') });
    expect(promiseOf(db, clin.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:30') });
  });

  it('a callback promise replaces it, and clearing the callback does not bring it back', () => {
    const { db, STAFF } = fresh();
    const billing = createTeam(db, { key: 'billing', name: 'Billing team' });
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    handOff(db, c.id, billing.id, 'billing');
    expect(promiseOf(db, c.id)).toMatchObject({ kind: 'first_reply', due: iso('2026-11-10', '10:15') });

    at('2026-11-10', '10:02');
    setExplicitPromise(db, c.id, { kind: 'callback', due_at: iso('2026-11-10', '13:00') }, SYSTEM);
    expect(promiseOf(db, c.id)).toEqual({ kind: 'callback', due: iso('2026-11-10', '13:00'), breached: null });
    // the callback's outcome clears it: no reply promise comes back
    at('2026-11-10', '13:05');
    setExplicitPromise(db, c.id, null, STAFF);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });
  });

  it('resolving ends it, and a reopen with the assistant on does not bring it back', () => {
    const { db, STAFF } = fresh();
    const billing = createTeam(db, { key: 'billing', name: 'Billing team' });
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    handOff(db, c.id, billing.id, 'billing');
    expect(promiseOf(db, c.id).kind).toBe('first_reply');
    at('2026-11-10', '10:05');
    updateConversation(db, c.id, { status: 'resolved' }, STAFF);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });

    at('2026-11-10', '11:00');
    const again = recordInbound(db, { channel: 'sms', address: PHONE, body: 'hi again', provider_message_id: 'p-2' });
    expect(again.reopened).toBe(true);
    expect(getConversation(db, c.id)).toMatchObject({ status: 'open', assistant: 'on' });
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });
    // a person reopening it does not bring it back either
    updateConversation(db, c.id, { status: 'resolved' }, STAFF);
    at('2026-11-10', '11:10');
    updateConversation(db, c.id, { status: 'open' }, STAFF);
    expect(promiseOf(db, c.id).kind).toBeNull();
  });

  it('a hand-off that pauses the assistant keeps one clock from the hand-off and writes one promise event, and has none once the pause has run out', () => {
    const { db } = fresh();
    const clinical = createTeam(db, { key: 'clinical', name: 'Clinical team' });
    at('2026-11-10', '09:50');
    const c = thread(db);
    const handedAt = at('2026-11-10', '10:00');
    handOff(db, c.id, clinical.id, 'clinical');
    // the engine pauses a moment after the hand-off, for AI_PAUSE_HOURS (12)
    setClockForTests(() => handedAt.getTime() + 1);
    const until = new Date(handedAt.getTime() + 1 + 12 * 3_600_000).toISOString();
    updateConversation(db, c.id, { assistant: 'paused', assistant_paused_until: until }, { kind: 'assistant' });
    expect(promiseOf(db, c.id)).toEqual({ kind: 'first_reply', due: iso('2026-11-10', '10:30'), breached: null });
    expect(listEvents(db, c.id).filter((e) => e.type === 'promise').map((e) => e.detail)).toEqual([{ kind: 'first_reply', due_at: iso('2026-11-10', '10:30') }]);

    // the pause runs out: the assistant answers again, the sweeper drops the promise and marks nothing
    at('2026-11-10', '22:01');
    expect(sweepPromises(db, now())).toBe(0);
    expect(promiseOf(db, c.id)).toEqual({ kind: null, due: null, breached: null });
    expect(eventTypes(db, c.id)).not.toContain('promise_breached');
  });

  it('promise state turns at risk near the due', () => {
    const base = { promise_kind: 'first_reply' as const, promise_due_at: iso('2026-11-10', '10:15'), promise_breached_at: null, priority: 'normal' as const, team_key: null };
    const state = (time: string, row: Parameters<typeof promiseState>[0] = base) => promiseState(row, at('2026-11-10', time), profile);
    expect(state('09:00')).toEqual({ state: 'on_track', business_minutes_left: 75 });
    expect(state('10:09')).toEqual({ state: 'on_track', business_minutes_left: 6 });
    expect(state('10:10')).toEqual({ state: 'at_risk', business_minutes_left: 5 });
    expect(state('10:15')).toEqual({ state: 'at_risk', business_minutes_left: 0 });
    expect(state('10:16')).toEqual({ state: 'breached', business_minutes_left: 0 });
    expect(promiseState({ promise_kind: null, promise_due_at: null, promise_breached_at: null, priority: 'normal', team_key: null }, at('2026-11-10', '10:00'), profile)).toEqual({
      state: 'none',
      business_minutes_left: null,
    });
    // a stamp from the sweeper means breached whatever the clock says
    expect(state('10:00', { ...base, promise_breached_at: iso('2026-11-10', '09:59') }).state).toBe('breached');

    // a one-day promise is at risk in its last 25 percent (135 of 540 open minutes), counted in open minutes
    const day = { promise_kind: 'resolution' as const, promise_due_at: iso('2026-11-11', '10:00'), promise_breached_at: null, priority: 'normal' as const, team_key: null };
    expect(promiseState(day, at('2026-11-10', '16:00'), profile)).toEqual({ state: 'on_track', business_minutes_left: 180 });
    expect(promiseState(day, at('2026-11-10', '16:45'), profile)).toEqual({ state: 'at_risk', business_minutes_left: 135 });
    expect(promiseState(day, at('2026-11-10', '19:00'), profile)).toEqual({ state: 'at_risk', business_minutes_left: 120 }); // the night does not count

    // a callback has no target, only the five-minute rule
    const callback = { promise_kind: 'callback' as const, promise_due_at: iso('2026-11-10', '14:00'), promise_breached_at: null, priority: 'normal' as const, team_key: null };
    expect(promiseState(callback, at('2026-11-10', '09:00'), profile).state).toBe('on_track');
    expect(promiseState(callback, at('2026-11-10', '13:56'), profile).state).toBe('at_risk');
  });

  // FD-23 review m1: the 25% rule is judged against the target the promise was made under.
  it('the at-risk rule uses the clinical and urgent first-reply targets', () => {
    const due = { promise_kind: 'first_reply' as const, promise_due_at: iso('2026-11-10', '10:30'), promise_breached_at: null };
    const state = (time: string, over: { priority: 'normal' | 'urgent'; team_key: string | null }) =>
      promiseState({ ...due, ...over }, at('2026-11-10', time), profile, DEFAULT_PROMISE_TARGETS);
    // clinical: 30 minutes, so the last 7.5 are at risk: 7 minutes left is at risk, 8 is not
    expect(state('10:23', { priority: 'normal', team_key: 'clinical' })).toEqual({ state: 'at_risk', business_minutes_left: 7 });
    expect(state('10:22', { priority: 'normal', team_key: 'clinical' }).state).toBe('on_track');
    // the same due under the plain 15-minute target: 7 left is neither within 25% of 15 nor within five minutes
    expect(state('10:23', { priority: 'normal', team_key: null }).state).toBe('on_track');
    // urgent has its own target: with 40 minutes, 9 left is within the last 10
    const urgent = { ...due, promise_due_at: iso('2026-11-10', '10:40'), priority: 'urgent' as const, team_key: null };
    const targets = { ...DEFAULT_PROMISE_TARGETS, urgent_first_reply: { minutes: 40 } };
    expect(promiseState(urgent, at('2026-11-10', '10:31'), profile, targets)).toEqual({ state: 'at_risk', business_minutes_left: 9 });
    expect(promiseState(urgent, at('2026-11-10', '10:29'), profile, targets).state).toBe('on_track');
  });

  it('a one-day promise is as long as the open minutes back from its due', () => {
    // Due Saturday 11:00: a one-day promise from Friday 11:00 is 360 + 120 = 480 open minutes, a quarter is 120.
    const sat = { promise_kind: 'resolution' as const, promise_due_at: iso('2026-11-14', '11:00'), promise_breached_at: null, priority: 'normal' as const, team_key: null };
    expect(promiseState(sat, at('2026-11-14', '09:30'), profile, DEFAULT_PROMISE_TARGETS)).toEqual({ state: 'at_risk', business_minutes_left: 90 });
    expect(promiseState(sat, at('2026-11-13', '16:00'), profile, DEFAULT_PROMISE_TARGETS)).toEqual({ state: 'on_track', business_minutes_left: 180 });
    // a due that is not on a short day keeps its ordinary length: Wednesday 10:00 from Tuesday 10:00 is 540 open minutes
    const wed = { ...sat, promise_due_at: iso('2026-11-11', '10:00') };
    expect(promiseState(wed, at('2026-11-10', '16:45'), profile, DEFAULT_PROMISE_TARGETS).state).toBe('at_risk');
    expect(promiseState(wed, at('2026-11-10', '16:00'), profile, DEFAULT_PROMISE_TARGETS).state).toBe('on_track');
  });

  it('a recompute that changes nothing writes no event', () => {
    const { db, STAFF } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    // plain traffic with the assistant on writes no promise event at all
    staffReply(db, c.id, STAFF);
    recordInbound(db, { channel: 'sms', address: PHONE, body: 'thanks', provider_message_id: 'p-2' });
    expect(eventTypes(db, c.id)).toEqual(['created']);

    at('2026-11-10', '10:00');
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    const before = listEvents(db, c.id).length;
    const row = getConversation(db, c.id)!;
    for (let i = 0; i < 3; i += 1) expect(recomputePromise(db, c.id, at('2026-11-10', `10:0${i + 1}`))).toEqual(row);
    expect(listEvents(db, c.id)).toHaveLength(before);
    expect(eventTypes(db, c.id).filter((t) => t === 'promise')).toHaveLength(1);
    // setting the same state again is not a change either
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(listEvents(db, c.id)).toHaveLength(before);
  });
});

describe('derivePromise', () => {
  const row = (over: Partial<ConversationRow> = {}): ConversationRow => ({
    id: 1,
    kind: 'patient',
    channel: 'sms',
    address: PHONE,
    patient_id: null,
    identity: 'unknown',
    ops_type: null,
    ops_ref: null,
    title: null,
    payload: {},
    status: 'open',
    snoozed_until: null,
    priority: 'normal',
    team_id: null,
    assignee_id: null,
    assistant: 'off',
    assistant_paused_until: null,
    promise_kind: null,
    promise_due_at: null,
    promise_breached_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    last_activity_at: iso('2026-11-10', '09:00'),
    created_at: iso('2026-11-10', '09:00'),
    updated_at: iso('2026-11-10', '09:00'),
    ...over,
  });
  const facts = {
    handed_off_at: iso('2026-11-10', '10:00'),
    last_staff_reply_at: null,
    oldest_unanswered_inbound_at: null,
    oldest_pending_draft_at: null,
    team_key: null,
    explicit: null,
    open_handoff_at: null,
  };

  it('is pure: the same inputs give the same promise, and a resolved conversation has none', () => {
    const now = at('2026-11-10', '10:01');
    expect(derivePromise(row(), facts, DEFAULT_PROMISE_TARGETS, profile, now)).toEqual({ kind: 'first_reply', due_at: iso('2026-11-10', '10:15') });
    expect(derivePromise(row({ status: 'resolved' }), facts, DEFAULT_PROMISE_TARGETS, profile, now)).toBeNull();
    expect(derivePromise(row({ assistant: 'on' }), facts, DEFAULT_PROMISE_TARGETS, profile, now)).toBeNull();
    // with the assistant on, an unanswered hand-off owes a first reply from its own time
    expect(derivePromise(row({ assistant: 'on' }), { ...facts, open_handoff_at: iso('2026-11-10', '10:00') }, DEFAULT_PROMISE_TARGETS, profile, now)).toEqual({
      kind: 'first_reply',
      due_at: iso('2026-11-10', '10:15'),
    });
    // a pause that has not ended is not active; one that has, is
    const paused = row({ assistant: 'paused', assistant_paused_until: iso('2026-11-10', '10:30') });
    expect(derivePromise(paused, facts, DEFAULT_PROMISE_TARGETS, profile, now)?.kind).toBe('first_reply');
    expect(derivePromise(paused, facts, DEFAULT_PROMISE_TARGETS, profile, at('2026-11-10', '10:30'))).toBeNull();
    // targets come from the settings, in minutes or business days
    const custom = { ...DEFAULT_PROMISE_TARGETS, first_reply: { business_days: 2 } };
    expect(derivePromise(row(), facts, custom, profile, now)?.due_at).toBe(iso('2026-11-12', '10:00'));
  });

  it('an operations item with an explicit due ignores its default', () => {
    const now = at('2026-11-10', '10:01');
    const ops = row({ kind: 'operations', channel: null, address: null, ops_type: 'exception', assistant: 'on' });
    expect(derivePromise(ops, { ...facts, handed_off_at: null }, DEFAULT_PROMISE_TARGETS, profile, now)).toEqual({
      kind: 'due',
      due_at: iso('2026-11-11', '09:00'),
    });
    const explicit = { kind: 'callback' as const, due_at: iso('2026-11-10', '12:00') };
    expect(derivePromise(ops, { ...facts, explicit }, DEFAULT_PROMISE_TARGETS, profile, now)).toEqual({ kind: 'callback', due_at: explicit.due_at });
  });
});

describe('promise targets', () => {
  it('are stored in settings, default when absent or damaged', () => {
    const { db } = fresh();
    expect(getPromiseTargets(db)).toEqual(DEFAULT_PROMISE_TARGETS);
    expect(DEFAULT_PROMISE_TARGETS).toEqual({
      first_reply: { minutes: 15 },
      urgent_first_reply: { minutes: 5 },
      clinical_first_reply: { minutes: 30 },
      next_reply: { minutes: 30 },
      resolution: { business_days: 1 },
      approval: { minutes: 15 },
      exception: { business_days: 1 },
    });
    const custom = { ...DEFAULT_PROMISE_TARGETS, first_reply: { minutes: 20 }, resolution: { business_days: 3 } };
    setPromiseTargets(db, custom);
    expect(getPromiseTargets(db)).toEqual(custom);
    expect(() => setPromiseTargets(db, { ...custom, first_reply: { minutes: 0 } })).toThrow();
    expect(getPromiseTargets(db)).toEqual(custom);
    db.prepare("UPDATE settings SET value = '{\"first_reply\":{\"minutes\":-4},\"approval\":{\"minutes\":9}}' WHERE key = 'promise_targets'").run();
    expect(getPromiseTargets(db)).toEqual({ ...DEFAULT_PROMISE_TARGETS, approval: { minutes: 9 } });
    db.prepare("UPDATE settings SET value = 'not json' WHERE key = 'promise_targets'").run();
    expect(getPromiseTargets(db)).toEqual(DEFAULT_PROMISE_TARGETS);
  });

  it('a change applies to the next recompute', () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const c = thread(db);
    at('2026-11-10', '10:00');
    setPromiseTargets(db, { ...DEFAULT_PROMISE_TARGETS, first_reply: { minutes: 20 } });
    updateConversation(db, c.id, { assistant: 'off' }, SYSTEM);
    expect(promiseOf(db, c.id).due).toBe(iso('2026-11-10', '10:20'));
  });
});

// ───────────── two connections at once ─────────────

interface Outcome {
  swept: number;
  errors: string[];
}

/** Starts the workers, waits until each holds its own connection, then opens the gate for all of them at once. */
async function raceWorkers(file: string, jobs: Record<string, unknown>[]): Promise<Outcome[]> {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = jobs.map((job) => new Worker(new URL('./promises.race.worker.mjs', import.meta.url), { workerData: { file, start: gate.buffer, ...job } }));
  const outcomes = workers.map(
    (w) =>
      new Promise<Outcome>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve(m as Outcome);
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  return Promise.all(outcomes);
}

describe('a sweep and a write at once', () => {
  it('two sweeps mark every breach exactly once', async () => {
    const { db } = fresh();
    at('2026-11-10', '09:50');
    const ids: number[] = [];
    for (let i = 0; i < 25; i += 1) ids.push(thread(db, `+160255501${String(10 + i)}`).id);
    at('2026-11-10', '10:00');
    for (const id of ids) updateConversation(db, id, { assistant: 'off' }, SYSTEM);

    const later = zonedInstant('2026-11-10', '10:30', PRACTICE_TIME_ZONE).getTime();
    const outcomes = await raceWorkers(tmp!.file, [
      { mode: 'sweep', rounds: 5, clockMs: later },
      { mode: 'sweep', rounds: 5, clockMs: later },
    ]);
    expect(outcomes.flatMap((o) => o.errors)).toEqual([]);
    expect(outcomes[0]!.swept + outcomes[1]!.swept).toBe(ids.length);
    const events = db.prepare("SELECT conversation_id, COUNT(*) AS n FROM conversation_events WHERE type = 'promise_breached' GROUP BY conversation_id").all() as { n: number }[];
    expect(events).toHaveLength(ids.length);
    expect(events.every((e) => e.n === 1)).toBe(true);
  });

  it('a staff reply during a sweep never leaves a breach on the new promise', async () => {
    const { db, staff } = fresh();
    at('2026-11-10', '09:50');
    const ids: number[] = [];
    for (let i = 0; i < 40; i += 1) ids.push(thread(db, `+148055501${String(10 + i)}`).id);
    at('2026-11-10', '10:00');
    for (const id of ids) updateConversation(db, id, { assistant: 'off' }, SYSTEM);

    // at 10:30 the first-reply promises are due; each reply makes a resolution promise due tomorrow
    const later = zonedInstant('2026-11-10', '10:30', PRACTICE_TIME_ZONE).getTime();
    const outcomes = await raceWorkers(tmp!.file, [
      { mode: 'sweep', rounds: 40, clockMs: later },
      { mode: 'reply', ids, staffId: staff.id, clockMs: later },
    ]);
    expect(outcomes.flatMap((o) => o.errors)).toEqual([]);
    for (const id of ids) {
      const c = getConversation(db, id)!;
      expect(c.promise_kind, `conversation ${id}`).toBe('resolution');
      expect(c.promise_breached_at, `conversation ${id}`).toBeNull();
      // whenever a breach was recorded before the reply, the reply's promise event follows it
      const types = eventTypes(db, id).filter((t) => t === 'promise' || t === 'promise_breached');
      expect(types.filter((t) => t === 'promise_breached').length).toBeLessThanOrEqual(1);
      expect(types.at(-1)).toBe('promise');
    }
  });
});

describe('a recompute that fails', () => {
  it('rolls back the message, the conversation and the item that called it', () => {
    const { db } = fresh();
    const counts = () => ({
      conversations: db.prepare('SELECT COUNT(*) FROM conversations').pluck().get(),
      messages: db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get(),
      events: db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get(),
    });
    const empty = { conversations: 0, messages: 0, events: 0 };
    recompute.failing = true;

    expect(() => recordInbound(db, { channel: 'sms', address: PHONE, body: 'hello', provider_message_id: 'p-1' })).toThrow('recompute failed');
    expect(counts()).toEqual(empty);

    // an existing conversation, made while recomputing worked
    recompute.failing = false;
    const c = recordInbound(db, { channel: 'sms', address: PHONE, body: 'hello', provider_message_id: 'p-2' }).conversation;
    const before = counts();
    recompute.failing = true;
    expect(() => recordOutbound(db, c.id, { body: 'reply', author: SYSTEM, delivery: 'sent' })).toThrow('recompute failed');
    expect(counts()).toEqual(before);

    expect(() => openOperationsItem(db, { ops_type: 'exception', title: 'Item', payload: {} }, SYSTEM)).toThrow('recompute failed');
    expect(counts()).toEqual(before);
  });
});
