// Treatment follow-up with reasons (FD-49, spec §6.5, §6.6 "Treatment reasons"): why a patient has not scheduled the
// treatment, what happens next for each reason, and the acceptance funnel. Any signed-in user reads and records: front
// desk staff note what a patient said at the desk. Nothing here messages the patient.

import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';

/** `no_response` is never written: the funnel derives it from a run that ended `exhausted` with no reason row. */
export type TreatmentReason = 'cost' | 'fear' | 'timing' | 'insurance' | 'spouse' | 'wait' | 'second_opinion' | 'no_response';
/** The reasons a person or the assistant can record. */
export type RecordedTreatmentReason = Exclude<TreatmentReason, 'no_response'>;

/**
 * Each reason with its label and next action, in the order the list is shown. `needs_date` reasons take a follow-up
 * date at most `max_days` ahead (family 90, waiting 365); the run waits for it.
 */
export const TREATMENT_REASONS: readonly { key: TreatmentReason; label: string; next: string; needs_date: boolean; max_days: number | null }[] = [
  { key: 'cost', label: 'Cost', next: 'Billing task; the run ends handed off', needs_date: false, max_days: null },
  { key: 'fear', label: 'Fear or anxiety', next: 'Clinical task; the patient gets a reassuring text; the run continues', needs_date: false, max_days: null },
  { key: 'timing', label: 'Timing', next: 'The run continues; the assistant offers times', needs_date: false, max_days: null },
  { key: 'insurance', label: 'Insurance', next: 'Billing task to check benefits; the run ends handed off', needs_date: false, max_days: null },
  { key: 'spouse', label: 'Needs to talk to family', next: 'The next step waits until the date they gave', needs_date: true, max_days: 90 },
  { key: 'wait', label: 'Wants to wait', next: 'The next step waits until the date they gave', needs_date: true, max_days: 365 },
  { key: 'second_opinion', label: 'Second opinion', next: 'Front Office task; the run ends handed off', needs_date: false, max_days: null },
  { key: 'no_response', label: 'No response', next: 'Counted when the run ends with no reply and no reason', needs_date: false, max_days: null },
];

/** A patient waiting on a reason: an active treatment run, with the latest reason recorded for its plan. */
export interface TreatmentOpenItem {
  /** the plan's active run; null when staff recorded a reason for a plan that has none */
  run_id: number | null;
  patient_id: string;
  name: string | null;
  plan_id: string;
  priority: 'A' | 'B' | 'C';
  /** the run's next step: its label, else "Day N" */
  step_label: string | null;
  reason: TreatmentReason | null;
  reason_at: IsoTime | null;
  follow_up_on: LocalDate | null;
}

export interface TreatmentFunnel {
  days: number;
  priority: 'A' | 'B' | 'C' | null;
  stages: { key: 'presented' | 'contacted' | 'replied' | 'reason' | 'scheduled' | 'completed'; count: number }[];
  /** each plan's latest reason (and `no_response`); a reason nobody gave is left out */
  reasons: Partial<Record<TreatmentReason, number>>;
}

export interface TreatmentApi {
  /** `days` 30, 90 (default) or 180; `priority` A, B or C; anything else is 400 `invalid_request` */
  'GET /api/treatment/funnel': { query: { days?: string; priority?: string }; res: { funnel: TreatmentFunnel } };
  /** active treatment runs, at most 50, best priority first and then soonest due */
  'GET /api/treatment/open': { res: { items: TreatmentOpenItem[] } };
  /** 404 `no_plan` for a plan that is not the patient's; 400 `invalid_request` names `follow_up_on` for a missing or out-of-range date */
  'POST /api/treatment/reasons': {
    body: { patient_id: string; plan_id: string; reason: RecordedTreatmentReason; follow_up_on?: LocalDate };
    res: { item: TreatmentOpenItem };
  };
}

export const TREATMENT_ROUTES = [
  'GET /api/treatment/funnel',
  'GET /api/treatment/open',
  'POST /api/treatment/reasons',
] as const satisfies readonly (keyof TreatmentApi)[];
