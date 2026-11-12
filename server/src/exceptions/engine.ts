// The exception engine (FD-54, spec §6.5 pattern 3): for each `on` exception workflow it runs the check whose key is the
// workflow's key, each job by its schedule. A run never sends anything to a patient. State per job is `exception_runs`.

import { z } from 'zod';
import type { ParamField, PracticeProfile } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { nowIso, realNowMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { claimDaily } from '../workflows/daily.js';
import type { PatternEngine, TickBudget, WorkflowRecord } from '../workflows/types.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { exceptionLive } from './live.js';
import { getRunState, saveRunState, type RunState } from './store.js';
import type { CheckSchedule, ExceptionCheck } from './types.js';

type Team = { team_key: string };

const MINUTE_MS = 60_000;
/** A nightly run that failed is not resumed for this long, so a down connector is not asked every 30 seconds. */
const RETRY_AFTER_ERROR_MS = 5 * MINUTE_MS;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * The key-less schema the scheduler's tick parses a pattern 3 workflow with. It accepts any input that at least one check's
 * schema accepts and returns that input exactly as given, never one schema's output: a union returns the first fitting
 * schema's output, with that schema's defaults added, and the tick hands that output to the engine. An input no check
 * accepts is refused with the issues of the check listed first. `resolve` parses by key, so each check still sees its own
 * schema's output. With one check it is that check's schema.
 */
export function settingsOf(checks: readonly ExceptionCheck[]): z.ZodType<Team> {
  const [first, ...rest] = checks.map((c) => c.settings);
  if (!first) return z.never();
  if (rest.length === 0) return first;
  return z.custom<Team>().superRefine((input, ctx) => {
    if ([first, ...rest].some((s) => s.safeParse(input).success)) return;
    for (const issue of first.safeParse(input).error?.issues ?? []) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  });
}

const teamExists = (db: Db, key: string): boolean => db.prepare('SELECT 1 FROM teams WHERE key = ?').get(key) !== undefined;

/** The check for the workflow and its settings parsed with that check's own schema, or the class to record. */
function resolve<S extends Team>(db: Db, checks: readonly ExceptionCheck[], wf: WorkflowRecord<unknown>):
  { ok: true; check: ExceptionCheck<S>; settings: S } | { ok: false; errClass: 'unknown_check' | 'invalid_settings' | 'unknown_team' } {
  const check = checks.find((c) => c.key === wf.key) as ExceptionCheck<S> | undefined;
  if (!check) return { ok: false, errClass: 'unknown_check' };
  const parsed = check.settings.safeParse(wf.settings);
  if (!parsed.success) return { ok: false, errClass: 'invalid_settings' };
  if (!teamExists(db, parsed.data.team_key)) return { ok: false, errClass: 'unknown_team' };
  return { ok: true, check, settings: parsed.data };
}

function refuse(deps: AppDeps, wf: WorkflowRecord<unknown>, errClass: string): void {
  saveRunState(deps.db, wf.key, 'engine', { last_run_at: nowIso(), last_error_class: errClass });
  deps.log.warn({ workflow: wf.key, job: 'engine', err_class: errClass }, 'exception run refused');
}

/** One job, once, now. Records the result and logs one line: counts on success, the error class on a throw. */
async function runJob<S extends Team>(deps: AppDeps, check: ExceptionCheck<S>, wf: WorkflowRecord<S>, sch: CheckSchedule, now: Date, budget: TickBudget, signal: AbortSignal): Promise<void> {
  const started = realNowMs();
  try {
    const counts = await check.run(deps, wf, sch.job, now, budget, signal);
    saveRunState(deps.db, wf.key, sch.job, {
      last_run_at: now.toISOString(),
      last_ok_at: now.toISOString(),
      last_error_class: null,
      last_counts: JSON.stringify({ checked: counts.checked, failed: counts.failed, cleared: counts.cleared }),
      // A run cut by the budget is not done: the next tick continues it.
      ...(sch.kind === 'nightly' ? { run_done: counts.more ? 0 : 1 } : {}),
    });
    deps.log.info({ workflow: wf.key, job: sch.job, checked: counts.checked, failed: counts.failed, cleared: counts.cleared, ms: realNowMs() - started }, 'exception run');
  } catch (err) {
    saveRunState(deps.db, wf.key, sch.job, { last_run_at: now.toISOString(), last_error_class: classOf(err) });
    deps.log.error({ workflow: wf.key, job: sch.job, err_class: classOf(err) }, 'exception run failed');
  }
}

const dueAfter = (state: RunState | null, minutes: number, now: Date): boolean =>
  state?.last_run_at == null || now.getTime() >= Date.parse(state.last_run_at) + minutes * MINUTE_MS;

/** Whether the job runs at this tick: a nightly's claim (or its unfinished run), an interval that has passed. */
async function runsNow(db: Db, wf: WorkflowRecord<unknown>, sch: CheckSchedule, state: RunState | null, now: Date, profile: PracticeProfile): Promise<boolean> {
  if (sch.kind === 'open_hours') return isOpenAt(now, profile) && dueAfter(state, sch.every_minutes, now);
  if (sch.kind === 'every') return dueAfter(state, sch.every_minutes, now);
  if (state !== null && state.run_done === 0) {
    return state.last_error_class === null || dueAfter(state, RETRY_AFTER_ERROR_MS / MINUTE_MS, now);
  }
  if (!claimDaily(db, `exc:${wf.key}:${sch.job}`, sch.at, now, profile)) return false;
  saveRunState(db, wf.key, sch.job, { run_day: localParts(now, PRACTICE_TIME_ZONE).date, run_started_at: now.toISOString(), run_done: 0 });
  return true;
}

export function createExceptionEngine(checks: readonly ExceptionCheck[] = EXCEPTION_CHECKS): PatternEngine<Team> {
  const find = (key: string): ExceptionCheck | undefined => checks.find((c) => c.key === key);
  return {
    pattern: 'exception',
    settings: settingsOf(checks),

    // By key (FD-44's checkSettings): the check's own schema, and its team an existing one.
    settingsFor(key, db) {
      const check = find(key);
      if (!check) return null;
      return check.settings.refine((s) => teamExists(db, s.team_key), { path: ['team_key'], message: 'unknown_team' });
    },

    async tick(deps, wf, now, budget, signal) {
      if (wf.status !== 'on') return;
      const found = resolve(deps.db, checks, wf);
      if (!found.ok) return refuse(deps, wf, found.errClass);
      const profile = getPracticeProfile(deps.db);
      for (const sch of found.check.schedule(found.settings)) {
        // Past the deadline nothing starts, and no claim is taken: the next tick does the work.
        if (signal.aborted || realNowMs() >= budget.deadlineMs) return;
        if (!(await runsNow(deps.db, wf, sch, getRunState(deps.db, wf.key, sch.job), now, profile))) continue;
        await runJob(deps, found.check, { ...wf, settings: found.settings }, sch, now, budget, signal);
      }
    },

    live: (db, wf, now) => ({ pattern: 'exception', exception: exceptionLive(db, wf, now, checks) }),

    params(db, wf): readonly ParamField[] {
      return find(wf.key)?.params(db) ?? [];
    },

    figures(db, wf, now) {
      const live = exceptionLive(db, wf, now, checks);
      // A request check's items are requests someone made, not scan failures: "failed" would read 1 of 1 for one referral.
      const third = find(wf.key)?.requests ? { value: String(live.failed_7d), label: 'opened this week' } : { value: `${live.failed_7d} of ${live.checked_7d}`, label: 'failed' };
      return [
        { value: String(live.open), label: 'open' },
        { value: String(live.cleared_7d), label: 'cleared this week' },
        third,
      ];
    },
  };
}

export const exceptionEngine = createExceptionEngine();

/**
 * "Check now": every job of the workflow's check once, now, inside one tick budget, whatever its schedule. An off
 * workflow does nothing, even on demand. `ran` is the jobs run; the routes answer 404 or 409 before this is called.
 */
export async function runCheckNow(
  deps: AppDeps,
  wf: WorkflowRecord<unknown>,
  now: Date,
  signal: AbortSignal,
  checks: readonly ExceptionCheck[] = EXCEPTION_CHECKS,
): Promise<{ ran: number }> {
  if (wf.status !== 'on') return { ran: 0 };
  const found = resolve(deps.db, checks, wf);
  if (!found.ok) {
    refuse(deps, wf, found.errClass);
    return { ran: 0 };
  }
  const budget: TickBudget = { sends: 0, perWorkflow: 0, deadlineMs: realNowMs() + 25_000 };
  let ran = 0;
  for (const sch of found.check.schedule(found.settings)) {
    if (signal.aborted) break;
    await runJob(deps, found.check, { ...wf, settings: found.settings }, sch, now, budget, signal);
    ran += 1;
  }
  return { ran };
}
