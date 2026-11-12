// The one-click actions of the checks (FD-54), one per line: a later check adds its own. Merged with git's union driver.

import { markVerified, recheck, selfPay } from './eligibility.js';
import type { ExceptionActionDef } from './types.js';

export const EXCEPTION_ACTIONS: readonly ExceptionActionDef[] = [
  markVerified,
  recheck,
  selfPay,
];
