import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { addDays, localParts, weekdayOf, zonedInstant } from '../lib/time.js';

// Pure: opening hours are read on the practice's wall clock, in PRACTICE_TIME_ZONE.

// A year of closed days is a profile that never opens; more than that is an error, not a loop.
const SEARCH_DAYS = 400;

/** Opening is inclusive and closing exclusive; holidays and days without hours are closed. */
export function isOpenAt(at: Date, p: PracticeProfile): boolean {
  const { date, time, weekday } = localParts(at, PRACTICE_TIME_ZONE);
  if (p.holidays.includes(date)) return false;
  const hours = p.hours[weekday];
  return hours !== null && time >= hours.open && time < hours.close;
}

/** `at` itself when the practice is open, else the next opening. Throws when the profile never opens. */
export function nextOpenAt(at: Date, p: PracticeProfile): Date {
  if (isOpenAt(at, p)) return at;
  const today = localParts(at, PRACTICE_TIME_ZONE).date;
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (p.holidays.includes(date)) continue;
    const hours = p.hours[weekdayOf(date)];
    if (!hours) continue;
    const opens = zonedInstant(date, hours.open, PRACTICE_TIME_ZONE);
    if (opens.getTime() > at.getTime()) return opens;
  }
  throw new Error('the practice never opens');
}
