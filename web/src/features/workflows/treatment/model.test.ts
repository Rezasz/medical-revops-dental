import { TREATMENT_REASONS, type TreatmentFunnel, type TreatmentOpenItem } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../../lib/clock';
import { acceptanceLine, attemptSave, dateBounds, dateProblem, DAYS_OPTIONS, funnelBars, needsDate, NEW_ROW, practiceDay, PRIORITY_OPTIONS, reasonChips, REASON_OPTIONS, rowReducer, rowView, saveBody, waitingRows, type RowAction, type RowState } from './model';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

const funnel = (counts: number[], reasons: TreatmentFunnel['reasons'] = {}): TreatmentFunnel => ({
  days: 90,
  priority: null,
  stages: (['presented', 'contacted', 'replied', 'reason', 'scheduled', 'completed'] as const).map((key, i) => ({ key, count: counts[i] ?? 0 })),
  reasons,
});

const item = (over: Partial<TreatmentOpenItem> = {}): TreatmentOpenItem => ({
  run_id: 4,
  patient_id: 'pat_1',
  name: 'Quill Testperson',
  plan_id: 'plan_1',
  priority: 'A',
  step_label: 'Day 14',
  reason: null,
  reason_at: null,
  follow_up_on: null,
  ...over,
});

// Tuesday 2026-11-10 20:00 in Phoenix is already the 11th in UTC.
const LATE = new Date('2026-11-11T03:00:00.000Z');

describe('the acceptance funnel in numbers', () => {
  it('funnel shares and conversions, zero-safe', () => {
    const bars = funnelBars(funnel([160, 100, 61, 40, 61, 20]));
    expect(bars.map((b) => [b.key, b.label, b.value])).toEqual([
      ['presented', 'Presented', '160 · 100%'],
      ['contacted', 'Contacted', '100 · 63%'],
      ['replied', 'Replied', '61 · 38%'],
      ['reason', 'Gave a reason', '40 · 25%'],
      ['scheduled', 'Scheduled', '61 · 38%'],
      ['completed', 'Completed', '20 · 13%'],
    ]);
    // The first bar has no step above it; each step down says what share of the step before it got there.
    expect(bars.map((b) => b.conversion)).toEqual([null, '63% of Presented', '61% of Contacted', '66% of Replied', '153% of Gave a reason', '33% of Scheduled']);
    // The bar's width is its share of presented, held to the track.
    expect(bars.map((b) => Math.round(b.share * 100))).toEqual([100, 63, 38, 25, 38, 13]);
    expect(Math.max(...bars.map((b) => b.share))).toBeLessThanOrEqual(1);
    // Only presented to scheduled is the acceptance.
    expect(bars.filter((b) => b.accent).map((b) => b.key)).toEqual(['scheduled']);
    expect(acceptanceLine(funnel([160, 100, 61, 40, 61, 20]))).toBe('Acceptance 38%: 61 of 160 presented plans are scheduled');

    // Nothing presented: zeros, dashes, never NaN or Infinity.
    const none = funnelBars(funnel([0, 0, 0, 0, 0, 0]));
    expect(none.map((b) => b.value)).toEqual(['0 · —', '0 · —', '0 · —', '0 · —', '0 · —', '0 · —']);
    expect(none.map((b) => b.conversion)).toEqual([null, '— of Presented', '— of Contacted', '— of Replied', '— of Gave a reason', '— of Scheduled']);
    expect(none.every((b) => b.share === 0)).toBe(true);
    expect(acceptanceLine(funnel([0, 0, 0, 0, 0, 0]))).toBe('Acceptance —: no plans presented in this window');
    // A stage that outgrows presented (a plan scheduled with no run) never overflows the track.
    expect(Math.max(...funnelBars(funnel([10, 0, 0, 0, 25, 0])).map((b) => b.share))).toBe(1);
    // Nothing the server did not send is invented: a short stage list reads as zeros for the missing ones.
    expect(funnelBars({ days: 30, priority: 'A', stages: [{ key: 'presented', count: 5 }], reasons: {} }).map((b) => b.count)).toEqual([5, 0, 0, 0, 0, 0]);
  });

  it('the reasons as chips, in the order the contract lists them, only those given', () => {
    const chips = reasonChips(funnel([9], { cost: 12, no_response: 3, timing: 1, wait: 2 }));
    expect(chips.map((c) => c.text)).toEqual(['Cost 12', 'Timing 1', 'Wants to wait 2', 'No response 3']);
    expect(chips.map((c) => c.key)).toEqual(['cost', 'timing', 'wait', 'no_response']);
    expect(reasonChips(funnel([9], {}))).toEqual([]);
    // Zero is not shown; a key the build does not know is left out, never shown as raw text.
    expect(reasonChips(funnel([9], { fear: 0, cost: 2, bogus: 4 } as TreatmentFunnel['reasons'])).map((c) => c.text)).toEqual(['Cost 2']);
  });

  it('the filters offer exactly what the server accepts', () => {
    expect(DAYS_OPTIONS.map((o) => o.value)).toEqual(['30', '90', '180']);
    expect(PRIORITY_OPTIONS.map((o) => [o.value, o.label])).toEqual([['all', 'All'], ['A', 'A'], ['B', 'B'], ['C', 'C']]);
  });
});

describe('recording a reason', () => {
  it('reason labels, and dates only for family and wait', () => {
    // Every recordable reason is offered, once, in the contract's order, with its label; no_response is never offered.
    expect(REASON_OPTIONS.map((o) => o.value)).toEqual(TREATMENT_REASONS.filter((r) => r.key !== 'no_response').map((r) => r.key));
    expect(REASON_OPTIONS.map((o) => o.label)).toEqual(['Cost', 'Fear or anxiety', 'Timing', 'Insurance', 'Needs to talk to family', 'Wants to wait', 'Second opinion']);
    expect(REASON_OPTIONS.map((o) => o.value)).not.toContain('no_response');

    for (const r of ['spouse', 'wait']) expect(needsDate(r), r).toBe(true);
    for (const r of ['cost', 'fear', 'timing', 'insurance', 'second_opinion', '', 'bogus']) expect(needsDate(r), r).toBe(false);
    expect(dateBounds('cost', LATE)).toBeNull();

    // Dates are the practice's: at 20:00 on the 10th in Phoenix it is still the 10th, though UTC says the 11th.
    expect(practiceDay(LATE)).toBe('2026-11-10');
    expect(dateBounds('spouse', LATE)).toEqual({ min: '2026-11-11', max: '2027-02-08' });
    expect(dateBounds('wait', LATE)).toEqual({ min: '2026-11-11', max: '2027-11-10' });

    // The same limits the server enforces: tomorrow to 90 or 365 days ahead, a real date.
    expect(dateProblem('spouse', '2026-11-11', LATE)).toBeNull();
    expect(dateProblem('spouse', '2027-02-08', LATE)).toBeNull();
    expect(dateProblem('spouse', '2027-02-09', LATE)).toBe('Pick a date up to 90 days ahead.');
    expect(dateProblem('wait', '2027-11-10', LATE)).toBeNull();
    expect(dateProblem('wait', '2027-11-11', LATE)).toBe('Pick a date up to 365 days ahead.');
    expect(dateProblem('spouse', '2026-11-10', LATE)).toBe('Pick a date after today.');
    expect(dateProblem('spouse', '', LATE)).toBe('Pick the date to follow up on.');
    expect(dateProblem('spouse', '2027-02-30', LATE)).toBe('Pick the date to follow up on.');
    expect(dateProblem('spouse', 'next week', LATE)).toBe('Pick the date to follow up on.');
    // A reason with no date takes none, whatever was typed before the reason changed.
    expect(dateProblem('cost', '', LATE)).toBeNull();
    expect(dateProblem('cost', 'garbage', LATE)).toBeNull();

    // The request: the date only for the reasons that take one.
    expect(saveBody(item(), 'cost', '2026-12-01')).toEqual({ patient_id: 'pat_1', plan_id: 'plan_1', reason: 'cost' });
    expect(saveBody(item(), 'spouse', '2026-12-01')).toEqual({ patient_id: 'pat_1', plan_id: 'plan_1', reason: 'spouse', follow_up_on: '2026-12-01' });
    expect(saveBody(item(), '', '')).toBeNull();
    expect(saveBody(item(), 'no_response', '')).toBeNull();
  });

  it('the waiting list is the rows with no reason yet, in the order the server gave', () => {
    const rows = [item({ patient_id: 'a' }), item({ patient_id: 'b', reason: 'cost', reason_at: '2026-11-10T17:00:00.000Z' }), item({ patient_id: 'c' }), item({ patient_id: 'd', run_id: null })];
    expect(waitingRows(rows).map((r) => r.patient_id)).toEqual(['a', 'c', 'd']);
    expect(waitingRows([])).toEqual([]);
  });
});

// FD-123: the row's state is a pure reducer, so what the panel shows and posts is tested without a browser.
describe('a waiting row', () => {
  const run = (...actions: RowAction[]): RowState => actions.reduce(rowReducer, NEW_ROW);
  const choose = (reason: string): RowAction => ({ type: 'reason', reason });
  const type = (date: string): RowAction => ({ type: 'date', date });

  it('starts with nothing chosen: no date field, Save off', () => {
    expect(NEW_ROW).toEqual({ reason: '', date: '', problem: null });
    expect(rowView(NEW_ROW, LATE)).toEqual({ showDate: false, hint: undefined, problem: null, canSave: false });
  });

  it('shows the date field for family and wait only, with the dates the server accepts as its hint', () => {
    for (const reason of ['cost', 'fear', 'timing', 'insurance', 'second_opinion']) {
      expect(rowView(run(choose(reason)), LATE), reason).toEqual({ showDate: false, hint: undefined, problem: null, canSave: true });
    }
    expect(rowView(run(choose('spouse')), LATE)).toEqual({ showDate: true, hint: '2026-11-11 to 2027-02-08', problem: null, canSave: true });
    expect(rowView(run(choose('wait')), LATE)).toEqual({ showDate: true, hint: '2026-11-11 to 2027-11-10', problem: null, canSave: true });
  });

  it('a bad date shows its problem and posts nothing', () => {
    const bad: [string, string, string][] = [
      ['spouse', '', 'Pick the date to follow up on.'],
      ['spouse', 'next week', 'Pick the date to follow up on.'],
      ['spouse', '2026-11-10', 'Pick a date after today.'],
      ['spouse', '2027-02-09', 'Pick a date up to 90 days ahead.'],
      ['wait', '2027-11-11', 'Pick a date up to 365 days ahead.'],
      ['wait', '', 'Pick the date to follow up on.'],
    ];
    for (const [reason, date, problem] of bad) {
      expect(attemptSave(run(choose(reason), type(date)), item(), LATE), `${reason} ${date}`).toEqual({ body: null, problem });
    }
    // The problem is then part of the row, and typing another reason takes it away.
    const shown = rowReducer(run(choose('spouse'), type('2027-02-09')), { type: 'problem', problem: 'Pick a date up to 90 days ahead.' });
    expect(rowView(shown, LATE).problem).toBe('Pick a date up to 90 days ahead.');
    expect(rowView(rowReducer(shown, choose('wait')), LATE).problem).toBeNull();
  });

  it('a good date posts, for family at 90 days and for wait at 365, and for tomorrow', () => {
    expect(attemptSave(run(choose('spouse'), type('2027-02-08')), item(), LATE)).toEqual({ body: { patient_id: 'pat_1', plan_id: 'plan_1', reason: 'spouse', follow_up_on: '2027-02-08' }, problem: null });
    expect(attemptSave(run(choose('wait'), type('2027-11-10')), item(), LATE)).toEqual({ body: { patient_id: 'pat_1', plan_id: 'plan_1', reason: 'wait', follow_up_on: '2027-11-10' }, problem: null });
    expect(attemptSave(run(choose('spouse'), type('2026-11-11')), item(), LATE).body).toMatchObject({ reason: 'spouse', follow_up_on: '2026-11-11' });
    // The same date is a problem for family one day past its limit, and fine for wait.
    expect(attemptSave(run(choose('spouse'), type('2027-02-09')), item(), LATE).body).toBeNull();
    expect(attemptSave(run(choose('wait'), type('2027-02-09')), item(), LATE).body).toMatchObject({ follow_up_on: '2027-02-09' });
  });

  it('a reason with no date posts the reason alone; no reason posts nothing and says nothing', () => {
    for (const reason of ['cost', 'fear', 'timing', 'insurance', 'second_opinion']) {
      expect(attemptSave(run(choose(reason)), item(), LATE), reason).toEqual({ body: { patient_id: 'pat_1', plan_id: 'plan_1', reason }, problem: null });
    }
    expect(attemptSave(NEW_ROW, item(), LATE)).toEqual({ body: null, problem: null });
  });

  it('choosing another reason clears a date that no longer applies, and keeps one that does', () => {
    const typed = run(choose('wait'), type('2027-06-01'));
    expect(typed.date).toBe('2027-06-01');
    const cost = rowReducer(typed, choose('cost'));
    expect(cost).toEqual({ reason: 'cost', date: '', problem: null });
    // Nothing of the old date is posted, and choosing wait again does not bring it back.
    expect(attemptSave(cost, item(), LATE).body).toEqual({ patient_id: 'pat_1', plan_id: 'plan_1', reason: 'cost' });
    expect(rowReducer(cost, choose('wait')).date).toBe('');
    // Family to wait: still a date reason, so the date stays (the limit differs and is checked on save).
    expect(rowReducer(typed, choose('spouse')).date).toBe('2027-06-01');
    expect(attemptSave(rowReducer(typed, choose('spouse')), item(), LATE)).toEqual({ body: null, problem: 'Pick a date up to 90 days ahead.' });
    // Back to the empty choice: the date goes too.
    expect(rowReducer(typed, choose('')).date).toBe('');
  });
});

describe('the server clock in the follow-up date', () => {
  it("the date bounds and the refusal count from the server's today", () => {
    serverTwoDaysAhead();
    // Today by the server is Nov 11, so Nov 11 is not after today; by the browser's Nov 9 it would be accepted.
    expect(dateBounds('spouse')?.min).toBe('2026-11-12');
    expect(dateProblem('spouse', '2026-11-11')).toBe('Pick a date after today.');
    expect(dateProblem('spouse', '2026-11-12')).toBeNull();
  });
});
