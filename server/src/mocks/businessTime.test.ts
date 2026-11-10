import { describe, expect, it } from 'vitest';
import { addBusinessDays, addBusinessHours, isBusinessTime, nextBusinessStart } from './businessTime.js';

const TZ = 'America/Phoenix';
/** Practice time (UTC-7 all year) as an instant; 2026-11-10 is a Tuesday, 11-13 a Friday, 11-14 a Saturday. */
const at = (date: string, time: string): Date => new Date(`${date}T${time}:00-07:00`);
const show = (d: Date): string => {
  const local = new Date(d.getTime() - 7 * 3_600_000).toISOString();
  return `${local.slice(0, 10)} ${local.slice(11, 16)}`;
};

describe('business hours and days skip nights and weekends in Phoenix', () => {
  it('knows open time: Monday to Friday, 08:00 up to but not including 17:00', () => {
    expect(isBusinessTime(at('2026-11-10', '10:00'), TZ)).toBe(true);
    expect(isBusinessTime(at('2026-11-10', '08:00'), TZ)).toBe(true);
    expect(isBusinessTime(at('2026-11-10', '16:59'), TZ)).toBe(true);
    expect(isBusinessTime(at('2026-11-10', '07:59'), TZ)).toBe(false);
    expect(isBusinessTime(at('2026-11-10', '17:00'), TZ)).toBe(false);
    expect(isBusinessTime(at('2026-11-14', '10:00'), TZ)).toBe(false); // Saturday
    expect(isBusinessTime(at('2026-11-15', '10:00'), TZ)).toBe(false); // Sunday
  });

  it('reads the wall clock of the zone it is given', () => {
    // 10:00 in Phoenix is 12:00 in New York (UTC-5 in November); 16:30 is 18:30 there, after closing.
    expect(isBusinessTime(at('2026-11-10', '10:00'), 'America/New_York')).toBe(true);
    expect(isBusinessTime(at('2026-11-10', '16:30'), 'America/New_York')).toBe(false);
    expect(isBusinessTime(at('2026-11-10', '16:30'), TZ)).toBe(true);
  });

  it('moves a time outside open hours to the next opening', () => {
    expect(show(nextBusinessStart(at('2026-11-10', '10:00'), TZ))).toBe('2026-11-10 10:00'); // already open
    expect(show(nextBusinessStart(at('2026-11-10', '06:00'), TZ))).toBe('2026-11-10 08:00');
    expect(show(nextBusinessStart(at('2026-11-10', '18:00'), TZ))).toBe('2026-11-11 08:00');
    expect(show(nextBusinessStart(at('2026-11-13', '17:30'), TZ))).toBe('2026-11-16 08:00'); // Friday night
    expect(show(nextBusinessStart(at('2026-11-14', '12:00'), TZ))).toBe('2026-11-16 08:00'); // Saturday
    expect(show(nextBusinessStart(at('2026-11-15', '12:00'), TZ))).toBe('2026-11-16 08:00'); // Sunday
  });

  it('adds business hours across nights and weekends', () => {
    expect(show(addBusinessHours(at('2026-11-10', '10:00'), 1, TZ))).toBe('2026-11-10 11:00');
    expect(show(addBusinessHours(at('2026-11-10', '16:30'), 1, TZ))).toBe('2026-11-11 08:30'); // half an hour left today
    expect(show(addBusinessHours(at('2026-11-13', '16:00'), 2, TZ))).toBe('2026-11-16 09:00'); // over the weekend
    expect(show(addBusinessHours(at('2026-11-14', '09:00'), 1, TZ))).toBe('2026-11-16 09:00'); // starts on a Saturday
    expect(show(addBusinessHours(at('2026-11-10', '07:00'), 1, TZ))).toBe('2026-11-10 09:00'); // starts before opening
    expect(show(addBusinessHours(at('2026-11-10', '08:00'), 10, TZ))).toBe('2026-11-11 09:00'); // nine open hours a day
    expect(show(addBusinessHours(at('2026-11-10', '10:00'), 0, TZ))).toBe('2026-11-10 10:00');
  });

  it('adds business days, keeping the time of day and skipping weekends', () => {
    expect(show(addBusinessDays(at('2026-11-10', '10:00'), 1, TZ))).toBe('2026-11-11 10:00');
    expect(show(addBusinessDays(at('2026-11-13', '10:00'), 1, TZ))).toBe('2026-11-16 10:00');
    expect(show(addBusinessDays(at('2026-11-13', '10:00'), 2, TZ))).toBe('2026-11-17 10:00'); // Friday + 2 = Tuesday
    expect(show(addBusinessDays(at('2026-11-10', '10:00'), 5, TZ))).toBe('2026-11-17 10:00');
    // outside open hours the count starts at the next opening
    expect(show(addBusinessDays(at('2026-11-13', '18:00'), 1, TZ))).toBe('2026-11-17 08:00');
    expect(show(addBusinessDays(at('2026-11-14', '12:00'), 1, TZ))).toBe('2026-11-17 08:00');
    expect(show(addBusinessDays(at('2026-11-14', '12:00'), 0, TZ))).toBe('2026-11-16 08:00');
  });
});
