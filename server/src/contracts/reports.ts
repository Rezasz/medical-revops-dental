// Reports, live operations (FD-79, spec §6.11 and §6.14): what the front desk is doing now and over a range. Both routes
// answer aggregate counts and staff names only, never a patient's detail, to any signed-in user. Error bodies carry codes.

import type { LocalDate, Weekday } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { DemoNotice } from './demo.js';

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

export interface ReportsApi {
  'GET /api/reports/live/now': { res: LiveNow };
  /** `range` is a preset (default 7d); `from` and `to` (both, at most 92 days, no earlier than 400 days ago) are a custom range. 400 invalid_range; 400 range_too_big over 20 000 episodes. */
  'GET /api/reports/live': { query: { range?: string; from?: string; to?: string }; res: LiveReport };
}

export const REPORTS_ROUTES = ['GET /api/reports/live/now', 'GET /api/reports/live'] as const satisfies readonly (keyof ReportsApi)[];
