// The report kinds (FD-51), one per line: FD-52 adds its three. Each kind's key is its workflow's key. Merged with git's
// union driver.

import { huddleReport } from './huddle.js';
import type { ReportKind } from './types.js';

export const REPORT_KINDS: readonly ReportKind[] = [
  huddleReport,
];
