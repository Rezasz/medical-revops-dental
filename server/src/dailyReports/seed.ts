// The seeded report workflow (FD-51): the morning huddle, on in the Atlantic install. One line in workflows/seeds.ts. Kept
// apart from huddle.ts so the seed list does not pull the whole report in with it (as exceptions/seed.ts does).

import type { WorkflowSeed } from '../workflows/types.js';

export const HUDDLE_SEED: WorkflowSeed = {
  key: 'morning_huddle',
  name: 'Morning huddle',
  description: "Each open weekday at 07:00 the front office gets the day's visits, who to confirm, open chair time and who to call first. Read-only: no patient is contacted.",
  pattern: 'report',
  kind: null,
  settings: { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' },
  on_in_atlantic: true,
  banner: null,
};
