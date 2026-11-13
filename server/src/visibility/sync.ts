// The visibility sync (FD-74): the `visibility` connector's scores and tracked questions into the mirror. One run per
// process at a time (a second call joins the running one), whether it comes from the daily tick, Refresh now or a
// question added or removed. Logs carry counts and error classes only, never a question's text.

import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { getPracticeProfile } from '../practice/profile.js';
import { claimDaily, releaseDaily } from '../workflows/daily.js';
import { recordFailure, storeSnapshot, syncState, visibilityConnector } from './store.js';

export const VISIBILITY_SYNC_EVERY_MS = 15 * 60_000;
/** The first tick after this practice time claims the day: the providers update overnight. */
const SYNC_AT = '06:15';
const SYNC_KEY = 'visibility:sync';
const TREND_DAYS = 84;

export type SyncOutcome = 'ok' | 'no_connector' | 'failed';

class SyncFailed extends Error {
  override name = 'SyncFailed';
}

const errClass = (err: unknown): string => (err instanceof SyncFailed ? err.message : err instanceof Error ? err.name : 'unknown');

const running = new WeakMap<Db, Promise<SyncOutcome>>();

/** Whether a sync is in flight over this database. */
export function visibilitySyncRunning(db: Db): boolean {
  return running.has(db);
}

/** Runs a sync, or joins the one already running over this database. Never throws for the connector. */
export function syncVisibility(deps: AppDeps, signal: AbortSignal): Promise<SyncOutcome> {
  const cur = running.get(deps.db);
  if (cur) return cur;
  const run = runSync(deps, signal).finally(() => running.delete(deps.db));
  running.set(deps.db, run);
  return run;
}

/**
 * A sync that starts after the caller's own write to the provider: one already running began before the write and may
 * not list it, so it is waited out first; the call then joins any run that started after, or starts one.
 */
export async function syncVisibilityAfterChange(deps: AppDeps, signal: AbortSignal): Promise<SyncOutcome> {
  await running.get(deps.db)?.catch(() => undefined);
  return syncVisibility(deps, signal);
}

async function runSync(deps: AppDeps, signal: AbortSignal): Promise<SyncOutcome> {
  const client = deps.connectors.forRole('visibility');
  if (!client) return 'no_connector';
  try {
    const scores = await client.call('get_scores', { days: TREND_DAYS }, signal);
    if (!scores.ok) throw new SyncFailed(scores.code);
    const queries = await client.call('list_tracked_queries', {}, signal);
    if (!queries.ok) throw new SyncFailed(queries.code);
    storeSnapshot(deps.db, { as_of: scores.value.as_of, scores: scores.value.scores, queries: queries.value.queries }, nowIso());
    deps.log.info({ scores: scores.value.scores.length, questions: queries.value.queries.length }, 'visibility synced');
    return 'ok';
  } catch (err) {
    // A shutdown that aborted the call is not the provider's fault: nothing is recorded. A call that ran out of time is.
    if (signal.aborted && (signal.reason as { name?: string } | undefined)?.name === 'AbortError') return 'failed';
    recordFailure(deps.db, errClass(err), nowIso());
    deps.log.warn({ err_class: errClass(err) }, 'visibility sync failed');
    return 'failed';
  }
}

/**
 * The job (started and stopped from jobs.ts): a timer every `everyMs` of real time (unref'd) syncs when it claims the
 * practice day's slot at 06:15, and a start with no data syncs once. `stop()` clears the timer, aborts a sync in flight
 * and waits for it, so the database outlives it.
 */
export function startVisibilitySync(deps: AppDeps, everyMs = VISIBILITY_SYNC_EVERY_MS): { stop(): Promise<void> } {
  const ctrl = new AbortController();
  let current: Promise<unknown> | null = null;
  const sync = (): Promise<SyncOutcome> => {
    const run = syncVisibility(deps, ctrl.signal);
    const tracked: Promise<unknown> = run
      .catch((err: unknown) => deps.log.warn({ err_class: errClass(err) }, 'visibility sync threw'))
      .finally(() => {
        if (current === tracked) current = null;
      });
    current = tracked;
    return run;
  };

  const tick = (): void => {
    if (ctrl.signal.aborted || current) return;
    let day: string;
    try {
      // No connector: nothing to claim, so the day stays free for the first tick after one is set up.
      if (!visibilityConnector(deps.db)) return;
      const at = clockNow();
      if (!claimDaily(deps.db, SYNC_KEY, SYNC_AT, at, getPracticeProfile(deps.db, deps.log))) return;
      day = localParts(at, PRACTICE_TIME_ZONE).date;
    } catch (err) {
      deps.log.warn({ err_class: errClass(err) }, 'visibility claim failed');
      return;
    }
    // A day whose sync did not land is given back, so the next tick that day tries again.
    void sync().then((outcome) => {
      if (outcome !== 'ok') releaseDaily(deps.db, SYNC_KEY, day);
    }, () => releaseDaily(deps.db, SYNC_KEY, day));
  };

  const timer = setInterval(tick, everyMs);
  timer.unref();
  try {
    if (syncState(deps.db).as_of === null && visibilityConnector(deps.db)) void sync();
  } catch (err) {
    deps.log.warn({ err_class: errClass(err) }, 'visibility start sync failed');
  }
  return {
    async stop() {
      clearInterval(timer);
      ctrl.abort();
      await current;
    },
  };
}
