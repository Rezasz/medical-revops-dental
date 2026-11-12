// The pattern engines (spec §6.5): one entry per line, merged with git's union driver. FD-54 adds the exception engine
// and FD-51 the report engine. Pattern 2 (triage) is the assistant's and is not stored.

import { reportEngine } from '../dailyReports/engine.js';
import { exceptionEngine } from '../exceptions/engine.js';
import { cadenceEngine } from './cadence.js';
import type { PatternEngine } from './types.js';

export const PATTERN_ENGINES: readonly PatternEngine[] = [
  cadenceEngine,
  exceptionEngine,
  reportEngine,
];
