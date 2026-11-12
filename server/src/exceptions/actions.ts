// The one-click actions of the checks (FD-54), one per line: a later check adds its own. Merged with git's union driver.

import { ahcccsClose, ahcccsDraftNarrative, ahcccsMarkSubmitted, ahcccsRecheck, ahcccsSubmit } from './ahcccs.js';
import { approveAction, declineAction } from './approvals.js';
import { markVerified, recheck, selfPay } from './eligibility.js';
import { cancelRecords, markSent } from './records.js';
import { referralCancel, referralChooseSpecialist, referralRecheck, referralSend } from './referrals.js';
import { markSigned } from './unsignedNotes.js';
import { vaConfirmedByPhone, vaRecheck, vaSubmitRecord } from './va.js';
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
  referralChooseSpecialist,
  referralSend,
  referralCancel,
  referralRecheck,
  vaRecheck,
  vaConfirmedByPhone,
  vaSubmitRecord,
  ahcccsSubmit,
  ahcccsMarkSubmitted,
  ahcccsDraftNarrative,
  ahcccsClose,
  ahcccsRecheck,
];
