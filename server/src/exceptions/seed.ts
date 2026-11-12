// The seeded exception workflow (FD-54): insurance eligibility, on in the Atlantic install. One line in workflows/seeds.ts.

import type { WorkflowSeed } from '../workflows/types.js';

export const ELIGIBILITY_SEED: WorkflowSeed = {
  key: 'eligibility',
  name: 'Insurance eligibility',
  description: 'Insurance is checked 72 hours before each visit. Only failures land here.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'billing', horizon_hours: 72 },
  on_in_atlantic: true,
  banner: null,
};
