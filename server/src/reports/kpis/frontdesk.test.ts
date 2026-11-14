import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDeps, seedAgent, type TestDeps } from '../../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type ConversationActor } from '../../contracts.js';
import { addEvent, recordInbound, recordOutbound } from '../../conversations/core.js';
import { createTeam } from '../../conversations/teams.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { makeRange, parseReportRange } from '../range.js';
import { assistantReply, containment, personReply, transferRate } from './frontdesk.js';

// Tuesday 2026-11-10 in Phoenix, the default profile Mon–Fri 07:30–16:30. Patients are invented: +1 602 555 01xx.
const phx = (date: string, time: string): number => zonedInstant(date, time.slice(0, 5), PRACTICE_TIME_ZONE).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0);
const at = (date: string, time: string): void => setClockForTests(() => phx(date, time));
const TUE = '2026-11-10';
const ASSISTANT: ConversationActor = { kind: 'assistant' };
const signal = new AbortController().signal;

let made: ReturnType<typeof makeDeps>;
let deps: TestDeps;
let PERSON: ConversationActor;
beforeEach(() => {
  made = makeDeps();
  deps = made.deps;
  createTeam(deps.db, { key: 'front_office', name: 'Front office' });
  createTeam(deps.db, { key: 'billing', name: 'Billing' });
  PERSON = { kind: 'staff', id: seedAgent(deps.db, { first_name: 'Quill', last_name: 'Invented' }).id };
});
afterEach(() => {
  made.tmp.cleanup();
  setClockForTests(null);
});

/** A patient's message on a new thread. */
function say(n: number, date: string, time: string): number {
  at(date, time);
  return recordInbound(deps.db, { channel: 'sms', address: `+160255501${String(n).padStart(2, '0')}`, body: 'hello there' }).conversation.id;
}
function reply(id: number, who: ConversationActor, date: string, time: string): void {
  at(date, time);
  recordOutbound(deps.db, id, { body: 'ok', author: who, delivery: 'sent' });
}
function handoff(id: number, team: string, date: string, time: string): void {
  at(date, time);
  addEvent(deps.db, id, 'handoff', { team, via: 'hours' }, ASSISTANT);
}

describe('front desk KPIs', () => {
  it('containment, transfer and reply times from fixed episodes', async () => {
    // five the assistant answered alone, 2 to 10 seconds after the message
    [2, 4, 6, 8, 10].forEach((seconds, i) => {
      const id = say(i + 1, TUE, `09:0${i}`);
      reply(id, ASSISTANT, TUE, `09:0${i}:${String(seconds).padStart(2, '0')}`);
    });
    // answered, then handed to billing: the person replies 15 minutes after the hand-off
    const b = say(6, TUE, '10:00');
    reply(b, ASSISTANT, TUE, '10:00:03');
    handoff(b, 'billing', TUE, '10:01');
    reply(b, PERSON, TUE, '10:16');
    // handed over with no assistant reply, answered 10 minutes later
    const c = say(7, TUE, '10:30');
    handoff(c, 'front_office', TUE, '10:31');
    reply(c, PERSON, TUE, '10:41');
    // no hand-off: a person replies 20 minutes after the patient's message
    const d = say(8, TUE, '11:00');
    reply(d, PERSON, TUE, '11:20');
    // the assistant answered and then a person did too: 30 minutes after the message
    const f = say(9, TUE, '11:30');
    reply(f, ASSISTANT, TUE, '11:30:05');
    reply(f, PERSON, TUE, '12:00');
    // handed over and answered 12 minutes later
    const g = say(10, TUE, '13:00');
    handoff(g, 'front_office', TUE, '13:00:30');
    reply(g, PERSON, TUE, '13:12:30');
    // handed over, never answered
    const e = say(11, TUE, '14:00');
    handoff(e, 'billing', TUE, '14:01');
    // before the range: not counted
    say(12, '2026-09-20', '09:00');

    const now = new Date(phx('2026-11-13', '12:00'));
    const r = parseReportRange({ range: '30d' }, '2026-11-13')!;

    // 5 of the 11 conversations were the assistant's alone
    const c1 = await containment.compute(deps, r, now, signal);
    expect(c1).toMatchObject({ state: 'ok', unit: 'pct', numerator: 5, denominator: 11, previous: null });
    expect(c1.state === 'ok' && c1.value).toBeCloseTo(45.4545, 3);

    // b, c, g and e were handed to a team
    const t1 = await transferRate.compute(deps, r, now, signal);
    expect(t1).toMatchObject({ state: 'ok', unit: 'pct', numerator: 4, denominator: 11 });
    expect(t1.state === 'ok' && t1.value).toBeCloseTo(36.3636, 3);

    // the Live tab's figure: the median of the assistant's own five, in seconds
    expect(await assistantReply.compute(deps, r, now, signal)).toEqual({ state: 'ok', value: 6, unit: 'seconds', numerator: null, denominator: null, previous: null });

    // b 15, c 10, d 20, f 30, g 12 business minutes: the median of five, over every team
    expect(await personReply.compute(deps, r, now, signal)).toEqual({ state: 'ok', value: 15, unit: 'business_min', numerator: null, denominator: null, previous: null });

    // a week that held none of it has nothing to count; the range before the data too
    const empty = makeRange('2026-10-01', '2026-10-07');
    for (const kpi of [containment, transferRate, assistantReply, personReply]) {
      expect(await kpi.compute(deps, empty, now, signal), kpi.key).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
    }
    // one conversation is too few to say
    const sparse = makeRange('2026-09-14', '2026-09-20');
    expect(await containment.compute(deps, sparse, now, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 1 so far' });
    expect(await transferRate.compute(deps, sparse, now, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 1 so far' });
  });
});
