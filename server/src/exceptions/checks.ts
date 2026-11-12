// The code-defined checks (FD-54), one per line: FD-55, FD-56, FD-57 and FD-60 add theirs. Merged with git's union driver.

import { eligibilityCheck } from './eligibility.js';
import type { ExceptionCheck } from './types.js';

export const EXCEPTION_CHECKS: readonly ExceptionCheck[] = [
  eligibilityCheck,
];
