// The code-defined checks (FD-54), one per line: FD-55, FD-56, FD-57 and FD-60 add theirs. Merged with git's union driver.

import { ahcccsCheck } from './ahcccs.js';
import { contentApprovalCheck, reviewReplyApprovalCheck } from './approvals.js';
import { eligibilityCheck } from './eligibility.js';
import { recordsCheck } from './records.js';
import { referralCheck } from './referrals.js';
import { unsignedNotesCheck } from './unsignedNotes.js';
import { vaCheck } from './va.js';
import type { ExceptionCheck } from './types.js';
import { proposalsCheck } from '../ask/proposals/check.js';

export const EXCEPTION_CHECKS: readonly ExceptionCheck[] = [
  // Order does not matter: the engine's settingsOf returns its input unchanged (FD-51).
  contentApprovalCheck,
  reviewReplyApprovalCheck,
  eligibilityCheck,
  recordsCheck,
  unsignedNotesCheck,
  referralCheck,
  vaCheck,
  ahcccsCheck,
  proposalsCheck,
];
