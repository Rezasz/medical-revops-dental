// The weekly summary (FD-52, spec §6.5 pattern 4 and §11): Monday 07:30, for the admins only (a Today card and a push; the
// email is deferred). It counts the seven practice days before the report's Monday, Monday to Sunday, and the week before
// them for the arrows. Everything is read from rows other modules write; it contacts no one. The stored body holds counts
// only, never a name or a patient, so `named` has nothing to fill.

import { PRACTICE_TIME_ZONE, type ReportSourceState, type WeeklyBody, type WeeklyFigures } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';
import { handledBetween, viaLabel } from '../today/handled.js';
import { treatmentFunnel } from '../treatment/funnel.js';
import { workflowSummary } from '../workflows/live.js';
import type { ReportKind } from './types.js';

const KEY = 'weekly_summary';

const SOURCES = {
  conversations: 'Conversations and bookings',
  workflows: 'Workflows',
  treatment: 'Treatment plans',
  ar: 'AR aging reports',
  exceptions: 'Exceptions',
} as const;
type SourceId = keyof typeof SOURCES;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

const MONDAY_FIRST = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
/** The Monday on or before a practice date: the report's own Monday, so "Prepare now" on a Wednesday reports the same week. */
const mondayOf = (date: LocalDate): LocalDate => addDays(date, -MONDAY_FIRST.indexOf(weekdayOf(date) as (typeof MONDAY_FIRST)[number]));

/** One week: Monday to Sunday as dates, and as the practice-local midnights that bound its instants. */
interface Week {
  from: LocalDate;
  to: LocalDate;
  start: Date;
  /** Monday's 00:00 after it: exclusive */
  end: Date;
}
const weekFrom = (from: LocalDate): Week => ({
  from,
  to: addDays(from, 6),
  start: zonedInstant(from, '00:00', PRACTICE_TIME_ZONE),
  end: zonedInstant(addDays(from, 7), '00:00', PRACTICE_TIME_ZONE),
});

const zero = (): WeeklyFigures => ({
  handled: { conversations: 0, by_assistant: 0 },
  booked: { total: 0, by_assistant: 0, by_via: [] },
  workflows: [],
  treatment: { presented: 0, scheduled: 0 },
  ar: { total_cents: null, change_cents: null },
  exceptions: { raised: 0, cleared: 0, open: 0 },
  promises: { due: 0, kept: 0 },
  opt_outs: 0,
});

type Source = (id: SourceId, run: () => void) => void;

const count = (db: Db, sql: string, params: Record<string, unknown>): number => db.prepare(sql).pluck().get(params) as number;

// ───────────── conversations and bookings ─────────────

/** The words for a booking's `via`: a scenario's or workflow's name, "Waitlist" for a cancellation fill, "Other" for none. */
const viaWord = (db: Db, via: unknown): string => {
  if (typeof via !== 'string' || via === '') return 'Other';
  if (via === 'cancellation_fill') return 'Waitlist';
  return viaLabel(db, via) ?? 'Other';
};

function booked(db: Db, w: Week): WeeklyFigures['booked'] {
  const rows = db
    .prepare("SELECT actor_kind, detail FROM conversation_events WHERE type = 'visit_booked' AND at >= @start AND at < @end")
    .all({ start: w.start.toISOString(), end: w.end.toISOString() }) as { actor_kind: string; detail: string }[];
  const byAssistant = rows.filter((r) => r.actor_kind === 'assistant' || r.actor_kind === 'workflow');
  const words = new Map<string, number>();
  for (const r of byAssistant) {
    const label = viaWord(db, parseJson<{ via?: unknown }>(r.detail, {}).via);
    words.set(label, (words.get(label) ?? 0) + 1);
  }
  return {
    total: rows.length,
    by_assistant: byAssistant.length,
    by_via: [...words.entries()].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)),
  };
}

/**
 * Conversations with a promise that came due in the week, and how many of them kept it. A promise is an event carrying its
 * due time; one written twice (derived, then set) counts once. It was missed when FD-23's sweeper wrote a `promise_breached`
 * event for the conversation within a day after the due time, so a miss stamped just after midnight still belongs to its week.
 */
function promises(db: Db, w: Week): WeeklyFigures['promises'] {
  const row = db
    .prepare(
      `WITH due AS (
         SELECT DISTINCT conversation_id, json_extract(detail, '$.due_at') AS due_at FROM conversation_events
          WHERE type IN ('promise', 'promise_set') AND json_extract(detail, '$.due_at') >= @start AND json_extract(detail, '$.due_at') < @end
       )
       SELECT COUNT(*) AS due,
              COALESCE(SUM(NOT EXISTS (SELECT 1 FROM conversation_events b WHERE b.conversation_id = due.conversation_id AND b.type = 'promise_breached'
                AND b.at >= due.due_at AND b.at < strftime('%Y-%m-%dT%H:%M:%fZ', due.due_at, '+1 day'))), 0) AS kept
         FROM due`,
    )
    .get({ start: w.start.toISOString(), end: w.end.toISOString() }) as { due: number; kept: number };
  return { due: row.due, kept: row.kept };
}

// ───────────── the rest ─────────────

/** The cadences' results inside the week: the counts since its start less those since its end, since FD-44 counts "since". */
function workflows(db: Db, w: Week): WeeklyFigures['workflows'] {
  const after = new Map(workflowSummary(db, w.end).map((x) => [x.key, x] as const));
  return workflowSummary(db, w.start).map((x) => {
    const late = after.get(x.key);
    return { key: x.key, name: x.name, sent: x.sent - (late?.sent ?? 0), replied: x.replied - (late?.replied ?? 0), booked: x.booked - (late?.booked ?? 0) };
  });
}

/**
 * FD-49's funnel stages for plans created in the week. The funnel's window is the `days` before its day, that day included,
 * so the week's Sunday and six days is Monday to Sunday: asked for Monday and seven days it would take in the report's own day.
 */
function treatment(db: Db, w: Week): WeeklyFigures['treatment'] {
  const stages = treatmentFunnel(db, zonedInstant(w.to, '00:00', PRACTICE_TIME_ZONE), { days: 6, priority: null }).stages;
  const at = (key: 'presented' | 'scheduled'): number => stages.find((s) => s.key === key)?.count ?? 0;
  return { presented: at('presented'), scheduled: at('scheduled') };
}

/** The week's last AR aging total and its change since the week's first; null without a report that week. */
function ar(db: Db, w: Week): WeeklyFigures['ar'] {
  const rows = db
    .prepare("SELECT body FROM report_runs WHERE workflow_key = 'ar_aging' AND day >= ? AND day <= ? ORDER BY day")
    .pluck()
    .all(w.from, w.to) as string[];
  const totals = rows.flatMap((raw) => {
    const total = parseJson<{ total_cents?: unknown } | null>(raw, null)?.total_cents;
    return typeof total === 'number' ? [total] : [];
  });
  const first = totals[0];
  const last = totals[totals.length - 1];
  return first === undefined || last === undefined ? { total_cents: null, change_cents: null } : { total_cents: last, change_cents: last - first };
}

// An `exception` event with an outcome of `raised` opens an item; one with an outcome and no `action` closed one (FD-54: the
// action's own event repeats the outcome, so it is left out).
const RAISED = "type = 'exception' AND json_extract(detail, '$.outcome') = 'raised'";
const CLEARED = "type = 'exception' AND json_extract(detail, '$.outcome') != 'raised' AND json_extract(detail, '$.action') IS NULL";

/**
 * Raised and cleared in the week. `open` is what is open now for the latest week; for the week before it is what was open
 * when that week ended (raised before then, less cleared before then), since an item's history is only its events.
 */
function exceptions(db: Db, w: Week, latest: boolean): WeeklyFigures['exceptions'] {
  const span = { start: w.start.toISOString(), end: w.end.toISOString() };
  const open = latest
    ? count(db, "SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND status != 'resolved' AND substr(ops_type, 1, 4) = 'exc_'", {})
    : Math.max(0, count(db, `SELECT COUNT(*) FROM conversation_events WHERE ${RAISED} AND at < @end`, span) - count(db, `SELECT COUNT(*) FROM conversation_events WHERE ${CLEARED} AND at < @end`, span));
  return {
    raised: count(db, `SELECT COUNT(*) FROM conversation_events WHERE ${RAISED} AND at >= @start AND at < @end`, span),
    cleared: count(db, `SELECT COUNT(*) FROM conversation_events WHERE ${CLEARED} AND at >= @start AND at < @end`, span),
    open,
  };
}

function figuresFor(db: Db, w: Week, latest: boolean, source: Source): WeeklyFigures {
  const f = zero();
  source('conversations', () => {
    f.handled = handledBetween(db, w.start, w.end);
    f.booked = booked(db, w);
    f.promises = promises(db, w);
    f.opt_outs = count(db, 'SELECT COUNT(*) FROM channel_opt_outs WHERE opted_out_at >= @start AND opted_out_at < @end', { start: w.start.toISOString(), end: w.end.toISOString() });
  });
  source('workflows', () => {
    f.workflows = workflows(db, w);
  });
  source('treatment', () => {
    f.treatment = treatment(db, w);
  });
  source('ar', () => {
    f.ar = ar(db, w);
  });
  source('exceptions', () => {
    f.exceptions = exceptions(db, w, latest);
  });
  return f;
}

/** Whether a week has anything to compare against: a first week has no arrows. */
const hasActivity = (f: WeeklyFigures): boolean =>
  f.handled.conversations + f.booked.total + f.treatment.presented + f.exceptions.raised + f.exceptions.cleared + f.promises.due + f.opt_outs > 0 ||
  f.ar.total_cents !== null ||
  f.workflows.some((x) => x.sent + x.replied + x.booked > 0);

async function build(deps: AppDeps, now: Date): Promise<{ body: WeeklyBody; sources: ReportSourceState[] }> {
  const { db } = deps;
  const day = localParts(now, PRACTICE_TIME_ZONE).date;
  const thisWeek = weekFrom(addDays(mondayOf(day), -7));
  const before = weekFrom(addDays(thisWeek.from, -7));
  const ok: Record<SourceId, boolean> = { conversations: true, workflows: true, treatment: true, ar: true, exceptions: true };
  /** Runs one source; a throw marks it and leaves its figures as they were. */
  const source: Source = (id, run) => {
    try {
      run();
    } catch (err) {
      ok[id] = false;
      deps.log.warn({ workflow: KEY, source: id, err_class: classOf(err) }, 'weekly summary source failed');
    }
  };
  const figures = figuresFor(db, thisWeek, true, source);
  const previous = figuresFor(db, before, false, source);
  const body: WeeklyBody = { from: thisWeek.from, to: thisWeek.to, ...figures, previous: hasActivity(previous) ? previous : null };
  deps.log.info({ workflow: KEY, day, from: body.from, to: body.to, conversations: figures.handled.conversations, booked: figures.booked.total }, 'weekly summary built');
  return { body, sources: (Object.keys(SOURCES) as SourceId[]).map((id) => ({ id, label: SOURCES[id], ok: ok[id] })) };
}

export const weeklyReport: ReportKind<WeeklyBody> = {
  key: KEY,
  label: 'Weekly summary',
  // The admins' (an `admins` kind has no team).
  audience: 'admins',
  build: (deps, now) => build(deps, now),
  named: (_db, b) => b,
  // Counts only: no amount and no name reaches a push.
  pushLine: (b) => {
    const { conversations, by_assistant } = b.handled;
    const percent = conversations === 0 ? 0 : Math.round((by_assistant / conversations) * 100);
    return `Last week: ${conversations} conversations, ${percent}% by the assistant, ${b.booked.total} booked`;
  },
};
