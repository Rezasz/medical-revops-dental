// Which visit types may be booked online (FD-69, D7): pure. A cleaning, a new-patient exam, a consult and an
// emergency; every other type needs a treatment plan first and cannot be switched on (FD-28's validator refuses it).

import { ONLINE_BOOKABLE, type OnlineBookable } from '../contracts/booking.js';
import type { AppointmentType } from '../integrations/contracts/pms.js';

export { ONLINE_BOOKABLE };

export const NEEDS_PLAN_FIRST = [
  'perio_maint',
  'crown_prep',
  'crown_seat',
  'implant_crown',
  'bridge',
  'denture',
  'filling',
  'root_canal',
  'extraction',
] as const satisfies readonly AppointmentType[];

const BOOKABLE: ReadonlySet<string> = new Set(ONLINE_BOOKABLE);

export function isOnlineBookable(type: string): type is OnlineBookable {
  return BOOKABLE.has(type);
}
