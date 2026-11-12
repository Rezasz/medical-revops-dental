import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';

// Pure: the span of demo time one night covers (spec section 11, Demo 2). Wall-clock reads are the caller's: `now` is
// handed in, so nothing here touches the clock.

const STEP_MS = 15 * 60_000;
// More than a year of closed days is a profile that never opens: an error, not a loop (hours.ts bounds its walk alike).
const SEARCH_DAYS = 400;
const DAWN = '07:00';

/** The day's closing hour when the practice is open on `date` (not a holiday, with hours), else null. */
function closingOn(date: LocalDate, p: PracticeProfile): string | null {
  if (p.holidays.includes(date)) return null;
  return p.hours[weekdayOf(date)]?.close ?? null;
}

/**
 * `from`: today's closing when today is an open day and `now` is before it, otherwise `now`.
 * `to`: 07:00 practice time on the first open day after `from`'s date, so a Friday evening runs to Monday and a
 * holiday is skipped.
 */
export function nightWindow(now: Date, p: PracticeProfile): { from: Date; to: Date } {
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const closing = closingOn(today, p);
  const closes = closing === null ? null : zonedInstant(today, closing, PRACTICE_TIME_ZONE);
  const from = closes !== null && now.getTime() < closes.getTime() ? closes : now;
  const startDate = localParts(from, PRACTICE_TIME_ZONE).date;
  for (let i = 1; i <= SEARCH_DAYS; i += 1) {
    const date = addDays(startDate, i);
    if (closingOn(date, p) !== null) return { from, to: zonedInstant(date, DAWN, PRACTICE_TIME_ZONE) };
  }
  throw new Error('the practice never opens');
}

/** Every 15 minutes from `from`, the last step on `to` itself. Nothing when `to` is before `from`. */
export function nightSteps(from: Date, to: Date): Date[] {
  const end = to.getTime();
  const steps: Date[] = [];
  for (let t = from.getTime(); t < end; t += STEP_MS) steps.push(new Date(t));
  if (from.getTime() <= end) steps.push(new Date(end));
  return steps;
}
