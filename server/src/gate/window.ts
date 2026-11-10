// The send window for proactive messages (spec §6.3): Mon–Fri 08:00–19:00 and Sat 09:00–13:00 on the practice's wall
// clock, never on Sundays or the profile's holidays. Pure. Unlike opening hours it is the same for every practice; the
// profile gives only the holidays. Opening is inclusive and closing exclusive: a window ending at 19:00 excludes 19:00.

import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalTime, type Weekday } from '../lib/time.js';

export const SEND_WINDOW: Readonly<Record<Weekday, { open: LocalTime; close: LocalTime } | null>> = {
  mon: { open: '08:00', close: '19:00' },
  tue: { open: '08:00', close: '19:00' },
  wed: { open: '08:00', close: '19:00' },
  thu: { open: '08:00', close: '19:00' },
  fri: { open: '08:00', close: '19:00' },
  sat: { open: '09:00', close: '13:00' },
  sun: null,
};

// A year of holidays is a profile that never sends; past that it is an error, not a loop.
const SEARCH_DAYS = 400;

export function inSendWindow(at: Date, profile: PracticeProfile): boolean {
  const { date, time, weekday } = localParts(at, PRACTICE_TIME_ZONE);
  if (profile.holidays.includes(date)) return false;
  const window = SEND_WINDOW[weekday];
  return window !== null && time >= window.open && time < window.close;
}

/** `at` itself inside the window, else the next opening. Throws when no window opens within SEARCH_DAYS. */
export function nextWindowStart(at: Date, profile: PracticeProfile): Date {
  if (inSendWindow(at, profile)) return at;
  const today = localParts(at, PRACTICE_TIME_ZONE).date;
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (profile.holidays.includes(date)) continue;
    const window = SEND_WINDOW[weekdayOf(date)];
    if (!window) continue;
    const opens = zonedInstant(date, window.open, PRACTICE_TIME_ZONE);
    if (opens.getTime() > at.getTime()) return opens;
  }
  throw new Error('the send window never opens');
}
