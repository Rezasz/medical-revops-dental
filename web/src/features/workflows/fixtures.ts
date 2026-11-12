// Typed sample data for the Workflows tests and nothing else: invented patients, 602/480/623/520 numbers at 55501xx.
// The shapes are FD-44's contract types, so the compiler holds every fixture to the API.

import type { AudienceInfo, CadenceLive, CadenceSettings, CadenceStep, PreviewMember, WorkflowDetail, WorkflowPreview, WorkflowSummary } from '@contracts';

export const PRACTICE = 'Atlantic Dental';
export const NOW = new Date('2026-11-12T17:00:00.000Z');

export const RECALL_AUDIENCE: AudienceInfo = {
  key: 'recall_due',
  kind: 'recall',
  label: 'Recall due',
  description: 'Patients due or overdue for a cleaning, with no hygiene visit booked.',
  subject: 'patient',
  anchor: 'date',
  goal: 'booked',
  reply_scenario: 'recall_reply',
  params: [
    { name: 'before_due_days', label: 'Start before the due date', type: 'int', min: 0, max: 60, unit: 'days', default: 30 },
    { name: 'overdue_max_days', label: 'Stop after overdue by', type: 'int', min: 0, max: 730, unit: 'days', default: 365 },
  ],
  fields: [],
};

const sms = (id: string, day: number, template: string, extra: Partial<CadenceStep> = {}): CadenceStep =>
  ({ id, timing: { day, at: '10:00' }, kind: 'message', channel: 'sms', template, ...extra }) as CadenceStep;

export const RECALL_STEPS: CadenceStep[] = [
  sms('s1', -30, "Hi {first_name}, it's {practice_name}. Your next cleaning is due next month. Reply here and we'll find a time. Reply STOP to opt out.", { channel: 'preferred', subject: 'Time to book your cleaning' } as Partial<CadenceStep>),
  sms('s2', 0, 'Hi {first_name}, your cleaning at {practice_name} is due now. Reply STOP to opt out.'),
  sms('s3', 14, 'Hi {first_name}, a reminder from {practice_name}: you are due for your cleaning. Reply STOP to opt out.'),
  { id: 's4', timing: { day: 30, at: '10:00' }, kind: 'assistant', channel: 'sms', scenario_key: 'recall_reply', template: 'Hi {first_name}, this is the {practice_name} virtual assistant. Reply STOP to opt out.' },
  { id: 's5', timing: { day: 45, at: '10:00' }, kind: 'call', label: 'Assistant call', fallback: { template: 'Hi {first_name}, {practice_name} here. Call us at {practice_phone}. Reply STOP to opt out.' } },
  { id: 's6', timing: { day: 60, at: '10:00' }, kind: 'task', team_key: 'front_office', title: 'Call about the overdue cleaning' },
  sms('s7', 90, "Hi {first_name}, it's been a while since your last cleaning at {practice_name}. Reply STOP to opt out.", { label: 'Reactivation' }),
];

export const RECALL_SETTINGS: CadenceSettings = {
  audience: { key: 'recall_due', params: { before_due_days: 30, overdue_max_days: 365 } },
  steps: RECALL_STEPS,
  exit_on: ['booked', 'replied'],
  on_exhausted: { team_key: 'front_office', title: 'Recall: no reply after 90 days' },
  daily_cap: 50,
};

export const NAMES = {
  teams: { front_office: 'Front Office', billing: 'Billing' },
  scenarios: { recall_reply: 'Recall reply', balance_reply: 'Balance reply' },
  practice: PRACTICE,
};

export const RECALL_LIVE: CadenceLive = {
  at: '2026-11-12T17:00:00.000Z',
  audience: { eligible: 212, excluded: { opted_out: 12, no_address: 3, assistant_off: 0, inactive: 0, in_other_run: 0 } },
  steps: [
    { step_id: 's1', waiting: 40, due_today: 6, sent_30d: 120, replied_30d: 52, deferred: 2 },
    { step_id: 's2', waiting: 22, due_today: 0, sent_30d: 49, replied_30d: 20, deferred: 0 },
    { step_id: 's3', waiting: 9, due_today: 0, sent_30d: 10, replied_30d: 6, deferred: 1 },
    { step_id: 's4', waiting: 5, due_today: 0, sent_30d: 3, replied_30d: 3, deferred: 0 },
    { step_id: 's5', waiting: 3, due_today: 0, sent_30d: 0, replied_30d: 0, deferred: 0 },
    { step_id: 's6', waiting: 1, due_today: 0, sent_30d: 0, replied_30d: 0, deferred: 0 },
    { step_id: 's7', waiting: 0, due_today: 0, sent_30d: 1, replied_30d: 0, deferred: 0 },
  ],
  in_conversation: 7,
  staff_open: 3,
  goals_30d: 61,
  by_assistant_30d: 44,
  exits_30d: { booked: 61, replied: 0, opted_out: 4, not_eligible: 12, exhausted: 2 },
  completed_30d: 2,
};

export const RECALL_SUMMARY: WorkflowSummary = {
  key: 'recall',
  name: 'Recall',
  description: 'Patients due or overdue for a cleaning, from a month before the due date',
  pattern: 'cadence',
  kind: 'recall',
  status: 'on',
  seeded: true,
  banner: null,
  version: 3,
  audience_label: 'Recall due',
  steps: 7,
  results_7d: { sent: 212, replied: 81, booked: 61, goals: 61 },
  goal: 'booked',
  cadence: RECALL_SETTINGS,
  waiting_on_person: 3,
  active_runs: 80,
  updated_at: '2026-11-12T13:00:00.000Z',
  updated_by: 'Sam Rivera',
  figures: [],
};

export const RECALL_DETAIL: WorkflowDetail = {
  ...RECALL_SUMMARY,
  teams: [{ key: 'front_office', name: 'Front Office' }, { key: 'billing', name: 'Billing' }],
  fields: ['first_name', 'practice_name', 'practice_phone', 'human_name'],
  pattern: 'cadence',
  settings: RECALL_SETTINGS,
  audience: RECALL_AUDIENCE,
};

export const member = (over: Partial<PreviewMember> = {}): PreviewMember => ({
  patient_id: 'p1',
  name: 'Jordan Rivera',
  step_id: 's1',
  channel: 'sms',
  message: "Hi Jordan, it's Atlantic Dental. Your next cleaning is due next month.",
  skipped: null,
  due_at: '2026-11-12T17:00:00.000Z',
  ...over,
});

export const PREVIEW: WorkflowPreview = {
  count: 212,
  batch: 50,
  first_batch: [member(), member({ patient_id: 'p2', name: 'Casey Nguyen', skipped: 'opted_out', message: null })],
  excluded: { opted_out: 12, no_address: 3, assistant_off: 0, inactive: 0, in_other_run: 0 },
  daily_cap: 50,
  unavailable_fields: [],
  token: 'tok_fixture',
  expires_at: '2026-11-12T17:15:00.000Z',
};
