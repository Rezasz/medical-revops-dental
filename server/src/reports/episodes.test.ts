import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationActor } from '../contracts.js';
import { addEvent, openOperationsItem, recordInbound, recordOutbound, updateConversation } from '../conversations/core.js';
import { sweepPromises } from '../conversations/promises.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { episodeEnding, episodesBetween, ReportsError, type Episode } from './episodes.js';

// The default profile: Mon–Fri 07:30–16:30, Phoenix. Tue is 2026-11-10. Staff and patients are invented.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
/** Pins the practice clock to a Phoenix wall time; call again to move it. */
function at(date: string, time: string): Date {
  // HH:MM, or HH:MM:SS for the replies that come seconds after a message
  const ms = phx(date, time.slice(0, 5)).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0);
  setClockForTests(() => ms);
  return new Date(ms);
}
const MON = '2026-11-09';
const TUE = '2026-11-10';
const WED = '2026-11-11';
const THU = '2026-11-12';
const FRI = '2026-11-13';

const ASSISTANT: ConversationActor = { kind: 'assistant' };
const SYSTEM: ConversationActor = { kind: 'system' };

let tmp: TmpDb;
let staff: ConversationActor;
let billing: number;
let front: number;
beforeEach(() => {
  tmp = tmpDb();
  staff = { kind: 'staff', id: seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Invented' }).id };
  front = createTeam(tmp.db, { key: 'front_office', name: 'Front office' }).id;
  billing = createTeam(tmp.db, { key: 'billing', name: 'Billing' }).id;
});
afterEach(() => {
  setClockForTests(null);
  tmp.cleanup();
});

/** A patient message on a new or existing thread: the address is the patient. */
function say(patient: number, date: string, time: string, body = 'hello'): number {
  at(date, time);
  return recordInbound(tmp.db, { channel: 'sms', address: `+160255501${String(patient).padStart(2, '0')}`, body }).conversation.id;
}
function reply(id: number, who: ConversationActor, date: string, time: string, delivery: 'sent' | 'blocked' | 'failed' = 'sent'): void {
  at(date, time);
  recordOutbound(tmp.db, id, { body: 'ok', author: who, delivery });
}
function handoff(id: number, team: string, date: string, time: string, via = 'hours'): void {
  at(date, time);
  addEvent(tmp.db, id, 'handoff', { team, via }, ASSISTANT);
}
function change(id: number, patch: Parameters<typeof updateConversation>[2], date: string, time: string): void {
  at(date, time);
  updateConversation(tmp.db, id, patch, staff);
}
function episodes(fromDate: string, toDate: string, nowAt?: [string, string]): Episode[] {
  const now = nowAt ? at(...nowAt) : at(FRI, '12:00');
  return episodesBetween(tmp.db, phx(fromDate, '00:00'), phx(toDate, '00:00'), now, getPracticeProfile(tmp.db));
}
const ofConv = (eps: Episode[], id: number): Episode[] => eps.filter((e) => e.conversation_id === id);

describe('episodesBetween', () => {
  it('an episode runs from created or reopened to resolved', () => {
    const a = say(1, TUE, '09:00');
    change(a, { status: 'resolved' }, TUE, '09:05');
    say(1, WED, '10:00'); // the patient writes again: reopened
    // a snoozed thread that the patient writes to is the same episode, still unresolved
    change(a, { status: 'snoozed', snoozed_until: iso(THU, '08:00') }, WED, '10:30');
    say(1, THU, '08:00');
    const before = say(2, MON, '08:00'); // began before the range
    const open = say(3, TUE, '12:00'); // never resolved
    openOperationsItem(tmp.db, { ops_type: 'exception', ops_ref: 'ref-1', title: 'Item', payload: {} }, SYSTEM);
    tmp.db.prepare('UPDATE conversations SET demo = 1 WHERE id = ?').run(open);

    const eps = episodes(TUE, FRI);
    expect(eps.map((e) => [e.conversation_id, e.start, e.end])).toEqual([
      [a, iso(TUE, '09:00'), iso(TUE, '09:05')],
      [open, iso(TUE, '12:00'), null],
      [a, iso(WED, '10:00'), null],
    ]);
    expect(eps.every((e) => e.channel === 'sms')).toBe(true);
    expect(eps.map((e) => e.demo)).toEqual([false, true, false]);
    expect(ofConv(eps, before)).toEqual([]);
    // an episode that began in the range shows its end even when the range closes first
    expect(episodes(TUE, WED).map((e) => [e.conversation_id, e.end])).toEqual([[a, iso(TUE, '09:05')], [open, null]]);
    // the earlier episode is returned when the range reaches back to it, with its resolution
    expect(ofConv(episodes(MON, FRI), before)).toHaveLength(1);
  });

  it('the episode that ended at a resolution is found by the time it ended', () => {
    const a = say(1, TUE, '09:00');
    change(a, { status: 'resolved' }, TUE, '09:05');
    say(1, WED, '10:00');
    change(a, { status: 'resolved' }, WED, '10:20');
    const p = getPracticeProfile(tmp.db);
    const now = at(FRI, '12:00');
    expect(episodeEnding(tmp.db, a, iso(TUE, '09:05'), now, p)).toMatchObject({ conversation_id: a, start: iso(TUE, '09:00'), end: iso(TUE, '09:05') });
    expect(episodeEnding(tmp.db, a, iso(WED, '10:20'), now, p)).toMatchObject({ start: iso(WED, '10:00'), end: iso(WED, '10:20') });
    expect(episodeEnding(tmp.db, a, iso(WED, '10:21'), now, p)).toBeNull();
    expect(episodeEnding(tmp.db, 999_999, iso(TUE, '09:05'), now, p)).toBeNull();
  });

  it('the assistant handled it only with no handoff and no person\'s reply', () => {
    const handled = say(1, TUE, '09:00');
    reply(handled, ASSISTANT, TUE, '09:00:03');
    // a team set on the thread does not take it from the assistant: only a hand-off or a person's reply does
    const teamed = say(2, TUE, '09:10');
    reply(teamed, ASSISTANT, TUE, '09:10:03');
    change(teamed, { team_id: front }, TUE, '09:11');

    const handedOff = say(3, TUE, '09:20');
    reply(handedOff, ASSISTANT, TUE, '09:20:03');
    handoff(handedOff, 'billing', TUE, '09:21');

    const staffReplied = say(4, TUE, '09:30');
    reply(staffReplied, ASSISTANT, TUE, '09:30:03');
    reply(staffReplied, staff, TUE, '09:35');
    const phoneReplied = say(5, TUE, '09:40');
    reply(phoneReplied, ASSISTANT, TUE, '09:40:03');
    reply(phoneReplied, { kind: 'business_phone' }, TUE, '09:45');
    const ownerReplied = say(6, TUE, '09:50');
    reply(ownerReplied, ASSISTANT, TUE, '09:50:03');
    reply(ownerReplied, { kind: 'break_glass' }, TUE, '09:55');

    // a reply that never reached the patient answers nothing
    const blocked = say(7, TUE, '10:00');
    reply(blocked, ASSISTANT, TUE, '10:00:03', 'blocked');
    const failed = say(8, TUE, '10:10');
    reply(failed, ASSISTANT, TUE, '10:10:03', 'failed');
    const silent = say(9, TUE, '10:20');

    const by = Object.fromEntries(episodes(TUE, WED).map((e) => [e.conversation_id, e.handled_by]));
    expect(by).toEqual({
      [handled]: 'assistant',
      [teamed]: 'assistant',
      [handedOff]: 'billing',
      [staffReplied]: 'unrouted',
      [phoneReplied]: 'unrouted',
      [ownerReplied]: 'unrouted',
      [blocked]: 'unrouted',
      [failed]: 'unrouted',
      [silent]: 'unrouted',
    });
  });

  it('otherwise the latest hand-off or team change, then the conversation\'s team, and else unrouted', () => {
    const moved = say(1, TUE, '09:00');
    handoff(moved, 'billing', TUE, '09:01');
    change(moved, { team_id: front }, TUE, '09:05'); // a later team change wins over the hand-off
    const handedTwice = say(2, TUE, '09:10');
    handoff(handedTwice, 'front_office', TUE, '09:11');
    handoff(handedTwice, 'billing', TUE, '09:12');
    const overruled = say(3, TUE, '09:20');
    change(overruled, { team_id: front }, TUE, '09:21');
    handoff(overruled, 'billing', TUE, '09:22'); // a hand-off later than the team change wins

    // the thread's team from before this episode: Monday's episode set it, Tuesday's has no event of its own
    const carried = say(4, MON, '08:00');
    change(carried, { team_id: billing }, MON, '08:05');
    change(carried, { status: 'resolved' }, MON, '08:10');
    say(4, TUE, '08:00');
    reply(carried, staff, TUE, '08:05');

    const by = episodes(TUE, WED);
    expect(by.find((e) => e.conversation_id === moved)?.handled_by).toBe('front_office');
    expect(by.find((e) => e.conversation_id === handedTwice)?.handled_by).toBe('billing');
    expect(by.find((e) => e.conversation_id === overruled)?.handled_by).toBe('billing');
    expect(by.find((e) => e.conversation_id === carried)?.handled_by).toBe('billing');
    expect(ofConv(episodes(MON, WED), carried).map((e) => e.handled_by)).toEqual(['billing', 'billing']);
  });

  it('the first hand-off\'s time and reason ride on the episode', () => {
    const a = say(1, TUE, '09:00');
    handoff(a, 'billing', TUE, '09:30', 'card:money');
    handoff(a, 'front_office', TUE, '09:40', 'hours');
    const none = say(2, TUE, '10:00');
    const eps = episodes(TUE, WED);
    expect(eps.find((e) => e.conversation_id === a)).toMatchObject({ handoff_at: iso(TUE, '09:30'), handoff_via: 'card:money' });
    expect(eps.find((e) => e.conversation_id === none)).toMatchObject({ handoff_at: null, handoff_via: null });
  });

  it('first replies: the assistant in seconds, people in business minutes from the handoff', () => {
    // the assistant answers in 4 s (a blocked try at 1 s does not count); a person answers 12 minutes after the hand-off
    const a = say(1, TUE, '09:00:00');
    reply(a, ASSISTANT, TUE, '09:00:01', 'blocked');
    reply(a, ASSISTANT, TUE, '09:00:04');
    reply(a, ASSISTANT, TUE, '09:00:30');
    handoff(a, 'front_office', TUE, '09:01');
    reply(a, staff, TUE, '09:13');
    reply(a, staff, TUE, '09:50');

    // closing time between the hand-off and the reply is not counted: 30 min of Tuesday, 10 of Wednesday
    const b = say(2, TUE, '16:00');
    handoff(b, 'billing', TUE, '16:00');
    reply(b, staff, WED, '07:40');

    // no hand-off: a person's clock starts at the patient's first message
    const c = say(3, TUE, '10:00');
    reply(c, { kind: 'business_phone' }, TUE, '10:07');

    // a hand-off nobody answered, and a thread nobody answered at all
    const d = say(4, TUE, '11:00');
    handoff(d, 'billing', TUE, '11:05');
    const e = say(5, TUE, '11:30');

    const eps = episodes(TUE, WED);
    const row = (id: number) => {
      const ep = eps.find((x) => x.conversation_id === id);
      expect(ep, `an episode for ${id}`).toBeDefined();
      return [ep?.first_assistant_reply_s, ep?.first_person_reply_min];
    };
    expect(row(a)).toEqual([4, 12]);
    expect(row(b)).toEqual([null, 40]);
    expect(row(c)).toEqual([null, 7]);
    expect(row(d)).toEqual([null, null]);
    expect(row(e)).toEqual([null, null]);
  });

  it('a promise is kept unless breached before it moved or ended; one not yet due is null', () => {
    // kept: a person answers 10 minutes after the hand-off, inside its 15-minute promise
    const kept = say(1, TUE, '09:00');
    handoff(kept, 'front_office', TUE, '09:00');
    reply(kept, staff, TUE, '09:10');

    // breached: the sweeper marks it at 09:20, a person answers at 09:40; Tuesday's episode ends resolved
    const late = say(2, TUE, '09:00');
    handoff(late, 'front_office', TUE, '09:00');
    at(TUE, '09:20');
    expect(sweepPromises(tmp.db, at(TUE, '09:20'))).toBe(1);
    reply(late, staff, TUE, '09:40');
    change(late, { status: 'resolved' }, TUE, '09:45');
    // the breach belongs to Tuesday's episode: Wednesday's is its own, and answered in time
    say(2, WED, '10:00');
    handoff(late, 'front_office', WED, '10:00');
    reply(late, staff, WED, '10:05');

    // pending: due at 11:15, and it is 11:05
    const pending = say(3, TUE, '11:00');
    handoff(pending, 'front_office', TUE, '11:00');

    const eps = episodes(TUE, THU, [TUE, '11:05']);
    const promises = (id: number, nth = 0) => ofConv(eps, id)[nth]?.promises.map((p) => [p.kind, p.kept]);
    expect(promises(kept)).toEqual([['first_reply', true]]);
    expect(promises(late, 0)).toEqual([['first_reply', false]]);
    expect(promises(late, 1)).toEqual([['first_reply', true]]);
    expect(promises(pending)).toEqual([['first_reply', null]]);
    expect(ofConv(eps, kept)[0]?.promises[0]?.due_at).toBe(iso(TUE, '09:15'));
    expect(ofConv(eps, pending)[0]?.promises[0]?.due_at).toBe(iso(TUE, '11:15'));
  });

  it('more than 20 000 episodes in a range is refused as range_too_big', () => {
    const at0 = iso(TUE, '09:00');
    tmp.db.transaction(() => {
      const conv = tmp.db.prepare(
        "INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?)",
      );
      const ev = tmp.db.prepare("INSERT INTO conversation_events (conversation_id, at, actor_kind, type) VALUES (?, ?, 'patient', 'created')");
      for (let i = 0; i < 20_001; i += 1) ev.run(Number(conv.run(`bulk-${i}`, at0, at0, at0).lastInsertRowid), at0);
    }).immediate();
    const p = getPracticeProfile(tmp.db);
    const range = (to: string): (() => unknown) => () => episodesBetween(tmp.db, phx(TUE, '00:00'), phx(to, '00:00'), phx(FRI, '12:00'), p);
    expect(range(WED)).toThrow(ReportsError);
    expect(range(WED)).toThrow('range_too_big');
    // the same rows outside the range are not counted
    expect(episodesBetween(tmp.db, phx(WED, '00:00'), phx(THU, '00:00'), phx(FRI, '12:00'), p)).toEqual([]);
  });
});
