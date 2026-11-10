// Reports: ranges, figures and the per-agent rows.

import type { Category } from './playbooks.js';
import type { LeadSource } from './leads.js';

export interface ReportQuery {
  /** YYYY-MM-DD in PRACTICE_TIME_ZONE, inclusive */
  from: string;
  /** YYYY-MM-DD in PRACTICE_TIME_ZONE, inclusive */
  to: string;
  category?: Category;
  source?: LeadSource;
}

/** A figure for the range plus the same figure for the previous range of equal length. */
export interface Figure {
  value: number | null;
  previous: number | null;
}

export const FUNNEL_STAGES = [
  'new',
  'chatting',
  'qualified',
  'handed_over',
  'contacted',
  'viewing',
  'won',
  'lost',
] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export interface ReportOverview {
  range: { from: string; to: string; prev_from: string; prev_to: string };
  /** leads created in the range */
  leads: Figure;
  /** leads created in the range that reached qualified */
  qualified: Figure;
  /** qualified / leads, 0..1 */
  qualification_rate: Figure;
  /** seconds from a lead's first inbound message to the first AI reply */
  median_first_reply_s: Figure;
  /** seconds from a lead's first message to qualified */
  median_to_qualified_s: Figure;
  /** right now, ignores the range */
  needs_agent_now: number;
  by_source: { source: LeadSource; count: number }[];
  by_category: { category: Category | 'unknown'; count: number }[];
  /** leads created in the range that ever reached each stage (from lead_events) */
  funnel: { stage: FunnelStage; count: number }[];
  /** one row per practice day in the range */
  per_day: { date: string; leads: number; qualified: number }[];
}

export interface AgentReportRow {
  agent_id: number;
  name: string;
  assigned: number;
  contacted: number;
  viewing: number;
  won: number;
  lost: number;
  /** assigned and not won/lost */
  open: number;
  /** won / assigned, 0..1, null when nothing assigned */
  close_rate: number | null;
  median_handover_to_contacted_s: number | null;
  /** age now of the oldest assigned lead still handed_over (not contacted) */
  oldest_uncontacted_age_s: number | null;
}

export interface AgentCardData extends AgentReportRow {
  /** leads assigned per practice day in the range */
  per_day: { date: string; assigned: number }[];
}

export interface ReportsApi {
  'GET /api/reports/overview': { query: ReportQuery; res: ReportOverview };
  'GET /api/reports/agents': { query: ReportQuery; res: AgentReportRow[] };
  'GET /api/reports/agents/:id': { params: { id: string }; query: ReportQuery; res: AgentCardData };
  'GET /api/reports/me': { query: ReportQuery; res: AgentCardData };
}

export const REPORTS_ROUTES = [
  'GET /api/reports/overview',
  'GET /api/reports/agents',
  'GET /api/reports/agents/:id',
  'GET /api/reports/me',
] as const satisfies readonly (keyof ReportsApi)[];
