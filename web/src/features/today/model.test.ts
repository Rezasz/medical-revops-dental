import type { EngineState, TodayBooking, TodayException, TodayGap, TodayItemRef, TodayNeed, TodayOpenTime, TodayResponse } from '@contracts';
import { describe, expect, it } from 'vitest';
import {
  bookedTile,
  bookingLine,
  callbackTime,
  countdown,
  checkTone,
  chipLine,
  demoStrip,
  exceptionRow,
  exceptionsMore,
  eyebrow,
  gapLine,
  handledTile,
  headlineParts,
  hm,
  liveTotalLine,
  needsClock,
  needsHeading,
  olderLine,
  openTimeTile,
  OUTREACH_WORDS,
  pillOf,
  sinceLabel,
  taskLine,
  taskPath,
  waitingTile,
} from './model';
import { ApiError } from '../../lib/api';
import { todayNotice } from './model';
import { EXCEPTIONS_PATH, jumpError, jumpNotice } from './model';
import { QUICK_ACTIONS } from './quick';

// Phoenix is UTC−7 all year.
const phx = (date: string, time: string): string => new Date(`${date}T${time}:00-07:00`).toISOString();
const MIN = 60_000;
const TUE_9 = phx('2026-11-10', '09:00');
const MON_CLOSE = phx('2026-11-09', '16:30');

const promise = (state: TodayNeed['promise']['state'], left: number, dueInMinutes = left): TodayNeed['promise'] => ({
  kind: 'first_reply',
  due_at: new Date(Date.parse(TUE_9) + dueInMinutes * MIN).toISOString(),
  state,
  business_minutes_left: left,
});
const clock = (elapsedMinutes: number, open = true) => ({ serverNow: Date.parse(TUE_9), elapsedMs: elapsedMinutes * MIN, open });

const gap = (start: string, end: string, minutes: number, fill: TodayGap['fill'] = null, block_kind: TodayGap['block_kind'] = 'hygiene'): TodayGap => ({
  start,
  end,
  minutes,
  block_kind,
  fill,
});
const openTime = (providers: TodayGap[][]): { ok: true; value: TodayOpenTime } => ({
  ok: true,
  value: {
    minutes: providers.flat().reduce((n, g) => n + g.minutes, 0),
    providers: providers.map((gaps, i) => ({ provider_id: `prov_${i}`, name: `Provider ${i}`, minutes: gaps.reduce((n, g) => n + g.minutes, 0), gaps })),
  },
});

describe('today model', () => {
  it('countdown text: minutes left, at risk, overdue', () => {
    expect(countdown(promise('on_track', 12), clock(0))).toEqual({ text: '12m left', tone: 'ok' });
    // It counts down while the office is open, a minute at a time (half a minute still reads the whole one).
    expect(countdown(promise('on_track', 12), clock(0.5))).toEqual({ text: '12m left', tone: 'ok' });
    expect(countdown(promise('on_track', 12), clock(3))).toEqual({ text: '9m left', tone: 'ok' });
    // Business minutes stop while the office is closed.
    expect(countdown(promise('on_track', 12), clock(3, false))).toEqual({ text: '12m left', tone: 'ok' });
    // At risk is amber: as the server said, or once five minutes or fewer are left.
    expect(countdown(promise('at_risk', 4), clock(0))).toEqual({ text: '4m left', tone: 'warn' });
    expect(countdown(promise('on_track', 7), clock(2))).toEqual({ text: '5m left', tone: 'warn' });
    // Overdue is red and counts the minutes past the due time.
    expect(countdown(promise('breached', 0, -4), clock(0))).toEqual({ text: 'Overdue 4m', tone: 'danger' });
    expect(countdown(promise('breached', 0, -70), clock(0))).toEqual({ text: 'Overdue 1h 10m', tone: 'danger' });
    expect(countdown(promise('at_risk', 2), clock(5))).toEqual({ text: 'Overdue 3m', tone: 'danger' });
    expect(countdown(promise('on_track', 130), clock(0))).toEqual({ text: '2h 10m left', tone: 'ok' });
  });

  it('tile lines leave out zero parts', () => {
    const at = { since: MON_CLOSE, now: TUE_9 };
    expect(handledTile({ ...at, handled: { conversations: 48, by_assistant: 41 } })).toEqual({ value: '85%', line: 'of 48 conversations since 4:30 PM yesterday' });
    expect(handledTile({ ...at, handled: { conversations: 1, by_assistant: 1 } })).toEqual({ value: '100%', line: 'of 1 conversation since 4:30 PM yesterday' });
    expect(handledTile({ ...at, handled: { conversations: 0, by_assistant: 0 } })).toEqual({ value: '—', line: 'No conversations since 4:30 PM yesterday' });

    const booked = (total: number, from_waitlist: number, moved: number, from_recall = 0, by_phone = 0) =>
      bookedTile({ ...at, booked: { items: [], total, from_waitlist, from_recall, by_phone, moved } });
    expect(booked(5, 2, 1)).toEqual({ value: '5', line: '2 from the waitlist · 1 moved' });
    expect(booked(5, 0, 1)).toEqual({ value: '5', line: '1 moved' });
    expect(booked(5, 2, 0)).toEqual({ value: '5', line: '2 from the waitlist' });
    expect(booked(3, 0, 0)).toEqual({ value: '3', line: 'since 4:30 PM yesterday' });
    // Recall comes first, and a zero is left out. A recall booking may be by phone: "from recall", not "from recall texts".
    expect(booked(5, 1, 0, 3)).toEqual({ value: '5', line: '3 from recall · 1 from the waitlist' });
    expect(booked(5, 0, 0, 3)).toEqual({ value: '5', line: '3 from recall' });
    expect(booked(5, 0, 1, 2)).toEqual({ value: '5', line: '2 from recall · 1 moved' });
    // By phone leads the line; the value is the total, which already holds the phone bookings.
    expect(booked(5, 2, 1, 3, 4)).toEqual({ value: '5', line: '4 by phone · 3 from recall · 2 from the waitlist · 1 moved' });
    expect(booked(5, 0, 0, 0, 1)).toEqual({ value: '5', line: '1 by phone' });
    expect(booked(5, 0, 1, 0, 2)).toEqual({ value: '5', line: '2 by phone · 1 moved' });

    expect(waitingTile({ needs: { items: [], total: 4, at_risk: 2 } })).toEqual({ value: '4', line: '2 reply promises at risk', tone: 'danger' });
    expect(waitingTile({ needs: { items: [], total: 4, at_risk: 1 } })).toEqual({ value: '4', line: '1 reply promise at risk', tone: 'danger' });
    expect(waitingTile({ needs: { items: [], total: 4, at_risk: 0 } })).toEqual({ value: '4', line: 'All on track' });

    const offering = { id: 1, state: 'offering' as const, offers_out: 6 };
    const filled = { id: 2, state: 'filled' as const, offers_out: 0 };
    expect(openTimeTile({ open_time: openTime([[gap('10:40', '11:40', 60, offering), gap('13:00', '13:40', 40, filled)], [gap('15:00', '15:30', 30)]]) })).toEqual({
      value: '2h 10m',
      line: '3 gaps · 6 waitlist offers out',
    });
    expect(openTimeTile({ open_time: openTime([[gap('10:40', '11:40', 60)], [gap('15:00', '15:30', 30)]]) })).toEqual({ value: '1h 30m', line: '2 gaps' });
    expect(openTimeTile({ open_time: openTime([[gap('10:40', '11:40', 60)]]) })).toEqual({ value: '1h', line: '1 gap' });
    expect(openTimeTile({ open_time: openTime([]) })).toEqual({ value: '0m', line: 'No open time left today' });
    expect(openTimeTile({ open_time: { ok: false, code: 'no_pms' } })).toEqual({ value: '—', line: "Dentrix isn't connected" });
    expect(openTimeTile({ open_time: { ok: false, code: 'timeout' } })).toEqual({ value: '—', line: "Dentrix didn't answer" });
  });

  it('the since label and the eyebrow by the practice clock (yesterday, a weekday, today)', () => {
    expect(sinceLabel(MON_CLOSE, TUE_9)).toBe('4:30 PM yesterday');
    expect(sinceLabel(phx('2026-11-13', '16:30'), phx('2026-11-16', '08:00'))).toBe('4:30 PM Friday');
    expect(sinceLabel(phx('2026-11-10', '16:30'), phx('2026-11-10', '20:00'))).toBe('4:30 PM');
    // A long closure reads its date.
    expect(sinceLabel(phx('2026-11-02', '16:30'), TUE_9)).toBe('4:30 PM, Nov 2');

    expect(eyebrow(phx('2026-11-10', '06:45'), { state: 'before_open', opens_at: phx('2026-11-10', '07:30'), closes_at: null })).toBe(
      'Tuesday, Nov 10 · Office opens 7:30',
    );
    expect(eyebrow(TUE_9, { state: 'open', opens_at: null, closes_at: phx('2026-11-10', '16:30') })).toBe('Tuesday, Nov 10 · Open until 4:30');
    expect(eyebrow(phx('2026-11-14', '10:00'), { state: 'closed', opens_at: phx('2026-11-16', '07:30'), closes_at: null })).toBe(
      'Saturday, Nov 14 · Closed · opens Mon 7:30',
    );
  });

  it('2h 10m from minutes', () => {
    expect(hm(130)).toBe('2h 10m');
    expect(hm(61)).toBe('1h 1m');
    expect(hm(60)).toBe('1h');
    expect(hm(600)).toBe('10h');
    expect(hm(59)).toBe('59m');
    expect(hm(0)).toBe('0m');
  });

  it('rows read the gap with its fill, the booking and the callback time', () => {
    expect(gapLine(gap('10:40', '11:40', 60, { id: 1, state: 'offering', offers_out: 3 }))).toEqual({
      when: '10:40–11:40 · 60 min',
      kind: 'Hygiene',
      fill: 'Offered to 3 on the waitlist',
    });
    expect(gapLine(gap('13:20', '13:50', 30, { id: 2, state: 'filled', offers_out: 0 }, 'emergency_reserve'))).toEqual({
      when: '1:20–1:50 · 30 min',
      kind: 'Emergency block',
      fill: 'Filled',
    });
    expect(gapLine(gap('15:00', '16:00', 60, { id: 3, state: 'unfilled', offers_out: 0 }, 'restorative')).fill).toBe('Unfilled');
    expect(gapLine(gap('15:00', '16:00', 60, null, 'major_production'))).toEqual({ when: '3:00–4:00 · 60 min', kind: 'Major production', fill: null });

    const visit = { appointment_id: 'apt_t1', label: 'Tue, Nov 17 at 9:00 AM with Dr. Quill Vantor', type_label: 'Cleaning' };
    const booking: TodayBooking = { conversation_id: 7, at: TUE_9, patient_name: 'Nadia Orvel', channel: 'sms', visit, rescheduled: false, via: 'Recall' };
    expect(bookingLine(booking)).toEqual({ who: 'Nadia Orvel', what: 'Cleaning, Tue, Nov 17 at 9:00 AM with Dr. Quill Vantor', meta: 'SMS · Recall' });
    expect(bookingLine({ ...booking, rescheduled: true })).toEqual({ who: 'Nadia Orvel', what: 'Moved to Tue, Nov 17 at 9:00 AM with Dr. Quill Vantor', meta: 'SMS · Recall' });
    expect(bookingLine({ ...booking, patient_name: null, visit: null, via: null })).toEqual({ who: 'A patient', what: 'Visit booked', meta: 'SMS' });
    expect(bookingLine({ ...booking, visit: null, rescheduled: true, channel: null })).toEqual({ who: 'Nadia Orvel', what: 'Visit moved', meta: 'Recall' });

    expect(callbackTime({ at: phx('2026-11-10', '14:00') })).toBe('2:00 PM');
  });
});

// ───────────── FD-58 ─────────────

const NEED_PROMISE = promise('on_track', 12);
const exception = (over: Partial<TodayException> = {}): TodayException => ({
  conversation_id: 21,
  check: 'eligibility',
  check_label: 'Insurance eligibility',
  reason: 'Coverage not active',
  patient_name: 'Odile Pell',
  visit_label: 'Thu 8:00 AM',
  promise: { due_at: new Date(Date.parse(TUE_9) + 12 * MIN).toISOString(), state: 'on_track', business_minutes_left: 12 },
  created_at: phx('2026-11-09', '17:00'),
  primary: null,
  is_new: true,
  ...over,
});

describe('today model, FD-58', () => {
  it('countdowns read from the server clock', () => {
    const office = { state: 'open' as const, opens_at: null, closes_at: phx('2026-11-10', '16:30') };
    const t = { now: TUE_9, office };
    // Three minutes after the answer's `now`, by the server's clock: the chip has counted three down.
    const three = needsClock(t, Date.parse(TUE_9) + 3 * MIN);
    expect(three).toEqual({ serverNow: Date.parse(TUE_9), elapsedMs: 3 * MIN, open: true });
    expect(countdown(NEED_PROMISE, three)).toEqual({ text: '9m left', tone: 'ok' });
    // A clock behind the answer never counts backwards.
    expect(needsClock(t, Date.parse(TUE_9) - 5 * MIN).elapsedMs).toBe(0);
    // Business minutes stop while the office is not open.
    expect(needsClock({ now: TUE_9, office: { state: 'before_open', opens_at: phx('2026-11-10', '09:30'), closes_at: null } }, Date.parse(TUE_9) + 3 * MIN)).toEqual({
      serverNow: Date.parse(TUE_9),
      elapsedMs: 3 * MIN,
      open: false,
    });
    // The card's own words follow the same rule.
    expect(needsHeading('open')).toBe('The assistant handed these off. Reply-time clocks are running.');
    for (const state of ['before_open', 'closed'] as const) expect(needsHeading(state)).toBe('The assistant handed these off. Reply-time clocks start when the office opens.');
  });

  it('engine pills and the live total line', () => {
    const states: EngineState[] = ['live', 'setting_up', 'available'];
    expect(states.map(pillOf)).toEqual([
      { label: 'Live', tone: 'success', pulse: true },
      { label: 'Setting up', tone: 'warning', pulse: false },
      { label: 'Available', tone: 'muted', pulse: false },
    ]);
    expect(liveTotalLine(0)).toBe('0 engines live across your practice');
    expect(liveTotalLine(1)).toBe('1 engine live across your practice');
    expect(liveTotalLine(7)).toBe('7 engines live across your practice');
  });

  it('an exception row shows the one-click button only when the server gave a primary, else Open', () => {
    const clock = { serverNow: Date.parse(TUE_9), elapsedMs: 0, open: true };
    const open = exceptionRow(exception(), clock);
    expect(open).toEqual({
      who: 'Odile Pell',
      chip: 'Insurance eligibility',
      line: 'Coverage not active · visit Thu 8:00 AM',
      promise: { text: '12m left', tone: 'ok' },
      action: { kind: 'open' },
      new: true,
    });
    // FD-54's primary is present only when the action takes no input: that is the one click, with its confirm sentence.
    const one = exceptionRow(exception({ primary: { name: 'recheck', label: 'Run the check again', primary: true, confirm: null } }), clock);
    expect(one.action).toEqual({ kind: 'one_click', name: 'recheck', label: 'Run the check again', confirm: null });
    const asks = exceptionRow(exception({ primary: { name: 'cancel_visit', label: 'Cancel the visit', primary: true, confirm: 'Cancel this visit?' } }), clock);
    expect(asks.action).toEqual({ kind: 'one_click', name: 'cancel_visit', label: 'Cancel the visit', confirm: 'Cancel this visit?' });
    // Nothing known: the words still read, and no promise means no chip.
    const bare = exceptionRow(exception({ patient_name: null, visit_label: null, promise: null, is_new: false }), clock);
    expect([bare.who, bare.line, bare.promise, bare.new]).toEqual(['A patient', 'Coverage not active', null, false]);
    // The chip colour is the check's own and does not change between draws.
    expect(checkTone('eligibility')).toBe(checkTone('eligibility'));
    expect(['accent', 'accent-2', 'warning', 'danger']).toContain(checkTone('records'));
    expect(checkTone('eligibility')).not.toBe(checkTone('records'));
    expect(exceptionsMore({ items: [exception(), exception()], total: 2 })).toBeNull();
    expect(exceptionsMore({ items: [exception(), exception()], total: 12 })).toBe('View all 12');
  });

  it('the since-you-left chips read in time order and the older line links the rest', () => {
    const item = (over: Partial<TodayItemRef>): TodayItemRef => ({ conversation_id: 3, kind: 'needs_person', title: 'Crown payment question', label: 'Billing', at: phx('2026-11-10', '18:00'), ...over });
    expect(chipLine(item({}), 0)).toBe('1 · Billing · Crown payment question');
    expect(chipLine(item({ kind: 'exception', label: 'Insurance eligibility', title: 'Coverage not active' }), 2)).toBe('3 · Insurance eligibility · Coverage not active');
    expect(olderLine(0)).toBeNull();
    expect(olderLine(12)).toBe('+ 12 still open from before');
    // The count in the headline is picked out so it can be coloured and tweened; none new leaves a plain sentence.
    expect(headlineParts('Good morning, Marisol — 3 items need you')).toEqual({ lead: 'Good morning, Marisol — ', count: 3, tail: ' items need you' });
    expect(headlineParts('Good morning, Marisol — 1 item needs you')).toEqual({ lead: 'Good morning, Marisol — ', count: 1, tail: ' item needs you' });
    expect(headlineParts('Good morning, Marisol.')).toEqual({ lead: 'Good morning, Marisol.', count: null, tail: '' });
  });

  it('the demo strip reads practice time, and the pause and task words are fixed', () => {
    expect(demoStrip(phx('2026-11-10', '21:41'))).toBe('DEMO TIME · TUE NOV 10 · 9:41 PM');
    expect(demoStrip(phx('2026-11-11', '07:00'))).toBe('DEMO TIME · WED NOV 11 · 7:00 AM');
    expect(OUTREACH_WORDS.confirm).toBe('Pause all outreach? No workflow or waitlist offer is sent until you resume. Replies in open conversations still go out.');
    expect(OUTREACH_WORDS.bar).toBe('All outreach is paused. Workflows wait where they are.');
    expect(taskPath('front_desk')).toBe('/inbox?view=all&kind=operations&team=front_desk');
    expect(taskPath('a b&c')).toBe('/inbox?view=all&kind=operations&team=a+b%26c');
    expect(taskLine(1, 'Billing')).toBe('Billing · 1 task');
    expect(taskLine(4, 'Front desk')).toBe('Front desk · 4 tasks');
  });

  it('a jump says what did not follow, and a refusal says why', () => {
    expect(jumpNotice('synced')).toBeNull();
    expect(jumpNotice('none')).toBeNull();
    expect(jumpNotice('not_synced')).toBe("The mocks didn't follow the clock. Restart them, then try again.");
    expect(jumpError(new ApiError(409, 'night_running'))).toBe('A night is playing. Try again when it has finished.');
    expect(jumpError(new ApiError(409, 'too_far'))).toBe('Demo time can run only 30 days ahead of real time.');
    expect(jumpError(new ApiError(403, 'not_fictional'))).toBe('Demo time moves only on fictional data.');
    expect(jumpError(new ApiError(500, 'error'))).toBe('error');
    expect(jumpError(new Error('boom'))).toBe('boom');
    expect(EXCEPTIONS_PATH).toBe('/inbox?view=all&kind=operations');
  });

  it('quick actions: one each, with a key, and Reply to reviews opens Reputation on Needs reply', () => {
    expect(new Set(QUICK_ACTIONS.map((a) => a.key)).size).toBe(QUICK_ACTIONS.length);
    const approve = QUICK_ACTIONS.find((a) => a.key === 'approve_content');
    expect(approve).toMatchObject({ label: 'Approve content', to: '/content?status=in_review', disabled: null });
    const reviews = QUICK_ACTIONS.find((a) => a.key === 'reply_reviews');
    expect(reviews).toEqual({ key: 'reply_reviews', label: 'Reply to reviews', sub: 'Answer what came in', to: '/reputation?filter=needs_reply', disabled: null });
    expect(QUICK_ACTIONS.find((a) => a.key === 'ask_assistant')).toEqual({ key: 'ask_assistant', label: 'Ask the assistant', sub: 'Anything about today', to: '/assistant', disabled: null });
  });
});

// a TodayResponse is only read through its parts here; this keeps the import honest if the shape moves
export type _Shape = Pick<TodayResponse, 'greeting' | 'engines'>;

describe('the demo-data note on Today', () => {
  it("Today's note is the server's answer for the window since closing, or none", () => {
    const notice = { from: '2026-11-09', to: '2026-11-10', conversations: 14, calls: 6 };
    expect(todayNotice({ history_notice: notice })).toEqual(notice);
    expect(todayNotice({ history_notice: null })).toBeNull();
  });
});
