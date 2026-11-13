import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { PRACTICE_TIME_ZONE, type ConversationActor, type PracticeProfile } from '../contracts.js';
import { addDraft, addEvent, openOperationsItem, recordInbound, updateConversation } from '../conversations/core.js';
import { sweepPromises } from '../conversations/promises.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import type { Episode } from './episodes.js';
import { afterHoursShare, handledBy, liveTiles, peakOf, trafficByHour } from './live.js';

// The default profile: Mon–Fri 07:30–16:30, Phoenix. Tue is 2026-11-10. Staff and patients are invented.
const TUE = '2026-11-10';
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
function at(date: string, time: string): Date {
  const d = phx(date, time);
  setClockForTests(() => d.getTime());
  return d;
}
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const SYSTEM: ConversationActor = { kind: 'system' };

describe('liveTiles', () => {
  let tmp: TmpDb;
  let staffId: number;
  beforeEach(() => {
    tmp = tmpDb();
    staffId = seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Invented' }).id;
    createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  });
  afterEach(() => {
    setClockForTests(null);
    tmp.cleanup();
  });

  const say = (patient: number, time: string): number => {
    at(TUE, time);
    return recordInbound(tmp.db, { channel: 'sms', address: `+160255501${String(patient).padStart(2, '0')}`, body: 'hello' }).conversation.id;
  };
  const patch = (id: number, time: string, p: Parameters<typeof updateConversation>[2]): void => {
    at(TUE, time);
    updateConversation(tmp.db, id, p, { kind: 'staff', id: staffId });
  };
  const handoff = (id: number, time: string): void => {
    at(TUE, time);
    addEvent(tmp.db, id, 'handoff', { team: 'front_office', via: 'hours' }, ASSISTANT);
  };

  it('tiles count open, unattended, unassigned and pending approval; snoozed and operations items are left out', () => {
    say(1, '08:00'); // open, nothing owed
    const onTrack = say(2, '09:58'); // a hand-off 1 minute ago: due in 14 of its 15 minutes
    handoff(onTrack, '09:59');
    const atRisk = say(3, '09:49'); // due 10:05: 5 minutes left
    handoff(atRisk, '09:50');
    const late = say(4, '08:59'); // due 09:15, long past
    handoff(late, '09:00');
    // the assistant off, nobody assigned: waiting on a person, and unassigned
    patch(say(5, '09:55'), '09:55', { assistant: 'off' });
    // the assistant off but a person holds it: waiting on a person, not unassigned
    patch(say(6, '09:55'), '09:55', { assistant: 'off', assignee_id: staffId });
    // a pause that has run out is the assistant on again; one still running is not
    patch(say(7, '09:00'), '09:00', { assistant: 'paused', assistant_paused_until: phx(TUE, '09:30').toISOString() });
    patch(say(8, '09:58'), '09:58', { assistant: 'paused', assistant_paused_until: phx(TUE, '11:00').toISOString() });
    // a draft waiting for approval
    const draft = say(9, '09:58');
    at(TUE, '09:58');
    addDraft(tmp.db, draft, 'draft text', ASSISTANT);

    // left out: a snoozed thread that owes a reply, a resolved one, and an operations item the assistant is off on
    const snoozed = say(10, '09:00');
    handoff(snoozed, '09:01');
    patch(snoozed, '09:02', { status: 'snoozed', snoozed_until: phx('2026-11-11', '08:00').toISOString() });
    patch(say(11, '09:00'), '09:05', { status: 'resolved' });
    at(TUE, '09:00');
    const ops = openOperationsItem(tmp.db, { ops_type: 'exception', ops_ref: 'ref-1', title: 'Item', payload: {} }, SYSTEM).conversation.id;
    patch(ops, '09:01', { assistant: 'off' });

    const now = at(TUE, '10:00');
    sweepPromises(tmp.db, now); // the sweeper runs every minute: it re-derives the promise of a pause that has run out
    expect(liveTiles(tmp.db, now, DEFAULT_PRACTICE_PROFILE)).toEqual({
      open: 9,
      unattended: 6, // the three hand-offs, and the threads the assistant is off on or paused on (one held by a person, too)
      unattended_at_risk: 2, // atRisk and late
      unassigned: 2, // 5 and 8
      pending_approval: 1,
    });
  });
});

// A bare episode: only what each rule under test reads.
function episode(over: Partial<Episode> & { start: string }): Episode {
  return {
    conversation_id: 1,
    channel: 'sms',
    end: null,
    handled_by: 'assistant',
    handoff_at: null,
    handoff_via: null,
    first_assistant_reply_s: null,
    first_person_reply_min: null,
    promises: [],
    demo: false,
    ...over,
  };
}
const startAt = (date: string, time: string): string => phx(date, time).toISOString();

describe('trafficByHour', () => {
  it('traffic splits office and after hours by the profile, per practice hour', () => {
    const profile: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-11'] };
    const eps = [
      episode({ start: startAt(TUE, '07:29') }), // a minute before opening
      episode({ start: startAt(TUE, '07:30') }), // opening is inclusive
      episode({ start: startAt(TUE, '16:29') }),
      episode({ start: startAt(TUE, '16:30') }), // closing is exclusive
      episode({ start: startAt('2026-11-14', '10:00') }), // a Saturday: closed
      episode({ start: startAt('2026-11-11', '10:00') }), // the holiday
      episode({ start: startAt(TUE, '00:00') }),
      episode({ start: startAt(TUE, '23:59') }),
      // the hour is Phoenix's, not UTC's: 02:00Z is 19:00 the evening before
      episode({ start: '2026-11-10T02:00:00.000Z' }),
    ];
    const t = trafficByHour(eps, profile);
    expect(t.map((r) => r.hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    const row = (h: number) => [t[h]!.office, t[h]!.after_hours];
    expect(row(7)).toEqual([1, 1]);
    expect(row(16)).toEqual([1, 1]);
    expect(row(10)).toEqual([0, 2]);
    expect(row(0)).toEqual([0, 1]);
    expect(row(23)).toEqual([0, 1]);
    expect(row(19)).toEqual([0, 1]);
    expect(t.reduce((n, r) => n + r.office + r.after_hours, 0)).toBe(9);
    expect(row(12)).toEqual([0, 0]);
  });

  it('the busiest weekday and hour, and the after-hours share', () => {
    expect(peakOf([])).toBeNull();
    expect(afterHoursShare(trafficByHour([], DEFAULT_PRACTICE_PROFILE))).toBeNull();
    const eps = [
      episode({ start: startAt(TUE, '09:05') }),
      episode({ start: startAt(TUE, '09:40') }),
      episode({ start: startAt('2026-11-17', '09:10') }), // the next Tuesday, the same weekday and hour
      episode({ start: startAt('2026-11-11', '14:00') }),
      episode({ start: startAt('2026-11-11', '14:30') }),
      episode({ start: startAt('2026-11-11', '17:00') }), // after hours
    ];
    expect(peakOf(eps)).toEqual({ weekday: 'tue', hour: 9, count: 3 });
    // 1 of 6 is after hours
    expect(afterHoursShare(trafficByHour(eps, DEFAULT_PRACTICE_PROFILE))).toBeCloseTo(1 / 6, 10);
    // a tie goes to the earlier weekday, then the earlier hour
    expect(peakOf([episode({ start: startAt('2026-11-11', '08:00') }), episode({ start: startAt(TUE, '15:00') })])).toEqual({ weekday: 'tue', hour: 15, count: 1 });
    expect(peakOf([episode({ start: startAt(TUE, '15:00') }), episode({ start: startAt(TUE, '08:00') })])).toEqual({ weekday: 'tue', hour: 8, count: 1 });
  });
});

describe('handledBy', () => {
  const teams = [
    { key: 'front_office', name: 'Front office' },
    { key: 'billing', name: 'Billing' },
  ];
  const start = startAt(TUE, '09:00');
  const promise = (kept: boolean | null) => ({ kind: 'first_reply' as const, due_at: start, kept });

  it('rows: the assistant, each team, and unrouted only when present', () => {
    const eps = [
      episode({ start, handled_by: 'assistant', first_assistant_reply_s: 2, first_person_reply_min: 99 }),
      episode({ start, handled_by: 'assistant', first_assistant_reply_s: 4 }),
      episode({ start, handled_by: 'assistant', first_assistant_reply_s: null }),
      episode({ start, handled_by: 'billing', first_person_reply_min: 10, first_assistant_reply_s: 1, promises: [promise(true), promise(false), promise(null)] }),
      episode({ start, handled_by: 'billing', first_person_reply_min: 20, promises: [promise(true)] }),
    ];
    const rows = handledBy(eps, teams);
    expect(rows).toEqual([
      { key: 'assistant', label: 'Assistant', conversations: 3, first_reply: { median: 3, unit: 's' }, promises: { kept: 0, due: 0 }, satisfaction: null },
      { key: 'front_office', label: 'Front office', conversations: 0, first_reply: null, promises: { kept: 0, due: 0 }, satisfaction: null },
      // a pending promise (kept null) is not decided, so it is not counted as due
      { key: 'billing', label: 'Billing', conversations: 2, first_reply: { median: 15, unit: 'business_min' }, promises: { kept: 2, due: 3 }, satisfaction: null },
    ]);

    // unrouted shows once an episode is in it: the ones nobody was named for, and a key that is no team
    const withLost = handledBy([...eps, episode({ start, handled_by: 'unrouted', first_person_reply_min: 6 }), episode({ start, handled_by: 'dental', first_person_reply_min: 8 })], teams);
    expect(withLost.map((r) => r.key)).toEqual(['assistant', 'front_office', 'billing', 'unrouted']);
    expect(withLost[3]).toEqual({ key: 'unrouted', label: 'Unrouted', conversations: 2, first_reply: { median: 7, unit: 'business_min' }, promises: { kept: 0, due: 0 }, satisfaction: null });
  });

  it('satisfaction comes from the map it is given, by key, and is null for the rest', () => {
    const eps = [episode({ start, handled_by: 'billing' })];
    const rows = handledBy(eps, teams, new Map([['billing', { average: 4.5, answers: 2 }]]));
    expect(rows.map((r) => [r.key, r.satisfaction])).toEqual([
      ['assistant', null],
      ['front_office', null],
      ['billing', { average: 4.5, answers: 2 }],
    ]);
  });
});
