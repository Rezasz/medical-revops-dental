// Typed sample data for the treatment list, AR aging and weekly summary tests and nothing else: invented patients and the
// contract's types.

import type { ArAgingBody, DailyReport, ReportSourceState, TreatmentListBody, WeeklyBody } from '@contracts';

export const TREATMENT: TreatmentListBody = {
  rows: [
    { patient_id: 'p_1', patient_name: 'Zephyrine Quillfeather', plan_id: 'tp_1', priority: 'A', items: 2, value_cents: 1_240_000, plan_age_days: 41, next_visit: '2026-11-25', reason: 'cost', in_workflow: true, last_contact_at: '2026-11-13T20:00:00.000Z' },
    { patient_id: 'p_2', patient_name: null, plan_id: 'tp_2', priority: 'C', items: 1, value_cents: 85_000, plan_age_days: 0, next_visit: null, reason: null, in_workflow: false, last_contact_at: null },
  ],
  by_priority: { A: { plans: 1, value_cents: 1_240_000 }, B: { plans: 0, value_cents: 0 }, C: { plans: 62, value_cents: 5_300_000 } },
  funnel: {
    days: 90,
    priority: null,
    stages: [
      { key: 'presented', count: 40 },
      { key: 'contacted', count: 30 },
      { key: 'replied', count: 10 },
      { key: 'reason', count: 0 },
      { key: 'scheduled', count: 4 },
      { key: 'completed', count: 0 },
    ],
    reasons: {},
  },
};

export const AR: ArAgingBody = {
  as_of: '2026-11-16',
  buckets: [
    { bucket: 'd0_30', cents: 1_240_000, accounts: 12, change_cents: 120_000 },
    { bucket: 'd31_60', cents: 600_000, accounts: 1, change_cents: -60_000 },
    { bucket: 'd61_90', cents: 0, accounts: 0, change_cents: 0 },
    { bucket: 'd90_plus', cents: 160_000, accounts: 3, change_cents: null },
  ],
  total_cents: 2_000_000,
  oldest: [
    { patient_id: 'p_1', patient_name: 'Orsolya Bramblewick', total_cents: 90_000, d90_plus_cents: 80_000, in_workflow: true },
    { patient_id: 'p_2', patient_name: null, total_cents: 40_000, d90_plus_cents: 0, in_workflow: false },
  ],
};

export const FIGURES = {
  handled: { conversations: 214, by_assistant: 173 },
  booked: { total: 37, by_assistant: 21, by_via: [{ label: 'Six-month recall', count: 12 }, { label: 'Hours, location and FAQ', count: 6 }, { label: 'Other', count: 0 }] },
  workflows: [
    { key: 'recall', name: 'Six-month recall', sent: 90, replied: 30, booked: 12 },
    { key: 'reactivation', name: 'Reactivation', sent: 0, replied: 0, booked: 0 },
  ],
  treatment: { presented: 12, scheduled: 0 },
  ar: { total_cents: 12_400_000, change_cents: 1_240_000 },
  exceptions: { raised: 9, cleared: 8, open: 0 },
  promises: { due: 80, kept: 75 },
  opt_outs: 0,
};
export const WEEKLY: WeeklyBody = {
  from: '2026-11-09',
  to: '2026-11-15',
  ...FIGURES,
  previous: { ...FIGURES, handled: { conversations: 200, by_assistant: 150 }, booked: { ...FIGURES.booked, total: 40 }, workflows: [{ key: 'recall', name: 'Six-month recall', sent: 80, replied: 20, booked: 12 }], exceptions: { raised: 5, cleared: 8, open: 1 }, promises: { due: 70, kept: 70 } },
};


const report = <B,>(key: string, name: string, team: DailyReport['team'], body: B, sources: ReportSourceState[]): DailyReport<B> => ({
  key,
  name,
  day: '2026-11-16',
  prepared_at: '2026-11-16T14:30:03.000Z',
  ms: 40,
  team,
  sources,
  demo_night: false,
  body,
});

export const TREATMENT_REPORT = report('treatment_list', 'Treatment list', { key: 'front_office', name: 'Front Office' }, TREATMENT, [
  { id: 'plans', label: 'Treatment plans', ok: true },
  { id: 'funnel', label: 'Acceptance funnel', ok: true },
]);
export const AR_REPORT = report('ar_aging', 'AR aging', { key: 'billing', name: 'Billing' }, AR, [
  { id: 'balances', label: 'Open balances', ok: true },
  { id: 'follow_up', label: 'Balance reminders', ok: true },
]);
export const WEEKLY_REPORT = report('weekly_summary', 'Weekly summary', null, WEEKLY, [
  { id: 'conversations', label: 'Conversations and bookings', ok: true },
  { id: 'workflows', label: 'Workflows', ok: true },
  { id: 'treatment', label: 'Treatment plans', ok: true },
  { id: 'ar', label: 'AR aging reports', ok: true },
  { id: 'exceptions', label: 'Exceptions', ok: true },
]);
