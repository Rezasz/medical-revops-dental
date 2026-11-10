import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { isOpenAt, nextOpenAt } from './hours.js';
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
