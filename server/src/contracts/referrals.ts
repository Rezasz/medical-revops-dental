// Referrals (FD-56, spec §6.5 pattern 3 "Referral", §6.12): a staff member starts a referral from the patient's page, a
// person picks the specialist and sends it, and the app follows it. A referral never goes out without a person.

import type { ReferralUrgency, Specialty } from '../integrations/contracts/referral.js';
import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';

export type { ReferralUrgency, Specialty };

/** `unknown`: the network's answer to the send was lost, so a person checks before sending again. */
export type ReferralState = 'draft' | 'submitting' | 'sent' | 'received' | 'scheduled' | 'completed' | 'declined' | 'cancelled' | 'unknown';

export interface ReferralView {
  /** `ref:` and 12 hex characters */
  ref: string;
  /** the latest item */
  conversation_id: number | null;
  specialty: Specialty;
  urgency: ReferralUrgency;
  state: ReferralState;
  specialist: { id: string; name: string; practice: string } | null;
  sent_at: IsoTime | null;
  appointment_date: LocalDate | null;
  updated_at: IsoTime;
}

export interface ReferralsApi {
  /** newest first */
  'GET /api/referrals': { query: { patient_id: string }; res: { referrals: ReferralView[] } };
  'POST /api/referrals': {
    body: { patient_id: string; specialty: Specialty; urgency: ReferralUrgency; reason?: string };
    res: { referral: ReferralView };
  };
}

export const REFERRALS_ROUTES = ['GET /api/referrals', 'POST /api/referrals'] as const satisfies readonly (keyof ReferralsApi)[];

export const SPECIALTY_LABELS: Record<Specialty, string> = {
  endodontics: 'Endodontics (root canals)',
  oral_surgery: 'Oral surgery (extractions, implants)',
  periodontics: 'Periodontics (gums)',
  orthodontics: 'Orthodontics (braces)',
  pediatric: 'Pediatric dentistry (children)',
  prosthodontics: 'Prosthodontics (crowns, dentures)',
};
