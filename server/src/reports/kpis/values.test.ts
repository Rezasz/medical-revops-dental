import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, type TestDeps } from '../../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { recordInbound } from '../../conversations/core.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { makeRange } from '../range.js';
import { codeOf, connectorFailure, dataStart, episodesIn, funnelIn, medianValue, okValue, openDaysAfter, ratio, unavailable, windowLabel } from './values.js';

// The default profile is Mon–Fri 07:30–16:30 in Phoenix. Tuesday is 2026-11-10; every date below is a literal.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);

let made: ReturnType<typeof makeDeps> | undefined;
function rig(): TestDeps {
  made = makeDeps();
  return made.deps;
}
afterEach(() => {
  made?.tmp.cleanup();
  made = undefined;
  setClockForTests(null);
});

describe('values', () => {
  it('window labels', () => {
    const range = (from: string, to: string) => makeRange(from, to);
    const today = '2026-11-10';
    expect(windowLabel('range', range('2026-11-04', today))).toBe('7 days');
    expect(windowLabel('range', range('2026-10-12', today))).toBe('30 days');
    expect(windowLabel('range', range('2026-08-13', today))).toBe('90 days');
    const r = range('2026-11-04', today);
    expect(windowLabel('last_30', r)).toBe('Last 30 days');
    expect(windowLabel('month', r)).toBe('This month');
    expect(windowLabel('now', r)).toBe('Now');
    expect(windowLabel('next_5_days', r)).toBe('Next 5 open days');
    // a report is told by its weekday inside the last 6 days, and by its date beyond that
    expect(windowLabel('latest_report', r, '2026-11-10')).toBe("From today's report");
    expect(windowLabel('latest_report', r, '2026-11-09')).toBe("From Monday's report");
    expect(windowLabel('latest_report', r, '2026-11-07')).toBe("From Saturday's report");
    expect(windowLabel('latest_report', r, '2026-11-04')).toBe("From Wednesday's report");
    expect(windowLabel('latest_report', r, '2026-11-03')).toBe('From the Nov 3 report');
    expect(windowLabel('latest_report', r, '2026-11-02')).toBe('From the Nov 2 report');
    expect(windowLabel('latest_report', r, '2026-10-30')).toBe('From the Oct 30 report');
    expect(windowLabel('latest_report', r)).toBe('Latest report');
  });

  it('a ratio of none is no_data, and under 5 is too_few', () => {
    expect(ratio(0, 0)).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
    // a window that is not a range says "yet"
    expect(ratio(0, 0, { window: 'now' })).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count yet' });
    for (const n of [1, 2, 3, 4]) expect(ratio(1, n), `${n}`).toEqual({ state: 'unavailable', reason: 'too_few', detail: `Only ${n} so far` });
    // 5 is a figure, unrounded, with the counts it came from
    expect(ratio(1, 5)).toEqual({ state: 'ok', value: 20, unit: 'pct', numerator: 1, denominator: 5, previous: null });
    const third = ratio(1, 3_000);
    expect(third.state === 'ok' && third.value).toBeCloseTo(0.0333333, 6);
    expect(ratio(3, 12, { unit: 'per_100' })).toMatchObject({ state: 'ok', value: 25, unit: 'per_100', numerator: 3, denominator: 12 });
    expect(ratio(0, 7)).toMatchObject({ state: 'ok', value: 0 });

    // a median is the same: none is no_data, under 5 is too_few, and the turnaround's own floor is 3
    expect(medianValue([], 'seconds')).toEqual({ state: 'unavailable', reason: 'no_data', detail: 'Nothing to count in this range' });
    expect(medianValue([1, 2, 3, 4], 'seconds')).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 4 so far' });
    expect(medianValue([9, 1, 5, 3, 7], 'seconds')).toEqual({ state: 'ok', value: 5, unit: 'seconds', numerator: null, denominator: null, previous: null });
    expect(medianValue([1, 2], 'business_days', { min: 3 })).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 2 so far' });
    expect(medianValue([4, 2, 3], 'business_days', { min: 3 })).toMatchObject({ state: 'ok', value: 3, unit: 'business_days' });
  });

  it('a value keeps its parts and its report day, and a connector failure keeps its code for the log', () => {
    expect(okValue(7, 'count', { parts: [{ label: 'Plans', value: 2, unit: 'count' }], as_of: '2026-11-09' })).toEqual({
      state: 'ok',
      value: 7,
      unit: 'count',
      numerator: null,
      denominator: null,
      previous: null,
      parts: [{ label: 'Plans', value: 2, unit: 'count' }],
      as_of: '2026-11-09',
    });
    const down = connectorFailure('timed_out', "Dentrix didn't answer in time", 'timeout');
    expect(down).toEqual({ state: 'unavailable', reason: 'timed_out', detail: "Dentrix didn't answer in time" });
    expect(codeOf(down)).toBe('timeout');
    expect(codeOf(unavailable('failed', 'x'))).toBeNull();
  });

  it('the data starts at the first conversation, and one report reads its episodes and funnel once per range', () => {
    const deps = rig();
    expect(dataStart(deps.db)).toBeNull();
    setClockForTests(() => phx('2026-11-03', '09:00').getTime());
    recordInbound(deps.db, { channel: 'sms', address: '+16025550101', body: 'hello' });
    setClockForTests(() => phx('2026-11-05', '09:00').getTime());
    recordInbound(deps.db, { channel: 'sms', address: '+16025550102', body: 'hello' });
    expect(dataStart(deps.db)).toBe('2026-11-03T16:00:00.000Z');

    const now = phx('2026-11-10', '10:00');
    const r = makeRange('2026-11-04', '2026-11-10');
    const first = episodesIn(deps, r, now);
    expect(first).toHaveLength(1);
    // the same Range object: the same array, read once; a Range of its own reads again
    expect(episodesIn(deps, r, now)).toBe(first);
    expect(episodesIn(deps, makeRange('2026-11-04', '2026-11-10'), now)).not.toBe(first);
    expect(funnelIn(deps, r)).toBe(funnelIn(deps, r));
    // the funnel covers the range's own days: 7 days is a window of 6 back from today
    expect(funnelIn(deps, r).days).toBe(6);
    expect(funnelIn(deps, makeRange('2026-08-13', '2026-11-10')).days).toBe(89);
  });

  it('open days after the submission day, through the decision day', () => {
    const p = getPracticeProfile(rig().db);
    // Fri 2026-11-06 to Tue 2026-11-10: Monday and Tuesday
    expect(openDaysAfter('2026-11-06', '2026-11-10', p)).toBe(2);
    // the same day, or a decision before the submission: none
    expect(openDaysAfter('2026-11-09', '2026-11-09', p)).toBe(0);
    expect(openDaysAfter('2026-11-10', '2026-11-09', p)).toBe(0);
    // a week: Wed, Thu, Fri, Mon, Tue
    expect(openDaysAfter('2026-11-03', '2026-11-10', p)).toBe(5);
    // a weekend holds no open day: Friday to Sunday is none, to Monday is one
    expect(openDaysAfter('2026-11-06', '2026-11-08', p)).toBe(0);
    expect(openDaysAfter('2026-11-06', '2026-11-09', p)).toBe(1);
    // submitted on a Saturday, decided on the Monday: that Monday is the first open day after it
    expect(openDaysAfter('2026-11-07', '2026-11-09', p)).toBe(1);
  });
});
