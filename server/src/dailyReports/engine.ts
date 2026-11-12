// The report engine (FD-51, spec §6.5 pattern 4 "Daily report"): for each `on` report workflow, on a day in its `days`
// that the practice opens, once its time has come, it prepares the report once and stores a snapshot of ids and counts.
// It is delivered as a Today card and an optional push to the team; it never contacts a patient. A build that fails records
// nothing and gives the day back, so the next tick that day tries again; a failed push leaves the prepared day as it is.

import { z } from 'zod';
import {
  PRACTICE_TIME_ZONE,
  REPORT_WEEKDAYS,
  type DailyReport,
  type ParamField,
  type PushMessage,
  type ReportSettings,
} from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { readNight } from '../demo/night.js';
import type { AppDeps } from '../deps.js';
import { realNowMs } from '../lib/clock.js';
import { localParts, type LocalDate } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { claimDaily, releaseDaily } from '../workflows/daily.js';
import type { PatternEngine, TickBudget, WorkflowRecord } from '../workflows/types.js';
import { REPORT_KINDS } from './kinds.js';
import { opensOn } from './days.js';
import { reportLive } from './live.js';
import { getRun, newestRun, reportOf, saveRun, setPushes } from './store.js';
import type { ReportKind } from './types.js';

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

// ───────────── settings ─────────────

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const quarterHours = (from: number, to: number): string[] => {
  const out: string[] = [];
  for (let m = from; m <= to; m += 15) out.push(hhmm(m));
  return out;
};

/** The times a kind may run at: quarter hours from 05:00 to 09:00, and from 19:00 to 23:45 for an evening kind. */
export function timesFor(kind: Pick<ReportKind, 'evening'>): string[] {
  return [...quarterHours(5 * 60, 9 * 60), ...(kind.evening ? quarterHours(19 * 60, 23 * 60 + 45) : [])];
}

const teamExists = (db: Db, key: string): boolean => db.prepare('SELECT 1 FROM teams WHERE key = ?').get(key) !== undefined;

const dayList = z.array(z.enum(REPORT_WEEKDAYS)).min(1).max(REPORT_WEEKDAYS.length);
const unique = (days: readonly string[]): boolean => new Set(days).size === days.length;

/**
 * The strict schema one kind's workflow settings are checked with: its `team_key` an existing team (and exactly null for
 * an admins kind), `at` one of the kind's quarter hours, `days` a non-empty set, `push` on or off.
 */
export function reportSettingsFor(kind: ReportKind, db: Db): z.ZodType<ReportSettings> {
  const times = timesFor(kind);
  const base = {
    at: z.string().refine((t) => times.includes(t)),
    days: dayList.refine(unique),
    push: z.enum(['on', 'off']),
  };
  if (kind.audience === 'admins') return z.strictObject({ team_key: z.null(), ...base });
  return z.strictObject({ team_key: z.string().min(1).max(48).refine((k) => teamExists(db, k), { message: 'unknown_team' }), ...base });
}

/** What the scheduler's tick parses with, no key to go by: the loosest valid shape. Each tick re-parses by key. */
const looseSettings: z.ZodType<ReportSettings> = z.strictObject({
  team_key: z.string().min(1).max(48).nullable(),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: dayList.refine(unique),
  push: z.enum(['on', 'off']),
});

// ───────────── prepare ─────────────

/** Rejects when the signal aborts, so a build that ignores its signal is still not waited for. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // The dropped work may fail later; that is not an unhandled rejection.
  work.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

export class ReportError extends Error {
  override name = 'ReportError';
  constructor(readonly code: 'unknown_report') {
    super(code);
  }
}

/**
 * Builds the report for the practice day `now` falls on and replaces that day's row, logging one line: the key, the day, the
 * milliseconds and each source's id with `ok`; or, on a throw, the error class (the row is then not written). Returns the
 * stored body too, since a push is made from the counts, never from the body with names.
 */
async function prepare(deps: AppDeps, key: string, now: Date, signal: AbortSignal, kinds: readonly ReportKind[]): Promise<{ report: DailyReport; kind: ReportKind; raw: unknown; day: LocalDate }> {
  const kind = kinds.find((k) => k.key === key);
  if (!kind) throw new ReportError('unknown_report');
  const day = localParts(now, PRACTICE_TIME_ZONE).date;
  const started = realNowMs();
  try {
    const built = await untilAborted(kind.build(deps, now, signal), signal);
    const ms = Math.max(0, realNowMs() - started);
    saveRun(deps.db, {
      key,
      day,
      prepared_at: now.toISOString(),
      ms,
      body: built.body,
      sources: built.sources,
      demo_night: readNight(deps.db)?.state === 'running',
    });
    deps.log.info({ workflow: key, day, ms, sources: built.sources.map((s) => ({ id: s.id, ok: s.ok })) }, 'daily report');
    const run = getRun(deps.db, key, day);
    const report = run ? reportOf(deps.db, run, kinds) : null;
    if (!report) throw new ReportError('unknown_report');
    return { report, kind, raw: built.body, day };
  } catch (err) {
    deps.log.error({ workflow: key, day, err_class: classOf(err) }, 'daily report failed');
    throw err;
  }
}

/** Prepares one report now ("Prepare now" and the engine): the day's row is replaced. Throws what the build threw. */
export async function prepareReport(deps: AppDeps, key: string, now: Date, signal: AbortSignal, kinds: readonly ReportKind[] = REPORT_KINDS): Promise<DailyReport> {
  return (await prepare(deps, key, now, signal, kinds)).report;
}

// ───────────── delivery ─────────────

/** The devices a push reached: one call per active member of the team, or one for the owner's devices for an admins kind. */
async function push(deps: AppDeps, kind: ReportKind, settings: ReportSettings, report: DailyReport, raw: unknown): Promise<number> {
  const message: PushMessage = { title: report.name, body: kind.pushLine(raw), url: '/today', tag: `report:${kind.key}` };
  if (kind.audience === 'admins') return deps.notifier.notify({ role: 'admin' }, message);
  const team = listTeams(deps.db).find((t) => t.key === settings.team_key);
  const active = deps.db.prepare('SELECT 1 FROM agents WHERE id = ? AND active = 1').pluck();
  let reached = 0;
  for (const m of team?.members ?? []) {
    if (active.get(m.staff_id) === undefined) continue;
    reached += await deps.notifier.notify({ role: 'agent', agent_id: m.staff_id }, message);
  }
  return reached;
}

// ───────────── the engine ─────────────

function refuse(deps: AppDeps, wf: WorkflowRecord<unknown>, errClass: string): void {
  deps.log.warn({ workflow: wf.key, err_class: errClass }, 'daily report refused');
}

export function createReportEngine(kinds: readonly ReportKind[] = REPORT_KINDS): PatternEngine<ReportSettings> {
  const find = (key: string): ReportKind | undefined => kinds.find((k) => k.key === key);
  return {
    pattern: 'report',
    settings: looseSettings,

    // By key (FD-44's checkSettings): the kind's own schema, and null for a key with no kind.
    settingsFor(key, db) {
      const kind = find(key);
      return kind ? reportSettingsFor(kind, db) : null;
    },

    async tick(deps, wf, now, budget, signal) {
      if (wf.status !== 'on') return;
      const kind = find(wf.key);
      if (!kind) return refuse(deps, wf, 'unknown_kind');
      const parsed = reportSettingsFor(kind, deps.db).safeParse(wf.settings);
      if (!parsed.success) return refuse(deps, wf, parsed.error.issues.some((i) => i.message === 'unknown_team') ? 'unknown_team' : 'invalid_settings');
      const settings = parsed.data;
      const profile = getPracticeProfile(deps.db);
      const { date, weekday } = localParts(now, PRACTICE_TIME_ZONE);
      if (!(settings.days as readonly string[]).includes(weekday) || !opensOn(date, profile)) return;
      // Past the deadline nothing starts and no claim is taken: the next tick does the work.
      if (signal.aborted || realNowMs() >= budget.deadlineMs) return;
      const claim = `rep:${wf.key}`;
      if (!claimDaily(deps.db, claim, settings.at, now, profile)) return;
      // A build never holds the tick past its deadline: it is aborted there, and that is a failed build.
      const limit = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, budget.deadlineMs - realNowMs()))]);
      let done: Awaited<ReturnType<typeof prepare>>;
      try {
        done = await prepare(deps, wf.key, now, limit, kinds);
      } catch (err) {
        // Already logged by `prepare`. Only a failed build gives the day back: nothing was stored.
        releaseDaily(deps.db, claim, date);
        if (!(err instanceof Error)) throw err;
        return;
      }
      if (settings.push !== 'on') return;
      // The row is stored, so the day stays prepared whatever the push does: re-preparing would push the first members twice.
      try {
        setPushes(deps.db, wf.key, done.day, await push(deps, kind, settings, done.report, done.raw));
      } catch (err) {
        deps.log.error({ workflow: wf.key, day: done.day, err_class: classOf(err) }, 'daily report push failed');
        if (!(err instanceof Error)) throw err;
      }
    },

    live: (db, wf, now) => ({ pattern: 'report', report: reportLive(db, wf, now) }),

    params(db, wf): readonly ParamField[] {
      const kind = find(wf.key);
      if (!kind) return [];
      const s = wf.settings as Partial<ReportSettings> | undefined;
      const fields: ParamField[] = [];
      if (kind.audience === 'team') {
        fields.push({ name: 'team_key', label: 'Team that reads it', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: s?.team_key ?? listTeams(db)[0]?.key ?? '' });
      }
      fields.push(
        { name: 'at', label: 'Prepared at', type: 'enum', options: timesFor(kind).map((t) => ({ value: t, label: t })), default: s?.at ?? '07:00' },
        { name: 'days', label: 'Days', type: 'multi', options: REPORT_WEEKDAYS.map((d) => ({ value: d, label: d[0]?.toUpperCase() + d.slice(1) })), default: s?.days ?? ['mon', 'tue', 'wed', 'thu', 'fri'] },
        { name: 'push', label: 'Push notification', type: 'enum', options: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], default: s?.push ?? 'on' },
      );
      return fields;
    },

    // The schedule, when it was last prepared, and the kind's own numbers from that body (the huddle's three tiles).
    figures(db, wf, now) {
      const last = newestRun(db, wf.key, localParts(now, PRACTICE_TIME_ZONE).date);
      const at = last ? localParts(new Date(last.prepared_at), PRACTICE_TIME_ZONE) : null;
      const word = (w: string): string => (w[0]?.toUpperCase() ?? '') + w.slice(1);
      return [
        { value: reportLive(db, wf, now).schedule, label: 'schedule' },
        { value: at ? `${word(at.weekday)} ${at.time}` : 'not yet', label: 'last prepared' },
        ...(last ? (find(wf.key)?.figures?.(last.body) ?? []) : []),
      ];
    },
  };
}

export const reportEngine = createReportEngine();
