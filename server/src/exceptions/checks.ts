// The code-defined checks (FD-54), one per line: FD-55, FD-56, FD-57 and FD-60 add theirs. Merged with git's union driver.

import { ahcccsCheck } from './ahcccs.js';
import { contentApprovalCheck, reviewReplyApprovalCheck } from './approvals.js';
import { eligibilityCheck } from './eligibility.js';
import { recordsCheck } from './records.js';
import { referralCheck } from './referrals.js';
import { unsignedNotesCheck } from './unsignedNotes.js';
import { vaCheck } from './va.js';
import type { ExceptionCheck } from './types.js';

export const EXCEPTION_CHECKS: readonly ExceptionCheck[] = [
  // The approval queues come first: their settings are a bare { team_key }, which eligibility's schema would also take
  // (adding horizon_hours) in the engine's union until FD-51 makes the settings check key-aware.
  contentApprovalCheck,
  reviewReplyApprovalCheck,
  eligibilityCheck,
  recordsCheck,
  unsignedNotesCheck,
  referralCheck,
  vaCheck,
  ahcccsCheck,
];
