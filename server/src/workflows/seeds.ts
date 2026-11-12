// The seeded workflows (spec §6.5): one entry per line, merged with git's union driver. Each is written once, when its
// key is absent, and never over an edit (store.ts seedWorkflows). No seed ships with FD-44.

import { BALANCE_SEED } from './seeds/balance.js';
import { ELIGIBILITY_SEED } from '../exceptions/seed.js';
import { RECALL_SEED } from './seeds/recall.js';
import type { WorkflowSeed } from './types.js';

export const WORKFLOW_SEEDS: readonly WorkflowSeed[] = [
  RECALL_SEED,
  BALANCE_SEED,
  ELIGIBILITY_SEED,
];
