import { addDays, localParts, weekdayOf, zonedInstant } from '../lib/time.js';

// The outside systems' working hours: Monday to Friday, 08:00 up to (not including) 17:00 in the practice's zone. Their
// queues (an insurer's review, a specialist's scheduling desk) only move while they are open, so a Friday request waits
// for Monday. No holidays: the mocks know weekends only.

const OPEN = '08:00';
const CLOSE = '17:00';
const HOUR_MS = 3_600_000;

const isWeekend = (date: string): boolean => {
  const day = weekdayOf(date);
  return day === 'sat' || day === 'sun';
};

function nextWeekday(date: string): string {
  let next = addDays(date, 1);
  while (isWeekend(next)) next = addDays(next, 1);
  return next;
}

/** True from 08:00 to 16:59 on a weekday, by the wall clock of `tz`. */
export function isBusinessTime(at: Date, tz: string): boolean {
  const { date } = localParts(at, tz);
  return !isWeekend(date) && at >= zonedInstant(date, OPEN, tz) && at < zonedInstant(date, CLOSE, tz);
}

/** `at` itself when the desk is open, else the next opening. */
export function nextBusinessStart(at: Date, tz: string): Date {
  const { date } = localParts(at, tz);
  if (!isWeekend(date)) {
    const open = zonedInstant(date, OPEN, tz);
    if (at < open) return open;
    if (at < zonedInstant(date, CLOSE, tz)) return at;
  }
  return zonedInstant(nextWeekday(date), OPEN, tz);
}

/** Adds working time: nights and weekends do not count. Starting outside open hours, the clock starts at the next opening. */
export function addBusinessHours(at: Date, hours: number, tz: string): Date {
  let cursor = nextBusinessStart(at, tz);
  let left = hours * HOUR_MS;
  for (;;) {
    const { date } = localParts(cursor, tz);
    const closes = zonedInstant(date, CLOSE, tz);
    const room = closes.getTime() - cursor.getTime();
    if (left <= room) return new Date(cursor.getTime() + left);
    left -= room;
    cursor = zonedInstant(nextWeekday(date), OPEN, tz);
  }
}

/**
 * Adds whole weekdays and keeps the time of day. Starting outside open hours, the count starts from the next opening,
 * so a Saturday request plus one business day is Tuesday 08:00.
 */
export function addBusinessDays(at: Date, days: number, tz: string): Date {
  const start = nextBusinessStart(at, tz);
  let { date } = localParts(start, tz);
  const sinceMidnight = start.getTime() - zonedInstant(date, '00:00', tz).getTime();
  for (let i = 0; i < days; i++) date = nextWeekday(date);
  return new Date(zonedInstant(date, '00:00', tz).getTime() + sinceMidnight);
}
