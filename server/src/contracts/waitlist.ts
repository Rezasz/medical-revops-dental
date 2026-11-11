// Waitlist and cancellation fill (spec §6.7 "Waitlist", "Cancellation fill"; plan FD-31): a time freed in Dentrix is
// offered by text to the best-matching waitlist patients, and the first YES books it. No routes of its own yet: FD-35's
// Today tile reads listOpenFills, FD-60 starts open-time fills with startFill.

import type { AppointmentType } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';

/** Settings key `waitlist_fill`; the default when unset or invalid. */
export interface FillSettings {
  /** 3 */
  offers_per_round: number;
  /** 2 */
  max_rounds: number;
  /** 60: an offer expires this long after it was sent, or `min_lead_minutes` before the slot, whichever is earlier */
  offer_minutes: number;
  /** 60: a time starting sooner than this is never offered */
  min_lead_minutes: number;
}

export type FillState = 'offering' | 'filled' | 'unfilled';
export type OfferState = 'sent' | 'accepted' | 'declined' | 'taken' | 'expired' | 'blocked' | 'failed';

export interface FillView {
  id: number;
  ref: string;
  appointment_id: string | null;
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  provider_id: string;
  type: AppointmentType;
  state: FillState;
  reason: string | null;
  offers: { patient_id: string; rank: number; state: OfferState }[];
}

export interface WaitlistApi {}

export const WAITLIST_ROUTES = [] as const satisfies readonly (keyof WaitlistApi)[];
