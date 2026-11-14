import type { CallListItem, CallOutcome, CallStats, CallTurnView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { callsNoticeRange } from './model';
import {
  callbackErrorText,
  callName,
  COVERAGE_MODES,
  coveragePill,
  dayLabel,
  identityLabel,
  isLive,
  openByHour,
  outcomeLabel,
  outcomeTone,
  playPlan,
  playPosition,
  playTime,
  refreshMs,
  rowMeta,
  stepDay,
  tileTexts,
  whenText,
} from './model';

const OUTCOMES = { booked: 0, rescheduled: 0, new_patient_booked: 0, handed_off: 0, urgent_handoff: 0, voicemail: 0, missed: 0, no_answer: 0, answered: 0 } as const;
const stats = (o: Partial<CallStats> = {}): CallStats => ({
  from: '2026-11-10',
  to: '2026-11-10',
  calls: 0,
  inbound: 0,
  outbound: 0,
  agent_answered: 0,
  staff_answered: 0,
  agent_pct: null,
  booked: 0,
  new_patients: 0,
  moved: 0,
  handed_off: 0,
  urgent: 0,
  missed: 0,
  voicemails: 0,
  after_hours: 0,
  by_outcome: { ...OUTCOMES },
  by_hour: Array.from({ length: 24 }, () => 0),
  ...o,
});

const item = (o: Partial<CallListItem> = {}): CallListItem => ({
  id: 1,
  direction: 'inbound',
  after_hours: false,
  started_at: '2026-11-10T15:00:00.000Z',
  state: 'ended',
  caller: '+14805550151',
  patient_id: null,
  patient_name: null,
  identity: 'unknown',
  handled_by: 'agent',
  handoff_team: null,
  outcome: 'answered',
  duration_s: 134,
  summary: '',
  conversation_id: 1,
  ...o,
});

describe('the calls page model', () => {
  it("tiles read the day's stats, with their zero states", () => {
    // A day: 5 inbound, 3 answered by the agent; 2 booked (one of them a new patient), 1 moved; 1 missed, 2 voicemails.
    const day = stats({ calls: 7, inbound: 5, outbound: 2, agent_answered: 3, agent_pct: 60, booked: 2, new_patients: 1, moved: 1, missed: 1, voicemails: 2 });
    expect(tileTexts(day)).toEqual({
      agent: { value: '60%', line: '3 of 5 calls today' },
      calls: { value: '7', line: '5 in · 2 out' },
      // booked already holds the new patients' bookings: 2, never 3 (PM consult 41, ruling 9).
      booked: { value: '2', line: '1 new · 1 moved' },
      missed: { value: '1', line: '2 voicemails' },
    });
    expect(tileTexts(stats({ booked: 2, new_patients: 1 })).booked.value).toBe('2');
    expect(tileTexts(stats({ booked: 2, new_patients: 1 })).booked.value).not.toBe('3');
    expect(tileTexts(stats({ calls: 3, inbound: 3, agent_pct: 33, agent_answered: 1, missed: 1, voicemails: 1 })).missed).toEqual({ value: '1', line: '1 voicemail' });

    // A day with no calls: a dash and a sentence, zeros, and no claim that every call was answered.
    expect(tileTexts(stats())).toEqual({
      agent: { value: '—', line: 'No calls yet today' },
      calls: { value: '0', line: '0 in · 0 out' },
      booked: { value: '0', line: '0 new · 0 moved' },
      missed: { value: '0', line: 'No calls yet today' },
    });
    // Calls and none missed or left on voicemail: a check in the success colour.
    expect(tileTexts(stats({ calls: 4, inbound: 4, agent_answered: 4, agent_pct: 100 })).missed).toEqual({ value: '0', line: 'Every call answered', tone: 'success' });
    // A voicemail but no missed call: not "every call answered".
    expect(tileTexts(stats({ calls: 4, inbound: 4, voicemails: 1 })).missed).toEqual({ value: '0', line: '1 voicemail' });
    // Another day reads "that day".
    expect(tileTexts(day, { today: false }).agent.line).toBe('3 of 5 calls that day');
    expect(tileTexts(stats(), { today: false }).agent.line).toBe('No calls that day');
  });

  it('a row reads its tag, handler, team and duration', () => {
    expect(rowMeta(item({ after_hours: true }))).toEqual({ tag: 'INBOUND · AFTER HOURS', handler: 'Voice agent', duration: '2:14' });
    expect(rowMeta(item({ handoff_team: 'Billing', duration_s: 108 }))).toEqual({ tag: 'INBOUND', handler: 'Voice agent → Billing', duration: '1:48' });
    expect(rowMeta(item({ handled_by: 'staff', duration_s: 182 }))).toEqual({ tag: 'INBOUND', handler: 'Front desk', duration: '3:02' });
    expect(rowMeta(item({ direction: 'outbound', after_hours: true, duration_s: 9 }))).toEqual({ tag: 'OUTBOUND', handler: 'Voice agent', duration: '0:09' });
    expect(rowMeta(item({ duration_s: 3723 })).duration).toBe('1:02:03');
    // Nobody handled it: how it ended, and no duration.
    expect(rowMeta(item({ handled_by: null, outcome: 'missed', duration_s: null }))).toEqual({ tag: 'INBOUND', handler: 'Missed', duration: null });
    expect(rowMeta(item({ handled_by: null, outcome: 'voicemail', duration_s: 21 })).handler).toBe('Voicemail');
    expect(rowMeta(item({ direction: 'outbound', handled_by: null, outcome: 'no_answer', duration_s: null })).handler).toBe('No answer');
    // Still ringing or live.
    expect(rowMeta(item({ handled_by: null, outcome: null, state: 'ringing', duration_s: null })).handler).toBe('Ringing');
    expect(rowMeta(item({ state: 'in_progress', outcome: null, duration_s: null }))).toEqual({ tag: 'INBOUND', handler: 'Voice agent', duration: null });
  });

  it('a call nobody answered shows no duration, whatever its seconds; a voicemail keeps its length', () => {
    expect(rowMeta(item({ handled_by: null, outcome: 'missed', duration_s: 0 })).duration).toBeNull();
    expect(rowMeta(item({ handled_by: null, outcome: 'missed', duration_s: 25 })).duration).toBeNull();
    expect(rowMeta(item({ direction: 'outbound', handled_by: null, outcome: 'no_answer', duration_s: 0 })).duration).toBeNull();
    expect(rowMeta(item({ handled_by: null, outcome: 'voicemail', duration_s: 42 })).duration).toBe('0:42');
    expect(rowMeta(item({ duration_s: 134 })).duration).toBe('2:14');
  });

  it('outcome pills take their tones', () => {
    const tones: Record<CallOutcome | 'none', string> = {
      booked: 'success',
      new_patient_booked: 'success',
      rescheduled: 'success',
      handed_off: 'accent',
      urgent_handoff: 'danger',
      missed: 'danger',
      voicemail: 'warn',
      no_answer: 'warn',
      answered: 'muted',
      none: 'muted',
    };
    for (const [outcome, tone] of Object.entries(tones)) expect(outcomeTone(outcome === 'none' ? null : (outcome as CallOutcome)), outcome).toBe(tone);
  });

  it('the play plan lays turns out by speech time and totals the call', () => {
    // 400 ms a word, never under a second, and a 700 ms gap between turns (the server's speechMs and TURN_GAP_MS).
    const turn = (i: number, speaker: 'agent' | 'caller', text: string, at_ms: number, voicemail = false): CallTurnView => ({ id: i, speaker, text, at_ms, voicemail });
    const turns = [
      turn(10, 'caller', 'Hi, I would like to book a cleaning.', 0), // 8 words: 3200 ms
      turn(11, 'agent', 'Sure.', 3900), // 1 word: a second
      turn(12, 'caller', 'Tuesday works for me, thank you very much indeed.', 5600, true), // 9 words: 3600 ms
    ];
    expect(playPlan(turns)).toEqual({
      segments: [
        { turn: 0, speaker: 'caller', voicemail: false, from_ms: 0, to_ms: 3200 },
        { turn: 1, speaker: 'agent', voicemail: false, from_ms: 3900, to_ms: 4900 },
        { turn: 2, speaker: 'caller', voicemail: true, from_ms: 5600, to_ms: 9200 },
      ],
      total_ms: 9200,
    });
    // Each turn starts after the one before it ends, by the gap.
    const plan = playPlan(turns);
    for (let i = 1; i < plan.segments.length; i += 1) expect(plan.segments[i]!.from_ms - plan.segments[i - 1]!.to_ms).toBe(700);
    expect(playPlan([])).toEqual({ segments: [], total_ms: 0 });
  });

  it('call back errors read as plain sentences', () => {
    const codes = ['invalid_request', 'not_found', 'no_phone', 'unknown_team', 'bad_time', 'callback_exists'];
    const texts = codes.map((c) => callbackErrorText(c));
    expect(new Set(texts).size).toBe(codes.length);
    for (const t of texts) expect(t).toMatch(/^[A-Z].*\.$/);
    expect(callbackErrorText('no_phone')).toBe('This patient has no phone number on file.');
    expect(callbackErrorText('callback_exists')).toBe('A call back is already booked for this conversation.');
    expect(callbackErrorText('bad_time')).toBe('Pick a quarter-hour time in the next 14 days, while the practice is open.');
    // Anything else, and no code at all.
    const generic = 'Something went wrong. Try again.';
    expect(callbackErrorText('teapot')).toBe(generic);
    expect(callbackErrorText('')).toBe(generic);
    expect(callbackErrorText('constructor')).toBe(generic);
  });

  it('every outcome has a word, and the pill reads it', () => {
    expect(outcomeLabel('booked')).toBe('Booked');
    expect(outcomeLabel('rescheduled')).toBe('Rescheduled');
    expect(outcomeLabel('new_patient_booked')).toBe('New patient booked');
    expect(outcomeLabel('handed_off')).toBe('Handed off');
    expect(outcomeLabel('urgent_handoff')).toBe('Urgent handoff');
    expect(outcomeLabel('voicemail')).toBe('Voicemail');
    expect(outcomeLabel('missed')).toBe('Missed');
    expect(outcomeLabel('no_answer')).toBe('No answer');
    expect(outcomeLabel('answered')).toBe('Answered');
    expect(outcomeLabel(null)).toBe('In progress');
  });

  it('an identity chip says how sure the app is of the caller', () => {
    expect(identityLabel('verified')).toBe('Caller verified');
    expect(identityLabel('unverified')).toBe('Caller ID match');
    expect(identityLabel('unknown')).toBe('Unknown caller');
  });

  it('a call is named by its patient, else by its formatted number; it is live until it has ended', () => {
    expect(callName(item({ patient_name: 'Tess Rowan' }))).toBe('Tess Rowan');
    expect(callName(item({ caller: '+14805550151' }))).toBe('(480) 555-0151');
    expect(isLive(item({ state: 'ringing' }))).toBe(true);
    expect(isLive(item({ state: 'in_progress' }))).toBe(true);
    expect(isLive(item({ state: 'ended' }))).toBe(false);
  });

  it('the list refreshes every 3 s while a call is live and every 30 s otherwise', () => {
    expect(refreshMs([item({ state: 'ended' }), item({ id: 2, state: 'in_progress' })])).toBe(3000);
    expect(refreshMs([item({ state: 'ended' })])).toBe(30_000);
    expect(refreshMs([])).toBe(30_000);
  });

  it('the day stepper moves a calendar day and words today, yesterday and other days', () => {
    expect(stepDay('2026-11-10', -1)).toBe('2026-11-09');
    expect(stepDay('2026-11-01', -1)).toBe('2026-10-31');
    expect(stepDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(stepDay('2028-02-28', 1)).toBe('2028-02-29');
    expect(dayLabel('2026-11-13', '2026-11-13')).toBe('Today');
    expect(dayLabel('2026-11-12', '2026-11-13')).toBe('Yesterday');
    expect(dayLabel('2026-11-09', '2026-11-13')).toBe('Nov 9');
    expect(dayLabel('2025-04-18', '2026-11-13')).toBe('Apr 18, 2025');
  });

  it('the coverage pill words the mode, and its dot is on only when the agent would answer now', () => {
    expect(COVERAGE_MODES.map((m) => m.mode)).toEqual(['off', 'after_hours', 'overflow', 'after_hours_overflow', 'always']);
    expect(COVERAGE_MODES.map((m) => m.label)).toEqual(['Off', 'After hours', 'Overflow', 'After hours + overflow', 'Always']);
    expect(COVERAGE_MODES.find((m) => m.mode === 'after_hours')?.line).toBe("Only when you're closed");
    expect(COVERAGE_MODES.find((m) => m.mode === 'off')?.line).toBe('Never: the front desk answers every call');
    const ready = { channel: true, llm: true };
    expect(coveragePill('after_hours_overflow', ready, true)).toEqual({ text: 'Voice agent · After hours + overflow', tone: 'on' });
    expect(coveragePill('always', ready, false)).toEqual({ text: 'Voice agent · Always', tone: 'off' });
    // No phone line: amber, whatever the mode says.
    expect(coveragePill('always', { channel: false, llm: true }, false)).toEqual({ text: 'No phone line connected', tone: 'none' });
  });

  it('the 24 bars tint the hours the practice is open on that day', () => {
    const profile = { hours: { mon: null, tue: { open: '08:00', close: '17:00' }, wed: { open: '08:30', close: '12:30' }, thu: null, fri: null, sat: null, sun: null }, holidays: ['2026-11-17'] };
    const tue = openByHour(profile, '2026-11-10');
    expect(tue).toHaveLength(24);
    expect(tue.flatMap((o, h) => (o ? [h] : []))).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
    // Part hours count: 08:30-12:30 touches hours 8 to 12.
    expect(openByHour(profile, '2026-11-11').flatMap((o, h) => (o ? [h] : []))).toEqual([8, 9, 10, 11, 12]);
    expect(openByHour(profile, '2026-11-09').some(Boolean)).toBe(false);
    expect(openByHour(profile, '2026-11-17').some(Boolean)).toBe(false);
  });

  it('a Call back time reads as today, tomorrow or the date, in practice time', () => {
    // 2026-11-10 is a Tuesday; the practice is on Phoenix time (UTC-7, no daylight saving).
    const now = new Date('2026-11-10T20:00:00.000Z');
    expect(whenText('2026-11-10T21:15:00.000Z', now)).toBe('today at 2:15 PM');
    expect(whenText('2026-11-11T16:00:00.000Z', now)).toBe('tomorrow at 9:00 AM');
    expect(whenText('2026-11-13T16:30:00.000Z', now)).toBe('Nov 13 at 9:30 AM');
  });

  it("the playhead sits at the turn being read plus the time into it, never past the turn's end", () => {
    const plan = playPlan([
      { id: 1, speaker: 'caller', text: 'Hi there, a cleaning please.', at_ms: 0, voicemail: false },
      { id: 2, speaker: 'agent', text: 'Sure.', at_ms: 3000, voicemail: false },
    ]);
    const second = plan.segments[1]!;
    expect(playPosition(plan, null, 0)).toBe(0);
    expect(playPosition(plan, 1, 0)).toBe(second.from_ms);
    expect(playPosition(plan, 1, 500)).toBe(second.from_ms + 500);
    expect(playPosition(plan, 1, 10 ** 9)).toBe(second.to_ms);
    expect(playTime(134_000)).toBe('2:14');
    expect(playTime(0)).toBe('0:00');
  });
});

describe('the demo-data note on Calls', () => {
  it('counts the day on screen: today when no day is picked, else that day', () => {
    expect(callsNoticeRange(null, '2026-11-10')).toEqual({ from: '2026-11-10T07:00:00.000Z', to: '2026-11-11T07:00:00.000Z' });
    expect(callsNoticeRange('2026-11-03', '2026-11-10')).toEqual({ from: '2026-11-03T07:00:00.000Z', to: '2026-11-04T07:00:00.000Z' });
  });
});
