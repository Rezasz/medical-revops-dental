// The daily reports' API (FD-51, spec §6.5 pattern 4): a read-only report prepared once per open practice day at its time,
// stored as ids and counts, and read with names filled from the mirror. FD-52 adds report kinds, FD-58 and FD-59 read it.

import type { BlockKind } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';
import type { IsoTime } from './common.js';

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
