import { PRACTICE_TIME_ZONE, type PracticeProfile, type TodayResponse } from '../contracts.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';
import { isOpenAt, nextOpenAt } from '../practice/hours.js';

// Today's window and office line (plan FD-35): pure, read on the practice's wall clock in PRACTICE_TIME_ZONE.

// A year of closed days is a profile that never opens; more than that is an error, not a loop (as practice/hours.ts).
const SEARCH_DAYS = 400;

/** A date's opening and closing instants, or null on a holiday or a day without hours. */
function dayOf(date: LocalDate, p: PracticeProfile): { open: Date; close: Date } | null {
  if (p.holidays.includes(date)) return null;
  const hours = p.hours[weekdayOf(date)];
  if (!hours) return null;
  return { open: zonedInstant(date, hours.open, PRACTICE_TIME_ZONE), close: zonedInstant(date, hours.close, PRACTICE_TIME_ZONE) };
}

/**
 * The latest closing at or before `at`: while open, the previous open day's; while closed, the one that began this
 * closed spell. Holidays and closed weekdays are skipped. Throws when there is none in 400 days.
 */
export function lastClosing(at: Date, p: PracticeProfile): Date {
  const today = localParts(at, PRACTICE_TIME_ZONE).date;
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const day = dayOf(addDays(today, -i), p);
    if (day && day.close.getTime() <= at.getTime()) return day.close;
  }
  throw new Error('the practice never closed');
}

/** Before opening (today opens later), open (until today's closing), or closed (until the next opening). */
export function officeState(at: Date, p: PracticeProfile): TodayResponse['office'] {
  const day = dayOf(localParts(at, PRACTICE_TIME_ZONE).date, p);
  if (day && at.getTime() < day.open.getTime()) return { state: 'before_open', opens_at: day.open.toISOString(), closes_at: null };
  if (isOpenAt(at, p) && day) return { state: 'open', opens_at: null, closes_at: day.close.toISOString() };
  return { state: 'closed', opens_at: nextOpenAt(at, p).toISOString(), closes_at: null };
}
