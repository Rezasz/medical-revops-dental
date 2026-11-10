import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { addBusinessDays, addBusinessMinutes, businessMinutesBetween, isOpenAt, nextOpenAt } from './hours.js';
import { DEFAULT_PRACTICE_PROFILE } from './profile.js';

const profile: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-26'] };
const at = (date: string, time: string) => zonedInstant(date, time, PRACTICE_TIME_ZONE);

describe('opening hours', () => {
  it('open inside hours on a weekday', () => {
    const tue = at('2026-11-10', '09:00');
    expect(isOpenAt(tue, profile)).toBe(true);
    expect(nextOpenAt(tue, profile)).toEqual(tue);
  });

  it('Friday after closing waits for Monday', () => {
    const fri = at('2026-11-13', '16:31');
    expect(isOpenAt(fri, profile)).toBe(false);
    expect(nextOpenAt(fri, profile)).toEqual(at('2026-11-16', '07:30'));
  });

  it('weekends are closed', () => {
    const sat = at('2026-11-14', '10:00');
    expect(isOpenAt(sat, profile)).toBe(false);
    expect(nextOpenAt(sat, profile)).toEqual(at('2026-11-16', '07:30'));
    expect(isOpenAt(at('2026-11-15', '10:00'), profile)).toBe(false);
  });

  it('a holiday is closed', () => {
    const thanksgiving = at('2026-11-26', '10:00');
    expect(isOpenAt(thanksgiving, profile)).toBe(false);
    expect(nextOpenAt(thanksgiving, profile)).toEqual(at('2026-11-27', '07:30'));
  });

  it('opening is inclusive, closing exclusive', () => {
    expect(isOpenAt(at('2026-11-10', '07:30'), profile)).toBe(true);
    expect(isOpenAt(at('2026-11-10', '07:29'), profile)).toBe(false);
    expect(isOpenAt(at('2026-11-10', '16:29'), profile)).toBe(true);
    expect(isOpenAt(at('2026-11-10', '16:30'), profile)).toBe(false);
  });

  it('before opening waits for the same day', () => {
    expect(nextOpenAt(at('2026-11-10', '06:00'), profile)).toEqual(at('2026-11-10', '07:30'));
  });

  it('reads the day in the practice zone, not UTC', () => {
    // 2026-11-11T02:00Z is Tue 19:00 in Phoenix: closed, next open is Wed 07:30 Phoenix.
    const lateTue = new Date('2026-11-11T02:00:00Z');
    expect(isOpenAt(lateTue, profile)).toBe(false);
    expect(nextOpenAt(lateTue, profile)).toEqual(at('2026-11-11', '07:30'));
  });

  it('a practice that never opens throws instead of looping', () => {
    const closed: PracticeProfile = {
      ...profile,
      hours: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
    };
    expect(() => nextOpenAt(at('2026-11-10', '09:00'), closed)).toThrow();
  });
});

// Mon–Fri 08:00–17:00, Sat 09:00–13:00, Sunday closed, Thursday 2026-11-26 a holiday.
const bizProfile: PracticeProfile = {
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

describe('business time', () => {
  it('business minutes skip nights, Sundays and holidays', () => {
    // Friday 2026-11-13, Saturday 14th, Monday 16th
    expect(addBusinessMinutes(at('2026-11-13', '16:50'), 15, bizProfile)).toEqual(at('2026-11-14', '09:05'));
    expect(addBusinessMinutes(at('2026-11-14', '12:55'), 15, bizProfile)).toEqual(at('2026-11-16', '08:10'));
    // the day before the Thursday holiday: Wednesday evening lands on Friday morning
    expect(addBusinessMinutes(at('2026-11-25', '16:50'), 15, bizProfile)).toEqual(at('2026-11-27', '08:05'));
    // inside one open day nothing is skipped, and the day's last minute is the due itself
    expect(addBusinessMinutes(at('2026-11-16', '08:00'), 0, bizProfile)).toEqual(at('2026-11-16', '08:00'));
    expect(addBusinessMinutes(at('2026-11-16', '08:00'), 540, bizProfile)).toEqual(at('2026-11-16', '17:00'));
    expect(addBusinessMinutes(at('2026-11-16', '08:00'), 541, bizProfile)).toEqual(at('2026-11-17', '08:01'));
    // the longest target (10080 minutes) is a whole number of open minutes after the start
    const start = at('2026-11-16', '08:00');
    const end = addBusinessMinutes(start, 10_080, bizProfile);
    expect(businessMinutesBetween(start, end, bizProfile)).toBe(10_080);
    expect(isOpenAt(new Date(end.getTime() - 60_000), bizProfile)).toBe(true);
  });

  it('a start while closed counts from the next opening', () => {
    expect(addBusinessMinutes(at('2026-11-14', '14:00'), 30, bizProfile)).toEqual(at('2026-11-16', '08:30')); // Saturday afternoon
    expect(addBusinessMinutes(at('2026-11-15', '11:00'), 1, bizProfile)).toEqual(at('2026-11-16', '08:01')); // Sunday
    expect(addBusinessMinutes(at('2026-11-10', '06:00'), 15, bizProfile)).toEqual(at('2026-11-10', '08:15')); // before opening
    expect(addBusinessMinutes(at('2026-11-26', '10:00'), 10, bizProfile)).toEqual(at('2026-11-27', '08:10')); // holiday
    expect(addBusinessMinutes(at('2026-11-14', '14:00'), 0, bizProfile)).toEqual(at('2026-11-16', '08:00'));
  });

  it('minutes between two times count only open minutes', () => {
    expect(businessMinutesBetween(at('2026-11-13', '16:50'), at('2026-11-14', '09:05'), bizProfile)).toBe(15);
    expect(businessMinutesBetween(at('2026-11-13', '17:00'), at('2026-11-14', '09:00'), bizProfile)).toBe(0); // Friday night
    expect(businessMinutesBetween(at('2026-11-14', '13:00'), at('2026-11-16', '08:00'), bizProfile)).toBe(0); // Saturday afternoon and Sunday
    expect(businessMinutesBetween(at('2026-11-13', '08:00'), at('2026-11-16', '08:00'), bizProfile)).toBe(540 + 240);
    expect(businessMinutesBetween(at('2026-11-25', '16:50'), at('2026-11-27', '08:05'), bizProfile)).toBe(15);
    expect(businessMinutesBetween(at('2026-11-16', '08:00'), at('2026-11-17', '08:00'), bizProfile)).toBe(540);
    // [from, to): the end instant itself is not counted, and a reversed or empty span is zero
    expect(businessMinutesBetween(at('2026-11-16', '09:00'), at('2026-11-16', '09:00'), bizProfile)).toBe(0);
    expect(businessMinutesBetween(at('2026-11-16', '10:00'), at('2026-11-16', '09:00'), bizProfile)).toBe(0);
    expect(businessMinutesBetween(at('2026-11-16', '09:00'), at('2026-11-16', '09:01'), bizProfile)).toBe(1);
  });

  it('a business day later lands on the same wall time on the next open day', () => {
    expect(addBusinessDays(at('2026-11-10', '10:30'), 1, bizProfile)).toEqual(at('2026-11-11', '10:30'));
    expect(addBusinessDays(at('2026-11-13', '10:30'), 1, bizProfile)).toEqual(at('2026-11-14', '10:30')); // Saturday is open
    expect(addBusinessDays(at('2026-11-14', '10:30'), 1, bizProfile)).toEqual(at('2026-11-16', '10:30')); // Sunday is not
    expect(addBusinessDays(at('2026-11-15', '10:00'), 1, bizProfile)).toEqual(at('2026-11-16', '10:00')); // from a closed day
    expect(addBusinessDays(at('2026-11-25', '10:30'), 1, bizProfile)).toEqual(at('2026-11-27', '10:30')); // the holiday is skipped
    expect(addBusinessDays(at('2026-11-16', '10:00'), 2, bizProfile)).toEqual(at('2026-11-18', '10:00'));
    expect(addBusinessDays(at('2026-11-16', '10:00'), 0, bizProfile)).toEqual(at('2026-11-16', '10:00'));
    // clamped into the target day's hours: Friday 16:00 reaches Saturday after it closed, Monday 07:00 Tuesday before it opens
    expect(addBusinessDays(at('2026-11-13', '16:00'), 1, bizProfile)).toEqual(at('2026-11-14', '13:00'));
    expect(addBusinessDays(at('2026-11-16', '07:00'), 1, bizProfile)).toEqual(at('2026-11-17', '08:00'));
    // seconds survive the move
    const withSeconds = new Date(at('2026-11-10', '10:30').getTime() + 42_000);
    expect(addBusinessDays(withSeconds, 1, bizProfile)).toEqual(new Date(at('2026-11-11', '10:30').getTime() + 42_000));
  });
});
