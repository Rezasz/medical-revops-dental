import {
  FUNNEL_STAGES,
  PRACTICE_TIME_ZONE,
  SOURCES,
  type AgentCardData,
  type AgentReportRow,
  type Category,
  type Figure,
  type FunnelStage,
  type LeadSource,
  type ReportOverview,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import { listPlaybooks } from '../db/playbooks.js';
import { median, type Range } from './range.js';
import { now as clockNow } from '../lib/clock.js';
import { localParts } from '../lib/time.js';

// Plain SQL over leads, messages and lead_events, always with a practice-day half-open window
// [start, end) on ISO strings. Times that need a difference or a median are selected per lead
// and combined in TypeScript.

export interface ReportFilters {
  category?: Category;
  source?: LeadSource;
}

/** The practice-day (YYYY-MM-DD in PRACTICE_TIME_ZONE) a stored instant falls on. */
function practiceDay(iso: string): string {
  return localParts(new Date(iso), PRACTICE_TIME_ZONE).date;
}

function seconds(fromIso: string, toIso: string): number {
  return (Date.parse(toIso) - Date.parse(fromIso)) / 1000;
}

function filterSql(f: ReportFilters): { sql: string; params: string[] } {
  // Demo leads count while they exist (LD-28): the admin adds them to show Reports and removes them after.
  const parts: string[] = [];
  const params: string[] = [];
  if (f.category) {
    parts.push('AND l.category = ?');
    params.push(f.category);
  }
  if (f.source) {
    parts.push('AND l.source = ?');
    params.push(f.source);
  }
  return { sql: parts.join(' '), params };
}

// ───────────── overview ─────────────

interface CohortLead {
  id: number;
  source: LeadSource;
  category: Category | null;
  created_at: string;
  qualified_at: string | null;
  first_in: string | null;
  first_ai: string | null;
}

/** Leads created in [start, end), each with the three moments the overview figures need. */
function loadCohort(db: Db, start: string, end: string, f: ReportFilters): CohortLead[] {
  const flt = filterSql(f);
  // Agent-chat messages (agent_id set) are the agent's own conversation, not the lead's first contact with us.
  return db
    .prepare(
      `SELECT l.id, l.source, l.category, l.created_at,
         (SELECT MIN(e.created_at) FROM lead_events e WHERE e.lead_id = l.id AND e.to_status = 'qualified') AS qualified_at,
         fm.first_in AS first_in,
         (SELECT MIN(m.created_at) FROM messages m
            WHERE m.lead_id = l.id AND m.author = 'ai' AND m.direction = 'out' AND m.created_at >= fm.first_in) AS first_ai
       FROM leads l
       LEFT JOIN (SELECT lead_id, MIN(created_at) AS first_in FROM messages
                  WHERE author = 'lead' AND direction = 'in' AND agent_id IS NULL GROUP BY lead_id) fm
         ON fm.lead_id = l.id
       WHERE l.created_at >= ? AND l.created_at < ? ${flt.sql}`,
    )
    .all(start, end, ...flt.params) as CohortLead[];
}

interface CohortFigures {
  leads: number;
  qualified: number;
  rate: number | null;
  firstReply: number | null;
  toQualified: number | null;
}

function cohortFigures(rows: CohortLead[]): CohortFigures {
  const qualified = rows.filter((r) => r.qualified_at !== null).length;
  const replies: number[] = [];
  const toQualified: number[] = [];
  for (const r of rows) {
    if (r.first_in && r.first_ai) replies.push(seconds(r.first_in, r.first_ai));
    if (r.first_in && r.qualified_at && r.qualified_at >= r.first_in) toQualified.push(seconds(r.first_in, r.qualified_at));
  }
  return {
    leads: rows.length,
    qualified,
    rate: rows.length === 0 ? null : qualified / rows.length,
    firstReply: median(replies),
    toQualified: median(toQualified),
  };
}

function figure(value: number | null, previous: number | null): Figure {
  return { value, previous };
}

export function overview(db: Db, range: Range, f: ReportFilters): ReportOverview {
  const rows = loadCohort(db, range.start, range.end, f);
  const cur = cohortFigures(rows);
  const prev = cohortFigures(loadCohort(db, range.prevStart, range.prevEnd, f));

  const flt = filterSql(f);
  const stageRows = db
    .prepare(
      `SELECT e.to_status AS stage, COUNT(DISTINCT e.lead_id) AS n
       FROM lead_events e JOIN leads l ON l.id = e.lead_id
       WHERE l.created_at >= ? AND l.created_at < ? AND e.to_status IS NOT NULL ${flt.sql}
       GROUP BY e.to_status`,
    )
    .all(range.start, range.end, ...flt.params) as { stage: string; n: number }[];
  const reached = new Map(stageRows.map((r) => [r.stage, r.n]));
  const funnel = FUNNEL_STAGES.map((stage: FunnelStage) => ({
    stage,
    // Every lead starts as new, whatever its first recorded status was.
    count: stage === 'new' ? rows.length : (reached.get(stage) ?? 0),
  }));

  const needs = db
    .prepare(`SELECT COUNT(*) AS n FROM leads l WHERE l.status = 'needs_agent' ${flt.sql}`)
    .get(...flt.params) as { n: number };

  const perDay = new Map(range.days.map((d) => [d, { date: d, leads: 0, qualified: 0 }]));
  for (const r of rows) {
    const day = perDay.get(practiceDay(r.created_at));
    if (!day) continue;
    day.leads += 1;
    if (r.qualified_at) day.qualified += 1;
  }

  return {
    range: { from: range.from, to: range.to, prev_from: range.prev_from, prev_to: range.prev_to },
    leads: figure(cur.leads, prev.leads),
    qualified: figure(cur.qualified, prev.qualified),
    qualification_rate: figure(cur.rate, prev.rate),
    median_first_reply_s: figure(cur.firstReply, prev.firstReply),
    median_to_qualified_s: figure(cur.toQualified, prev.toQualified),
    needs_agent_now: needs.n,
    by_source: SOURCES.map((source) => ({ source, count: rows.filter((r) => r.source === source).length })),
    by_category: [
      ...listPlaybooks(db).map(({ category }) => ({ category, count: rows.filter((r) => r.category === category).length })),
      { category: 'unknown' as const, count: rows.filter((r) => r.category === null).length },
    ],
    funnel,
    per_day: [...perDay.values()],
  };
}

// ───────────── agents ─────────────

interface AgentLead {
  agent_id: number;
  status: string;
  assigned_at: string;
  contacted_at: string | null;
  viewing_at: string | null;
  won_at: string | null;
  lost_at: string | null;
}

// A lead belongs to the agent it is assigned to now; its assignment time is the latest 'assigned'
// event to that agent. Later stages only count when they happened after that assignment, so an
// earlier agent's contact does not credit the new one.
const ASSIGNMENT_JOIN = `
  JOIN (SELECT lead_id, agent_id, MAX(created_at) AS assigned_at FROM lead_events
        WHERE type = 'assigned' GROUP BY lead_id, agent_id) a
    ON a.lead_id = l.id AND a.agent_id = l.agent_id`;

function stageAfterAssignment(stage: string): string {
  return `(SELECT MIN(e.created_at) FROM lead_events e
            WHERE e.lead_id = l.id AND e.to_status = '${stage}' AND e.created_at >= a.assigned_at)`;
}

/** Leads whose current assignment happened in the range. agentId narrows to one agent. */
function loadAgentLeads(db: Db, range: Range, f: ReportFilters, agentId?: number): AgentLead[] {
  const flt = filterSql(f);
  const agentSql = agentId === undefined ? '' : 'AND l.agent_id = ?';
  return db
    .prepare(
      `SELECT l.agent_id AS agent_id, l.status AS status, a.assigned_at AS assigned_at,
         ${stageAfterAssignment('contacted')} AS contacted_at,
         ${stageAfterAssignment('viewing')} AS viewing_at,
         ${stageAfterAssignment('won')} AS won_at,
         ${stageAfterAssignment('lost')} AS lost_at
       FROM leads l ${ASSIGNMENT_JOIN}
       WHERE a.assigned_at >= ? AND a.assigned_at < ? ${agentSql} ${flt.sql}`,
    )
    .all(range.start, range.end, ...(agentId === undefined ? [] : [agentId]), ...flt.params) as AgentLead[];
}

/** Per agent, since when the oldest lead still waiting for first contact has been handed over. Ignores the range. */
function loadOldestWaiting(db: Db, f: ReportFilters, agentId?: number): Map<number, string> {
  const flt = filterSql(f);
  const agentSql = agentId === undefined ? '' : 'AND l.agent_id = ?';
  const rows = db
    .prepare(
      `SELECT l.agent_id AS agent_id, MIN(a.assigned_at) AS since
       FROM leads l ${ASSIGNMENT_JOIN}
       WHERE l.status = 'handed_over' ${agentSql} ${flt.sql}
       GROUP BY l.agent_id`,
    )
    .all(...(agentId === undefined ? [] : [agentId]), ...flt.params) as { agent_id: number; since: string }[];
  return new Map(rows.map((r) => [r.agent_id, r.since]));
}

function agentRow(
  agentId: number,
  name: string,
  leads: AgentLead[],
  oldest: string | undefined,
  now: Date,
): AgentReportRow {
  const mine = leads.filter((l) => l.agent_id === agentId);
  const won = mine.filter((l) => l.won_at).length;
  const waits = mine.filter((l) => l.contacted_at).map((l) => seconds(l.assigned_at, l.contacted_at!));
  return {
    agent_id: agentId,
    name,
    assigned: mine.length,
    contacted: mine.filter((l) => l.contacted_at).length,
    viewing: mine.filter((l) => l.viewing_at).length,
    won,
    lost: mine.filter((l) => l.lost_at).length,
    open: mine.filter((l) => !['won', 'lost', 'personal'].includes(l.status)).length,
    close_rate: mine.length === 0 ? null : won / mine.length,
    median_handover_to_contacted_s: median(waits),
    oldest_uncontacted_age_s: oldest ? Math.max(0, seconds(oldest, now.toISOString())) : null,
  };
}

interface AgentName {
  id: number;
  first_name: string;
  last_name: string;
  active: number;
}

const fullName = (a: AgentName) => `${a.first_name} ${a.last_name}`.trim();

/** One row per active agent, plus inactive agents that have leads in the range or a lead waiting. */
export function agentRows(db: Db, range: Range, f: ReportFilters, now: Date = clockNow()): AgentReportRow[] {
  const agents = db.prepare('SELECT id, first_name, last_name, active FROM agents').all() as AgentName[];
  const leads = loadAgentLeads(db, range, f);
  const oldest = loadOldestWaiting(db, f);
  return agents
    .map((a) => agentRow(a.id, fullName(a), leads, oldest.get(a.id), now))
    .filter((r, i) => agents[i]!.active === 1 || r.assigned > 0 || r.oldest_uncontacted_age_s !== null)
    .sort((x, y) => y.won - x.won || y.assigned - x.assigned || x.name.localeCompare(y.name));
}

/** The card of one agent; null when the agent does not exist. */
export function agentCard(db: Db, agentId: number, range: Range, f: ReportFilters, now: Date = clockNow()): AgentCardData | null {
  const a = db.prepare('SELECT id, first_name, last_name, active FROM agents WHERE id = ?').get(agentId) as AgentName | undefined;
  if (!a) return null;
  const leads = loadAgentLeads(db, range, f, agentId);
  const row = agentRow(agentId, fullName(a), leads, loadOldestWaiting(db, f, agentId).get(agentId), now);
  const perDay = new Map(range.days.map((d) => [d, { date: d, assigned: 0 }]));
  for (const l of leads) {
    const day = perDay.get(practiceDay(l.assigned_at));
    if (day) day.assigned += 1;
  }
  return { ...row, per_day: [...perDay.values()] };
}
