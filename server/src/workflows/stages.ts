// Which stage of the patient's journey each workflow sits on (FD-104, spec §6.5 "Lifecycle map"). One key a line, merged
// with git's union driver: a task that adds a seed adds its key here and must choose. `null` means off the journey, and
// the workflow is not drawn on the map. A copy of a workflow has a new key and takes its stage from its kind.

import type { CadenceKind, LifecycleStage } from '../contracts.js';

export const STAGE_OF_WORKFLOW: Readonly<Record<string, LifecycleStage | null>> = {
  eligibility: 'pre_visit',
  prior_auth_ahcccs: 'pre_visit',
  va_authorization: 'pre_visit',
  morning_huddle: 'appointment',
  no_show_followup: 'appointment',
  records_requests: 'post_visit',
  unsigned_notes: 'post_visit',
  treatment_followup: 'treatment',
  treatment_list: 'treatment',
  referrals: 'treatment',
  recall: 'recall',
  reactivation: 'reactivation',
  review_requests: 'review',
  review_reply_approval: 'review',
  balance_reminders: 'ar',
  ar_aging: 'ar',
  // A lead is not yet a patient; the others are about the practice's own work, not a patient's journey.
  speed_to_lead_followup: null,
  content_approval: null,
  weekly_summary: null,
  assistant_proposals: null,
};

/** A copy's stage, by what the cadence is about. Every kind must choose. */
export const STAGE_OF_KIND: Readonly<Record<CadenceKind, LifecycleStage | null>> = {
  recall: 'recall',
  reactivation: 'reactivation',
  no_show: 'appointment',
  treatment: 'treatment',
  review: 'review',
  balance: 'ar',
  speed_to_lead: null,
};
