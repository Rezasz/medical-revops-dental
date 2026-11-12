// Typed sample data for the daily-reports tests and nothing else: invented patients and the contract's types.

import type { DailyReport, HuddleBody, ReportLive, ReportSourceState, WorkflowDetail, WorkflowSummary } from '@contracts';

export const SOURCES: ReportSourceState[] = [
  { id: 'mirror', label: 'Patient schedule', ok: true },
  { id: 'eligibility', label: 'Insurance checks', ok: true },
  { id: 'book', label: 'Open chair time', ok: true },
  { id: 'waitlist', label: 'Waitlist', ok: true },
  { id: 'notes', label: 'Clinical notes', ok: true },
  { id: 'items', label: 'Open items', ok: true },
];

export const failing = (...ids: string[]): ReportSourceState[] => SOURCES.map((s) => (ids.includes(s.id) ? { ...s, ok: false } : s));

const visit = (id: string, start: string, patient: string, name: string | null, type = 'Cleaning', provider: string | null = 'Dr. Test'): HuddleBody['unconfirmed'][number] => ({
  appointment_id: id,
  start,
  patient_id: patient,
  patient_name: name,
  type_label: type,
  provider_name: provider,
});

export const BODY: HuddleBody = {
  date: '2026-11-10',
  patients_today: 5,
  by_provider: [
    { provider_id: 'prov_a', name: 'Dr. Test', visits: 1 },
    { provider_id: 'prov_b', name: 'Hyg Test', visits: 5 },
  ],
  unconfirmed: [visit('a1', '07:30', 'p_1', 'Zephyrine Quillfeather'), visit('a2', '08:00', 'p_2', null, 'Crown prep')],
  insurance_unverified: [visit('a1', '07:30', 'p_1', 'Zephyrine Quillfeather')],
  high_value: [visit('a3', '08:30', 'p_3', 'Orsolya Bramblewick')],
  balances: 2,
  medical_alerts: 2,
  open_doctor_minutes: 130,
  hygiene_openings: [
    { provider_id: 'prov_b', provider_name: 'Hyg Test', block_kind: 'hygiene', start: '09:30', end: '10:30', minutes: 60, call_first: { patient_id: 'p_w', name: 'Wilhelmina Strand', why: 'waitlist', days_overdue: null } },
    { provider_id: 'prov_b', provider_name: 'Hyg Test', block_kind: 'hygiene', start: '11:30', end: '12:00', minutes: 30, call_first: { patient_id: 'p_r', name: 'Odalys Fenwick', why: 'recall_overdue', days_overdue: 90 } },
  ],
  emergency_block: { state: 'held', until: '13:00' },
  waitlist_matches: 1,
  unscheduled_treatment: [visit('a2', '08:00', 'p_2', null, 'Crown prep')],
  prior_auth_outstanding: 2,
  referrals_outstanding: 0,
  incomplete_notes: { yesterday: 2, total: 3 },
  fill_the_open_time: [
    { provider_id: 'prov_a', provider_name: 'Dr. Test', block_kind: 'major_production', start: '13:00', end: '15:00', minutes: 120, call_first: null },
    { provider_id: 'prov_b', provider_name: 'Hyg Test', block_kind: 'hygiene', start: '09:30', end: '10:30', minutes: 60, call_first: { patient_id: 'p_w', name: 'Wilhelmina Strand', why: 'waitlist', days_overdue: null } },
    { provider_id: 'prov_a', provider_name: 'Dr. Test', block_kind: 'emergency_reserve', start: '11:00', end: '12:00', minutes: 60, call_first: null },
  ],
  totals: { unconfirmed: 2, insurance_unverified: 1, high_value: 1, unscheduled_treatment: 1 },
};

export const REPORT: DailyReport<HuddleBody> = {
  key: 'morning_huddle',
  name: 'Morning huddle',
  day: '2026-11-10',
  prepared_at: '2026-11-10T14:00:03.000Z',
  ms: 812,
  team: { key: 'front_office', name: 'Front Office' },
  sources: SOURCES,
  demo_night: false,
  body: BODY,
};

export const LIVE: ReportLive = {
  at: '2026-11-10T14:30:00.000Z',
  schedule: '07:00 · Mon–Fri',
  next_at: '2026-11-11T14:00:00.000Z',
  last: { day: '2026-11-10', prepared_at: '2026-11-10T14:00:03.000Z', ms: 812, sources: SOURCES },
  runs_7d: 4,
  pushes_7d: 12,
  delivery: { today_card: true, push: true, team: 'Front Office' },
};

export const SUMMARY: WorkflowSummary = {
  key: 'morning_huddle',
  name: 'Morning huddle',
  description: '',
  pattern: 'report',
  kind: null,
  status: 'on',
  seeded: true,
  banner: null,
  version: 1,
  audience_label: null,
  steps: 0,
  results_7d: { sent: 0, replied: 0, booked: 0, goals: 0 },
  goal: null,
  cadence: null,
  waiting_on_person: 0,
  active_runs: 0,
  updated_at: '2026-11-10T14:00:00.000Z',
  updated_by: null,
  figures: [
    { value: '07:00 · Mon–Fri', label: 'schedule' },
    { value: 'Tue 07:00', label: 'last prepared' },
    { value: '4', label: 'unconfirmed' },
  ],
};

export const DETAIL: WorkflowDetail = {
  ...SUMMARY,
  pattern: 'report',
  teams: [{ key: 'front_office', name: 'Front Office' }, { key: 'billing', name: 'Billing' }],
  fields: [],
  settings: { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' },
  params: [
    { name: 'team_key', label: 'Team that reads it', type: 'enum', options: [{ value: 'front_office', label: 'Front Office' }, { value: 'billing', label: 'Billing' }], default: 'front_office' },
    { name: 'at', label: 'Prepared at', type: 'enum', options: ['06:45', '07:00', '07:15'].map((v) => ({ value: v, label: v })), default: '07:00' },
    { name: 'days', label: 'Days', type: 'multi', options: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((v) => ({ value: v, label: v[0]?.toUpperCase() + v.slice(1) })), default: ['mon', 'tue', 'wed', 'thu', 'fri'] },
    { name: 'push', label: 'Push notification', type: 'enum', options: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], default: 'on' },
  ],
};
