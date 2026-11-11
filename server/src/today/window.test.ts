import { describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { lastClosing, officeState } from './window.js';

// Mon–Fri 07:30–16:30, Saturday 08:00–12:00, Sunday closed; Thursday 2026-11-26 is a holiday.
const profile: PracticeProfile = {
  ...DEFAULT_PRACTICE_PROFILE,
  hours: { ...DEFAULT_PRACTICE_PROFILE.hours, sat: { open: '08:00', close: '12:00' } },
  holidays: ['2026-11-26'],
};
const weekdaysOnly: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, holidays: ['2026-11-26'] };

/** An instant on the Phoenix wall clock. */
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();

describe('the window and the office line', () => {
  it('the window starts at the last closing — overnight, over a weekend, after a holiday, and this evening once closed', () => {
    // Overnight: Wednesday morning, before and after opening, looks back to Tuesday's closing.
    expect(lastClosing(phx('2026-11-11', '06:00'), weekdaysOnly).toISOString()).toBe(iso('2026-11-10', '16:30'));
    expect(lastClosing(phx('2026-11-11', '09:15'), weekdaysOnly).toISOString()).toBe(iso('2026-11-10', '16:30'));
    // Over a weekend: Monday (and Saturday, Sunday) look back to Friday's closing; with Saturday hours, to Saturday's.
    expect(lastClosing(phx('2026-11-16', '08:00'), weekdaysOnly).toISOString()).toBe(iso('2026-11-13', '16:30'));
    expect(lastClosing(phx('2026-11-15', '12:00'), weekdaysOnly).toISOString()).toBe(iso('2026-11-13', '16:30'));
    expect(lastClosing(phx('2026-11-16', '08:00'), profile).toISOString()).toBe(iso('2026-11-14', '12:00'));
    // After a holiday: Friday after Thanksgiving looks back to Wednesday's closing.
    expect(lastClosing(phx('2026-11-27', '10:00'), weekdaysOnly).toISOString()).toBe(iso('2026-11-25', '16:30'));
    expect(lastClosing(phx('2026-11-26', '10:00'), weekdaysOnly).toISOString()).toBe(iso('2026-11-25', '16:30'));
    // This evening once closed: today's own closing, from the closing minute itself (closing is exclusive).
    expect(lastClosing(phx('2026-11-10', '16:30'), weekdaysOnly).toISOString()).toBe(iso('2026-11-10', '16:30'));
    expect(lastClosing(phx('2026-11-10', '21:45'), weekdaysOnly).toISOString()).toBe(iso('2026-11-10', '16:30'));
    // One minute before closing it is still yesterday's.
    expect(lastClosing(phx('2026-11-10', '16:29'), weekdaysOnly).toISOString()).toBe(iso('2026-11-09', '16:30'));
    // A profile that never opens has no closing to look back to.
    const never: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, hours: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } };
    expect(() => lastClosing(phx('2026-11-10', '10:00'), never)).toThrow();
  });

  it('the office line before opening, while open and when closed', () => {
    // Before opening on an open day: it opens later today.
    expect(officeState(phx('2026-11-10', '06:45'), weekdaysOnly)).toEqual({ state: 'before_open', opens_at: iso('2026-11-10', '07:30'), closes_at: null });
    // Open: from the opening minute, until today's closing.
    expect(officeState(phx('2026-11-10', '07:30'), weekdaysOnly)).toEqual({ state: 'open', opens_at: null, closes_at: iso('2026-11-10', '16:30') });
    expect(officeState(phx('2026-11-10', '16:29'), weekdaysOnly)).toEqual({ state: 'open', opens_at: null, closes_at: iso('2026-11-10', '16:30') });
    // Closed this evening: the next opening is tomorrow's.
    expect(officeState(phx('2026-11-10', '16:30'), weekdaysOnly)).toEqual({ state: 'closed', opens_at: iso('2026-11-11', '07:30'), closes_at: null });
    // Friday evening and Saturday: Monday's opening.
    expect(officeState(phx('2026-11-13', '18:00'), weekdaysOnly)).toEqual({ state: 'closed', opens_at: iso('2026-11-16', '07:30'), closes_at: null });
    expect(officeState(phx('2026-11-14', '06:00'), weekdaysOnly)).toEqual({ state: 'closed', opens_at: iso('2026-11-16', '07:30'), closes_at: null });
    // A holiday morning is closed, not before opening: the next opening is Friday's.
    expect(officeState(phx('2026-11-26', '06:00'), weekdaysOnly)).toEqual({ state: 'closed', opens_at: iso('2026-11-27', '07:30'), closes_at: null });
  });
});
