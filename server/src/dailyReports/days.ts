// Practice-day rules shared by the report modules. A leaf: it imports nothing from `dailyReports/`, so `huddle.ts` can use
// it without reaching `live.ts` and, through it, the store and the kinds list (a static import cycle).

import type { PracticeProfile } from '../contracts.js';
import { weekdayOf, type LocalDate } from '../lib/time.js';

/** Whether the practice opens on a date: it has hours that weekday, and the date is no holiday. */
export const opensOn = (date: LocalDate, profile: PracticeProfile): boolean => profile.hours[weekdayOf(date)] !== null && !profile.holidays.includes(date);
