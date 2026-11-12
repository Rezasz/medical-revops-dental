// The report store (FD-51): one `report_runs` row per workflow and practice day. A read fills the names from the mirror
// through the kind's `named`; the row holds ids, times and counts only. It reads workflows by SQL, never the workflow
// store, which imports the engines (and so this file's engine).

import type { DailyReport, IsoTime, ReportSourceState } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { LocalDate } from '../lib/time.js';
import { REPORT_KINDS } from './kinds.js';
import type { ReportKind } from './types.js';

export interface ReportRun {
  key: string;
  day: LocalDate;
  prepared_at: IsoTime;
  ms: number;
  body: unknown;
  sources: ReportSourceState[];
  pushes: number;
  demo_night: boolean;
}

interface RunRaw {
  workflow_key: string;
  day: LocalDate;
  prepared_at: IsoTime;
  ms: number;
  body: string;
  sources: string;
  pushes: number;
  demo_night: number;
}

const SELECT = 'SELECT workflow_key, day, prepared_at, ms, body, sources, pushes, demo_night FROM report_runs';

const runOf = (r: RunRaw): ReportRun => ({
  key: r.workflow_key,
  day: r.day,
  prepared_at: r.prepared_at,
  ms: r.ms,
  body: parseJson<unknown>(r.body, null),
  sources: parseJson<ReportSourceState[]>(r.sources, []),
  pushes: r.pushes,
  demo_night: r.demo_night === 1,
});

/**
 * The day's row, written whole or replaced ("Prepare now"). A replaced row keeps the pushes it already counts: they
 * went out, whatever the new body says.
 */
export function saveRun(db: Db, run: Omit<ReportRun, 'pushes'>): void {
  db.prepare(
    `INSERT INTO report_runs (workflow_key, day, prepared_at, ms, body, sources, demo_night) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (workflow_key, day) DO UPDATE SET prepared_at = excluded.prepared_at, ms = excluded.ms, body = excluded.body,
       sources = excluded.sources, demo_night = excluded.demo_night`,
  ).run(run.key, run.day, run.prepared_at, run.ms, JSON.stringify(run.body), JSON.stringify(run.sources), run.demo_night ? 1 : 0);
}

export function setPushes(db: Db, key: string, day: LocalDate, pushes: number): void {
  db.prepare('UPDATE report_runs SET pushes = ? WHERE workflow_key = ? AND day = ?').run(pushes, key, day);
}

export function getRun(db: Db, key: string, day: LocalDate): ReportRun | null {
  const r = db.prepare(`${SELECT} WHERE workflow_key = ? AND day = ?`).get(key, day) as RunRaw | undefined;
  return r ? runOf(r) : null;
}

/** The newest stored run on or before a practice date. */
export function newestRun(db: Db, key: string, onOrBefore: LocalDate): ReportRun | null {
  const r = db.prepare(`${SELECT} WHERE workflow_key = ? AND day <= ? ORDER BY day DESC LIMIT 1`).get(key, onOrBefore) as RunRaw | undefined;
  return r ? runOf(r) : null;
}

/** The last 30 prepared days, newest first. */
export function listDays(db: Db, key: string): LocalDate[] {
  return db.prepare('SELECT day FROM report_runs WHERE workflow_key = ? ORDER BY day DESC LIMIT 30').pluck().all(key) as LocalDate[];
}

/** Rows and the pushes they counted, from `sinceDay` on (practice dates). */
export function countsSince(db: Db, key: string, sinceDay: LocalDate): { runs: number; pushes: number } {
  const r = db.prepare('SELECT COUNT(*) AS runs, COALESCE(SUM(pushes), 0) AS pushes FROM report_runs WHERE workflow_key = ? AND day >= ?').get(key, sinceDay) as { runs: number; pushes: number };
  return r;
}

/** A workflow's current name and settings, by SQL. */
export function workflowFacts(db: Db, key: string): { name: string; status: string; settings: unknown } | null {
  const r = db
    .prepare('SELECT w.name, w.status, v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = ?')
    .get(key) as { name: string; status: string; settings: string } | undefined;
  return r ? { name: r.name, status: r.status, settings: parseJson<unknown>(r.settings, null) } : null;
}

const teamOf = (db: Db, settings: unknown): DailyReport['team'] => {
  const key = (settings as { team_key?: unknown } | null)?.team_key;
  if (typeof key !== 'string') return null;
  const row = db.prepare('SELECT key, name FROM teams WHERE key = ?').get(key) as { key: string; name: string } | undefined;
  return row ?? null;
};

/** A stored run as the API reads it: the workflow's name and team, and the body with its names filled. */
export function reportOf(db: Db, run: ReportRun, kinds: readonly ReportKind[] = REPORT_KINDS): DailyReport | null {
  const kind = kinds.find((k) => k.key === run.key);
  if (!kind) return null;
  const wf = workflowFacts(db, run.key);
  return {
    key: run.key,
    name: wf?.name ?? kind.label,
    day: run.day,
    prepared_at: run.prepared_at,
    ms: run.ms,
    team: kind.audience === 'team' ? teamOf(db, wf?.settings) : null,
    sources: run.sources,
    demo_night: run.demo_night,
    body: kind.named(db, run.body),
  };
}

/** The newest report on or before a practice date (FD-58's Today card, FD-59). */
export function latestReport(db: Db, key: string, onOrBefore: LocalDate, kinds: readonly ReportKind[] = REPORT_KINDS): DailyReport | null {
  const run = newestRun(db, key, onOrBefore);
  return run ? reportOf(db, run, kinds) : null;
}

export function reportForDay(db: Db, key: string, day: LocalDate, kinds: readonly ReportKind[] = REPORT_KINDS): DailyReport | null {
  const run = getRun(db, key, day);
  return run ? reportOf(db, run, kinds) : null;
}
