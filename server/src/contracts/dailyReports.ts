// The daily reports' API (FD-51, spec §6.5 pattern 4): a read-only report prepared once per open practice day at its time,
// stored as ids and counts, and read with names filled from the mirror. FD-52 adds report kinds, FD-58 and FD-59 read it.

import type { BlockKind } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { TreatmentFunnel, TreatmentReason } from './treatment.js';

/** The days a report may run on: the practice never opens on Sunday. (`Weekday` is callbacks' seven-day type.) */
export const REPORT_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type ReportWeekday = (typeof REPORT_WEEKDAYS)[number];

/** The report workflow's settings. */
export interface ReportSettings {
  /** null exactly for an admins kind (PM consult 30) */
  team_key: string | null;
  /** quarter hours 05:00-09:00, and 19:00-23:45 for an evening kind */
  at: LocalTime;
  days: ReportWeekday[];
  push: 'on' | 'off';
}

export interface ReportSourceState {
  id: string;
  label: string;
  ok: boolean;
}

/** One visit on a list; the names are null in the stored body and filled when it is read. */
export interface VisitRef {
  appointment_id: string;
  start: LocalTime;
  patient_id: string;
  patient_name: string | null;
  type_label: string;
  provider_name: string | null;
}

export interface HuddleGap {
  provider_id: string;
  provider_name: string | null;
  block_kind: BlockKind;
  start: LocalTime;
  end: LocalTime;
  minutes: number;
  call_first: { patient_id: string; name: string | null; why: 'waitlist' | 'recall_overdue'; days_overdue: number | null } | null;
}

/** The morning huddle's fifteen lines (spec §6.11). Lists are capped at 20 rows; `totals` count them before the cap. */
export interface HuddleBody {
  date: LocalDate;
  patients_today: number;
  by_provider: { provider_id: string; name: string | null; visits: number }[];
  unconfirmed: VisitRef[];
  insurance_unverified: VisitRef[];
  high_value: VisitRef[];
  balances: number;
  medical_alerts: number;
  open_doctor_minutes: number;
  hygiene_openings: HuddleGap[];
  emergency_block: { state: 'held' | 'booked' | 'released' | 'none'; until: LocalTime | null };
  waitlist_matches: number;
  unscheduled_treatment: VisitRef[];
  prior_auth_outstanding: number;
  referrals_outstanding: number;
  incomplete_notes: { yesterday: number; total: number };
  /** at most 4 rows: the three longest gaps, then the emergency block's line */
  fill_the_open_time: HuddleGap[];
  /** the lists' lengths before the cap of 20 */
  totals: { unconfirmed: number; insurance_unverified: number; high_value: number; unscheduled_treatment: number };
}

/** One open plan on the treatment list (FD-52); the name is null in the stored body and filled when it is read. */
export interface TreatmentListRow {
  patient_id: string;
  patient_name: string | null;
  plan_id: string;
  priority: 'A' | 'B' | 'C';
  /** the plan's proposed items */
  items: number;
  value_cents: number;
  plan_age_days: number;
  next_visit: LocalDate | null;
  reason: TreatmentReason | null;
  in_workflow: boolean;
  last_contact_at: IsoTime | null;
}

/** The treatment list: the first 50 rows, and the counts over every open plan with a proposed item. */
export interface TreatmentListBody {
  rows: TreatmentListRow[];
  by_priority: Record<'A' | 'B' | 'C', { plans: number; value_cents: number }>;
  /** FD-49's funnel over the last 90 days */
  funnel: TreatmentFunnel;
}

/** The aging buckets, youngest first (the mirror's columns; `BUCKETS` in workflows/audiences/balanceAging.ts is the server's copy). */
export type ArBucket = 'd0_30' | 'd31_60' | 'd61_90' | 'd90_plus';

/** AR aging: the mirror's balances by bucket. Amounts are staff-facing only; a push never carries one. */
export interface ArAgingBody {
  as_of: LocalDate;
  buckets: {
    bucket: ArBucket;
    cents: number;
    accounts: number;
    /** against this workflow's report 7 days earlier; null without one */
    change_cents: number | null;
  }[];
  total_cents: number;
  /** at most 20 */
  oldest: { patient_id: string; patient_name: string | null; total_cents: number; d90_plus_cents: number; in_workflow: boolean }[];
}

/** The figures of one week of the weekly summary. */
export interface WeeklyFigures {
  handled: { conversations: number; by_assistant: number };
  booked: { total: number; by_assistant: number; by_via: { label: string; count: number }[] };
  workflows: { key: string; name: string; sent: number; replied: number; booked: number }[];
  treatment: { presented: number; scheduled: number };
  ar: { total_cents: number | null; change_cents: number | null };
  exceptions: { raised: number; cleared: number; open: number };
  promises: { due: number; kept: number };
  opt_outs: number;
}

/** The weekly summary (admins only): the seven practice days before the report's Monday, and the week before for the arrows. */
export interface WeeklyBody extends WeeklyFigures {
  from: LocalDate;
  to: LocalDate;
  previous: WeeklyFigures | null;
}

export interface DailyReport<B = unknown> {
  key: string;
  name: string;
  day: LocalDate;
  prepared_at: IsoTime;
  ms: number;
  team: { key: string; name: string } | null;
  sources: ReportSourceState[];
  demo_night: boolean;
  body: B;
}

export interface ReportLive {
  at: IsoTime;
  /** "07:00 · Mon–Fri" */
  schedule: string;
  next_at: IsoTime | null;
  last: { day: LocalDate; prepared_at: IsoTime; ms: number; sources: ReportSourceState[] } | null;
  runs_7d: number;
  pushes_7d: number;
  delivery: { today_card: true; push: boolean; team: string | null };
}

export interface DailyReportsApi {
  'GET /api/daily-reports/:key/latest': { params: { key: string }; res: { report: DailyReport | null; next_at: IsoTime | null } };
  'GET /api/daily-reports/:key': { params: { key: string }; query: { day: LocalDate }; res: { report: DailyReport | null } };
  /** the last 30 prepared, newest first */
  'GET /api/daily-reports/:key/days': { params: { key: string }; res: { days: LocalDate[] } };
  /** "Prepare now", admin */
  'POST /api/daily-reports/:key/run': { params: { key: string }; res: { report: DailyReport } };
}

export const DAILY_REPORTS_ROUTES = [
  'GET /api/daily-reports/:key/latest',
  'GET /api/daily-reports/:key',
  'GET /api/daily-reports/:key/days',
  'POST /api/daily-reports/:key/run',
] as const satisfies readonly (keyof DailyReportsApi)[];
