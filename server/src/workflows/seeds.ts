// The seeded workflows (spec §6.5): one entry per line, merged with git's union driver. Each is written once, when its
// key is absent, and never over an edit (store.ts seedWorkflows). No seed ships with FD-44.

import { HUDDLE_SEED } from '../dailyReports/seed.js';
import { AR_AGING_SEED, TREATMENT_LIST_SEED, WEEKLY_SUMMARY_SEED } from '../dailyReports/reportSeeds.js';
import { AHCCCS_SEED } from '../exceptions/ahcccs.js';
import { CONTENT_APPROVAL_SEED, REVIEW_REPLY_APPROVAL_SEED } from '../exceptions/approvals.js';
import { RECORDS_SEED } from '../exceptions/records.js';
import { REFERRALS_SEED } from '../exceptions/referrals.js';
import { LEAD_FOLLOWUP_SEED, NO_SHOW_SEED, REACTIVATION_SEED } from './seeds/growth.js';
import { BALANCE_SEED } from './seeds/balance.js';
import { ELIGIBILITY_SEED } from '../exceptions/seed.js';
import { UNSIGNED_NOTES_SEED } from '../exceptions/unsignedNotes.js';
import { VA_SEED } from '../exceptions/va.js';
import { RECALL_SEED } from './seeds/recall.js';
import { TREATMENT_SEED } from './seeds/treatment.js';
import type { WorkflowSeed } from './types.js';
import { PROPOSALS_SEED } from '../ask/proposals/check.js';
import { REVIEW_REQUESTS_SEED } from '../reputation/requests.js';

export const WORKFLOW_SEEDS: readonly WorkflowSeed[] = [
  RECALL_SEED,
  REACTIVATION_SEED,
  NO_SHOW_SEED,
  LEAD_FOLLOWUP_SEED,
  BALANCE_SEED,
  ELIGIBILITY_SEED,
  TREATMENT_SEED,
  RECORDS_SEED,
  UNSIGNED_NOTES_SEED,
  CONTENT_APPROVAL_SEED,
  REVIEW_REPLY_APPROVAL_SEED,
  HUDDLE_SEED,
  REFERRALS_SEED,
  AHCCCS_SEED,
  VA_SEED,
  TREATMENT_LIST_SEED,
  AR_AGING_SEED,
  WEEKLY_SUMMARY_SEED,
  REVIEW_REQUESTS_SEED,
  PROPOSALS_SEED,
];
