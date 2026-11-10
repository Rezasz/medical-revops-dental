import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';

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

// ───────────── business time ─────────────
// Reply-time promises count only the minutes the practice is open (spec §6.11, §11.1): nights, closed weekdays and
// holidays pause the clock.

const MINUTE_MS = 60_000;
// Ten years of days: far more than any target (10080 minutes, 10 business days), and a bound that turns a profile
// that never opens into an error instead of a loop.
const MAX_WALK_DAYS = 3660;

/** The instants a local date opens and closes, or null on a holiday or a day without hours. */
function openInterval(date: LocalDate, p: PracticeProfile): { open: number; close: number } | null {
  if (p.holidays.includes(date)) return null;
  const hours = p.hours[weekdayOf(date)];
  if (!hours) return null;
  return {
    open: zonedInstant(date, hours.open, PRACTICE_TIME_ZONE).getTime(),
    close: zonedInstant(date, hours.close, PRACTICE_TIME_ZONE).getTime(),
  };
}

/**
 * The instant `minutes` open minutes after `at`. A start while closed counts from the next opening, so zero minutes
 * while closed answers that opening. When the minutes end exactly at closing, the answer is the closing instant.
 * Throws when the profile never opens.
 */
export function addBusinessMinutes(at: Date, minutes: number, p: PracticeProfile): Date {
  if (!Number.isFinite(minutes) || minutes < 0) throw new RangeError('minutes must be a number of zero or more');
  const start = nextOpenAt(at, p).getTime();
  let remaining = minutes * MINUTE_MS;
  let date = localParts(new Date(start), PRACTICE_TIME_ZONE).date;
  for (let i = 0; i < MAX_WALK_DAYS; i += 1) {
    const day = openInterval(date, p);
    if (day) {
      const from = Math.max(start, day.open);
      const room = day.close - from;
      if (room > 0) {
        if (remaining <= room) return new Date(from + remaining);
        remaining -= room;
      }
    }
    date = addDays(date, 1);
  }
  throw new Error('the practice never opens');
}

/** Open minutes in [from, to): 0 when `to` is not after `from`. Fractional when the span has seconds. */
export function businessMinutesBetween(from: Date, to: Date, p: PracticeProfile): number {
  if (to.getTime() <= from.getTime()) return 0;
  const last = localParts(to, PRACTICE_TIME_ZONE).date;
  let total = 0;
  for (let date = localParts(from, PRACTICE_TIME_ZONE).date, i = 0; date <= last && i < MAX_WALK_DAYS; date = addDays(date, 1), i += 1) {
    const day = openInterval(date, p);
    if (!day) continue;
    const overlap = Math.min(to.getTime(), day.close) - Math.max(from.getTime(), day.open);
    if (overlap > 0) total += overlap;
  }
  return total / MINUTE_MS;
}

/**
 * The same wall time on the n-th next open day (the day itself does not count), moved into that day's hours when the
 * time falls before it opens or after it closes. Zero days answers `at`. Throws when the profile never opens.
 */
export function addBusinessDays(at: Date, days: number, p: PracticeProfile): Date {
  if (!Number.isInteger(days) || days < 0) throw new RangeError('days must be a whole number of zero or more');
  if (days === 0) return at;
  const { date: from, time } = localParts(at, PRACTICE_TIME_ZONE);
  let date = from;
  let left = days;
  for (let i = 0; i < MAX_WALK_DAYS && left > 0; i += 1) {
    date = addDays(date, 1);
    if (openInterval(date, p)) left -= 1;
  }
  const day = left === 0 ? openInterval(date, p) : null;
  if (!day) throw new Error('the practice never opens');
  // Seconds and milliseconds ride along: the wall time above is only to the minute.
  const extra = at.getTime() - zonedInstant(from, time, PRACTICE_TIME_ZONE).getTime();
  const target = zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime() + extra;
  return new Date(Math.min(Math.max(target, day.open), day.close));
}
