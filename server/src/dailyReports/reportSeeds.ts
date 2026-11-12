// The seeded report workflows (FD-52): the treatment list, AR aging and the weekly summary, on in the Atlantic install. One
// line each in workflows/seeds.ts. Kept apart from the kinds (as seed.ts is from huddle.ts) so the seed list does not pull
// every report in with it. A seed's key is its kind's key and never ends in `_<digits>`.

import type { WorkflowSeed } from '../workflows/types.js';

export const TREATMENT_LIST_SEED: WorkflowSeed = {
  key: 'treatment_list',
  name: 'Treatment list',
  description: 'Each open weekday at 06:00 the front office gets the open treatment plans with something still proposed, by priority and value, and what has happened to each. Read-only: no patient is contacted.',
  pattern: 'report',
  kind: null,
  settings: { team_key: 'front_office', at: '06:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'off' },
  on_in_atlantic: true,
  banner: null,
};

export const AR_AGING_SEED: WorkflowSeed = {
  key: 'ar_aging',
  name: 'AR aging',
  description: "Each open weekday at 06:00 billing gets the practice's balances by age, how each moved since a week ago, and the oldest accounts. Read-only: no patient is contacted.",
  pattern: 'report',
  kind: null,
  settings: { team_key: 'billing', at: '06:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'off' },
  on_in_atlantic: true,
  banner: null,
};

// An admins report has no team. The engine prepares a report only on a day the practice opens, so a Monday that is a
// practice holiday prepares no weekly summary that week.
export const WEEKLY_SUMMARY_SEED: WorkflowSeed = {
  key: 'weekly_summary',
  name: 'Weekly summary',
  description: 'Each Monday at 07:30 the admins get last week in numbers: conversations, what the assistant booked, workflow results, treatment, AR, exceptions and promises. Read-only: no patient is contacted.',
  pattern: 'report',
  kind: null,
  settings: { team_key: null, at: '07:30', days: ['mon'], push: 'on' },
  on_in_atlantic: true,
  banner: null,
};
