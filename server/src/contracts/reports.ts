// Reports, live operations (FD-79, spec §6.11 and §6.14): what the front desk is doing now and over a range. Both routes
// answer aggregate counts and staff names only, never a patient's detail, to any signed-in user. Error bodies carry codes.

import type { LocalDate, Weekday } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { CallOutcome } from './calls.js';
import type { ArAgingBody } from './dailyReports.js';
import type { DemoNotice } from './demo.js';
import type { SiteStats } from './site.js';
import type { TreatmentFunnel } from './treatment.js';

export type RangePreset = 'today' | '7d' | '30d' | '90d';

/** The current state of patient conversations with status `open`; snoozed ones and operations items are left out. */
export interface LiveTiles {
  open: number;
  /** waiting on a person: the promise is a first or next reply */
  unattended: number;
  /** the unattended ones whose promise is at risk or breached */
  unattended_at_risk: number;
  /** the assistant is not on and nobody is assigned */
  unassigned: number;
  /** waiting on an approval */
  pending_approval: number;
}

export interface PresenceRow {
  staff_id: number;
  name: string;
  title: string | null;
  /** team names */
  teams: string[];
  /** a request under 2 minutes ago is online, under 15 away, otherwise offline (real time) */
  state: 'online' | 'away' | 'offline';
  /** null until the member's first request since the server started */
  last_seen_at: IsoTime | null;
}

export interface TrafficHour {
  /** 0 to 23, practice time */
  hour: number;
  /** episodes that began while the practice was open */
  office: number;
  after_hours: number;
}

export interface HandledRow {
  /** 'assistant', a team key or 'unrouted' */
  key: string;
  label: string;
  conversations: number;
  /** the median: seconds for the assistant, business minutes for a team; null with no reply */
  first_reply: { median: number; unit: 's' | 'business_min' } | null;
  /** over the promises already decided */
  promises: { kept: number; due: number };
  /** null until FD-84 */
  satisfaction: { average: number; answers: number } | null;
}

export interface LiveNow {
  now: IsoTime;
  tiles: LiveTiles;
  /** every active staff member, the most present first */
  online: PresenceRow[];
}

export interface LiveReport {
  range: { from: LocalDate; to: LocalDate; days: number };
  /** 24 rows, hour 0 to 23 */
  traffic: TrafficHour[];
  /** the busiest weekday and hour; null with no episode */
  peak: { weekday: Weekday; hour: number; count: number } | null;
  /** after-hours episodes over all episodes, 0 to 1; null with none */
  after_hours_share: number | null;
  handled: HandledRow[];
  demo: DemoNotice | null;
}

// ───────────── KPIs (FD-80, spec §6.11) ─────────────

export type KpiGroup = 'front_desk' | 'patients' | 'operations' | 'money' | 'growth';
export type KpiWindow = 'range' | 'last_30' | 'month' | 'now' | 'next_5_days' | 'latest_report';
export type KpiUnit = 'pct' | 'count' | 'seconds' | 'business_min' | 'business_days' | 'cents' | 'hours' | 'minutes' | 'rating' | 'per_100';
/** `failed` is a KPI that threw, or a connector call that answered an error other than a timeout. */
export type KpiUnavailable = 'no_connector' | 'timed_out' | 'no_data' | 'too_few' | 'no_report' | 'not_measured' | 'failed';

export type KpiValue =
  | {
      state: 'ok';
      /** `pct` is 0 to 100 and unrounded; cents are whole */
      value: number;
      unit: KpiUnit;
      numerator: number | null;
      denominator: number | null;
      /** null unless the previous period is fully covered by the data */
      previous: number | null;
      /** each part carries its own unit: the urgent calls under a percentage are a count */
      parts?: { label: string; value: number; unit: KpiUnit }[];
      /** `latest_report` KPIs: the day of the report the figure was read from */
      as_of?: LocalDate;
    }
  | { state: 'unavailable'; reason: KpiUnavailable; detail: string };

export interface KpiView {
  key: string;
  group: KpiGroup;
  label: string;
  how: string;
  window: KpiWindow;
  window_label: string;
  source: string;
  better: 'higher' | 'lower' | null;
  /** what the numerator and denominator count, plural ("conversations"); null when they are not counts */
  noun: string | null;
  value: KpiValue;
}

export interface KpiCharts {
  /** 13 weeks of 7 days, the last ending today, whatever the range; `week` is each week's first day. Every chart is null when it could not be built. */
  containment_weekly: { week: LocalDate; pct: number | null }[] | null;
  treatment_funnel: TreatmentFunnel | null;
  ar_aging: ArAgingBody['buckets'] | null;
  /** the entries above 0, highest first */
  calls_by_outcome: { outcome: CallOutcome; count: number }[] | null;
  site_trend: SiteStats['trend'] | null;
}

export interface KpiReport {
  range: { from: LocalDate; to: LocalDate; days: number };
  kpis: KpiView[];
  charts: KpiCharts;
  demo: DemoNotice | null;
}

export interface ReportsApi {
  'GET /api/reports/live/now': { res: LiveNow };
  /** `range` is a preset (default 7d); `from` and `to` (both, at most 92 days, no earlier than 400 days ago) are a custom range. 400 invalid_range; 400 range_too_big over 20 000 episodes. */
  'GET /api/reports/live': { query: { range?: string; from?: string; to?: string }; res: LiveReport };
  /** Admins and the owner only. `range` is '7d' (default), '30d' or '90d'; anything else is 400 invalid_range. */
  'GET /api/reports/kpis': { query: { range?: '7d' | '30d' | '90d' }; res: KpiReport };
}

export const REPORTS_ROUTES = ['GET /api/reports/live/now', 'GET /api/reports/live', 'GET /api/reports/kpis'] as const satisfies readonly (keyof ReportsApi)[];
