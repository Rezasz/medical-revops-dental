import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { nightSteps, nightWindow } from './nightPlan.js';

// Thursday 2026-11-26 is Thanksgiving: the practice is closed that day.
const profile: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-26'] };
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (d: Date): string => d.toISOString();
const practice = (d: Date): string => d.toLocaleString('sv-SE', { timeZone: PRACTICE_TIME_ZONE }); // 2026-11-10 16:30:00

describe('nightWindow', () => {
  it('from today\'s closing, or now when already closed, to 07:00 on the next open day, in 15-minute steps', () => {
    // Tuesday 15:00, open, before closing (16:30): the night starts at closing.
    const tuesday = nightWindow(at('2026-11-10', '15:00'), profile);
    expect([practice(tuesday.from), practice(tuesday.to)]).toEqual(['2026-11-10 16:30:00', '2026-11-11 07:00:00']);
    // Before opening on an open day is still before closing.
    expect(practice(nightWindow(at('2026-11-10', '06:10'), profile).from)).toBe('2026-11-10 16:30:00');

    // Tuesday 20:10, already closed: the night starts now.
    const late = at('2026-11-10', '20:10');
    const closed = nightWindow(late, profile);
    expect([iso(closed.from), practice(closed.to)]).toEqual([iso(late), '2026-11-11 07:00:00']);
    // Exactly at closing is closed (closing is exclusive): now, which is the closing instant anyway.
    expect(iso(nightWindow(at('2026-11-10', '16:30'), profile).from)).toBe(iso(at('2026-11-10', '16:30')));
    // Just after midnight the practice date has moved on: that day's closing is the next start.
    expect(practice(nightWindow(at('2026-11-11', '00:20'), profile).from)).toBe('2026-11-11 16:30:00');

    // 15-minute steps, the first on `from`, the last on `to`.
    const steps = nightSteps(tuesday.from, tuesday.to);
    expect(steps).toHaveLength(59); // 14.5 hours is 58 quarter hours, and the start itself
    expect(iso(steps[0]!)).toBe(iso(tuesday.from));
    expect(iso(steps[steps.length - 1]!)).toBe(iso(tuesday.to));
    expect(steps.slice(1).map((s, i) => s.getTime() - steps[i]!.getTime())).toEqual(Array<number>(58).fill(15 * 60_000));
    expect(practice(steps[1]!)).toBe('2026-11-10 16:45:00');
    expect(practice(steps[steps.length - 2]!)).toBe('2026-11-11 06:45:00');
  });

  it('Friday evening runs to Monday 07:00 and a holiday is skipped', () => {
    for (const time of ['15:00', '20:00']) {
      const friday = nightWindow(at('2026-11-13', time), profile);
      expect(practice(friday.to), `Friday ${time}`).toBe('2026-11-16 07:00:00');
    }
    // Friday before closing starts at closing; a Saturday or a Sunday starts now.
    expect(practice(nightWindow(at('2026-11-13', '15:00'), profile).from)).toBe('2026-11-13 16:30:00');
    for (const [date, to] of [['2026-11-14', '2026-11-16 07:00:00'], ['2026-11-15', '2026-11-16 07:00:00']] as const) {
      const w = nightWindow(at(date, '10:00'), profile);
      expect([iso(w.from), practice(w.to)], date).toEqual([iso(at(date, '10:00')), to]);
    }

    // Wednesday before Thanksgiving runs to Friday 07:00; on the holiday itself, from now to Friday.
    const eve = nightWindow(at('2026-11-25', '15:00'), profile);
    expect([practice(eve.from), practice(eve.to)]).toEqual(['2026-11-25 16:30:00', '2026-11-27 07:00:00']);
    const holiday = nightWindow(at('2026-11-26', '10:00'), profile);
    expect([iso(holiday.from), practice(holiday.to)]).toEqual([iso(at('2026-11-26', '10:00')), '2026-11-27 07:00:00']);
    // A holiday is not an open day even on a weekday with hours: its own evening is not "today's closing".
    expect(iso(holiday.from)).not.toBe(iso(at('2026-11-26', '16:30')));

    // A holiday on the Monday after a Friday evening: the night runs to Tuesday.
    const monday: PracticeProfile = { ...profile, holidays: ['2026-11-16'] };
    expect(practice(nightWindow(at('2026-11-13', '18:00'), monday).to)).toBe('2026-11-17 07:00:00');
  });
});

describe('nightSteps', () => {
  it('ends on `to` even when it is not on a quarter hour from `from`', () => {
    const from = at('2026-11-10', '20:10');
    const to = at('2026-11-11', '07:00');
    const steps = nightSteps(from, to);
    expect(iso(steps[0]!)).toBe(iso(from));
    expect(iso(steps[steps.length - 1]!)).toBe(iso(to));
    expect(practice(steps[steps.length - 2]!)).toBe('2026-11-11 06:55:00');
    expect(steps.length).toBe(Math.floor((to.getTime() - from.getTime()) / (15 * 60_000)) + 2);
    expect(steps.every((s, i) => i === 0 || s.getTime() > steps[i - 1]!.getTime())).toBe(true);
  });

  it('is just `to` when from is `to`, and nothing when the window is backwards', () => {
    const t = at('2026-11-11', '07:00');
    expect(nightSteps(t, t).map(iso)).toEqual([iso(t)]);
    expect(nightSteps(new Date(t.getTime() + 1), t)).toEqual([]);
  });
});
