// The workflow scheduler (spec §6.5 "Scheduler"): one per AppDeps (deps.scheduler); start() ticks every 30 s of real
// time and tests never start it. Each tick reads now() once, so demo time moves it, and runs the `on` workflows' engines,
// cadences first in CADENCE_PRIORITY order, so FD-16's rule 8 keeps the higher priority's day. One workflow's error is
// logged (id and error class) without stopping the others. A tick() during a tick waits for it, then runs once more;
// stop() waits for the running tick.

import { CADENCE_PRIORITY, PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow, nowIso, realNowMs } from '../lib/clock.js';
import { localParts, type LocalTime } from '../lib/time.js';
import { AUDIENCES } from './audiences.js';
import { PATTERN_ENGINES } from './engines.js';
import { listWorkflows } from './store.js';
import type { AudienceDef, PatternEngine, Scheduler, TickBudget, WorkflowRecord } from './types.js';

export type { Scheduler };

export const TICK_INTERVAL_MS = 30_000;
export const TICK_SENDS = 20;
export const WORKFLOW_SENDS = 10;
export const TICK_DEADLINE_MS = 25_000;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** Cadences first, highest priority first, then the other patterns; ties by id. */
function order(a: WorkflowRecord, b: WorkflowRecord): number {
  const rank = (w: WorkflowRecord): number => (w.kind !== null ? CADENCE_PRIORITY.indexOf(w.kind) : CADENCE_PRIORITY.length);
  return rank(a) - rank(b) || a.id - b.id;
}

export function createScheduler(
  deps: AppDeps,
  opts: { intervalMs?: number; audiences?: readonly AudienceDef[]; engines?: readonly PatternEngine[] } = {},
): Scheduler {
  const engines = opts.engines ?? PATTERN_ENGINES;
  const abort = new AbortController();
  let chain: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let timer: NodeJS.Timeout | null = null;

  async function runTick(): Promise<{ workflows: number; sends: number; ms: number }> {
    const started = realNowMs();
    const at = clockNow();
    const budget: TickBudget = { sends: TICK_SENDS, perWorkflow: WORKFLOW_SENDS, deadlineMs: started + TICK_DEADLINE_MS };
    const on = listWorkflows(deps.db)
      .filter((w) => w.status === 'on')
      .sort(order);
    let workflows = 0;
    for (const wf of on) {
      if (abort.signal.aborted) break;
      const engine = engines.find((e) => e.pattern === wf.pattern);
      if (!engine) continue;
      const settings = engine.settings.safeParse(wf.settings);
      if (!settings.success) {
        deps.log.warn({ workflow_id: wf.id, reason: 'settings' }, 'workflow tick');
        continue;
      }
      workflows += 1;
      try {
        await engine.tick(deps, { ...wf, settings: settings.data }, at, budget, abort.signal);
      } catch (err) {
        deps.log.error({ workflow_id: wf.id, err_class: classOf(err) }, 'workflow tick failed');
      }
    }
    return { workflows, sends: TICK_SENDS - budget.sends, ms: realNowMs() - started };
  }

  function tick(): Promise<{ workflows: number; sends: number; ms: number }> {
    queued += 1;
    const next = chain.then(runTick, runTick).finally(() => {
      queued -= 1;
    });
    chain = next.catch(() => {});
    return next;
  }

  const scheduler: Scheduler = {
    audiences: opts.audiences ?? AUDIENCES,
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        // The timer never piles ticks up behind a slow one.
        if (queued === 0) tick().catch((err: unknown) => deps.log.error({ err_class: classOf(err) }, 'workflow tick failed'));
      }, opts.intervalMs ?? TICK_INTERVAL_MS);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      abort.abort();
      await chain;
    },
  };
  return scheduler;
}

/**
 * A daily job's slot (FD-51, FD-54): true once per practice day once its time has come, and once after a jump of
 * several days. One conditional upsert, so two processes never both take a day.
 */
export function claimDaily(db: Db, key: string, at: LocalTime, now: Date, _profile: PracticeProfile): boolean {
  const local = localParts(now, PRACTICE_TIME_ZONE);
  if (local.time < at) return false;
  const info = db
    .prepare('INSERT INTO workflow_daily (key, day, at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET day = excluded.day, at = excluded.at WHERE workflow_daily.day < excluded.day')
    .run(key, local.date, nowIso());
  return info.changes === 1;
}
