// The one-click actions of the checks (FD-54), one per line: a later check adds its own. Merged with git's union driver.

import { approveAction, declineAction } from './approvals.js';
import { markVerified, recheck, selfPay } from './eligibility.js';
import { cancelRecords, markSent } from './records.js';
import { markSigned } from './unsignedNotes.js';
import type { ExceptionActionDef } from './types.js';

export const EXCEPTION_ACTIONS: readonly ExceptionActionDef[] = [
  markVerified,
  recheck,
  selfPay,
  markSent,
  cancelRecords,
  markSigned,
  approveAction,
  declineAction,
];
