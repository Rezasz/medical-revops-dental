// When an exception is due (spec §11: "exceptions 1 business day or visit time − 24 h"). Pure: every time is handed in.

import type { PracticeProfile } from '../contracts.js';
import { addBusinessDays, addBusinessMinutes } from '../practice/hours.js';

const DAY_MS = 86_400_000;
/** A failure found just before closing still gives the team this long, so the promise is never made already broken. */
const FLOOR_BUSINESS_MINUTES = 30;

/**
 * The earlier of one business day on and the visit's start − 24 h, and never sooner than 30 business minutes from `now`.
 * A failure with no visit (a deadline-less check) is due one business day on.
 */
export function exceptionDue(now: Date, visitStart: Date | null, p: PracticeProfile): Date {
  let due = addBusinessDays(now, 1, p);
  if (visitStart !== null) {
    const eve = new Date(visitStart.getTime() - DAY_MS);
    if (eve.getTime() < due.getTime()) due = eve;
  }
  const floor = addBusinessMinutes(now, FLOOR_BUSINESS_MINUTES, p);
  return due.getTime() < floor.getTime() ? floor : due;
}
