// When the CRM syncs (spec §6.8 "Sync"): an incremental sync right after boot and then every CRM_SYNC_INTERVAL_MS, and
// a full one nightly at 02:00 practice time. Practice time comes from the clock, so a demo-time jump moves the nightly
// run with it. Never started under NODE_ENV=test; its timers never keep the process alive.

import { PRACTICE_TIME_ZONE, type SyncResult } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { nowMs } from '../lib/clock.js';
import { localParts, zonedInstant } from '../lib/time.js';
import { runFullSync, runIncrementalSync } from './sync.js';

export interface CrmRunners {
  full(deps: AppDeps, signal?: AbortSignal): Promise<SyncResult>;
  incremental(deps: AppDeps, signal?: AbortSignal): Promise<SyncResult>;
}

const NIGHTLY_AT = '02:00';
/** How often the nightly run is looked for: its start is at most this late. */
const NIGHTLY_CHECK_MS = 60_000;

/** `runners` is a seam for the scheduler's own tests; the app passes none. */
export function startCrmScheduler(
  deps: AppDeps,
  runners: CrmRunners = { full: runFullSync, incremental: runIncrementalSync },
): { stop(): Promise<void> } {
  if (deps.env.NODE_ENV === 'test') return { stop: async () => {} };

  let running: Promise<void> | null = null;
  let runningKind: 'full' | 'incremental' | null = null;
  let fullWaiting = false;
  // A nightly full that found the lock busy (an admin's run, say): tried again at every check until it runs. Cleared
  // when a full starts, so checks made while it runs never start a second one that night.
  let fullDue = false;
  let stopped = false;
  let lastCheck = nowMs();
  // Every run the scheduler starts gets this signal; stop() aborts it, so shutdown never waits out a long run.
  const shutdown = new AbortController();

  function run(kind: 'full' | 'incremental'): void {
    if (stopped) return;
    if (running) {
      // An incremental that finds a run going is not needed; a nightly full waits for its turn, unless a full is the
      // run going (or already waiting): one full a night.
      if (kind === 'full' && runningKind !== 'full') fullWaiting = true;
      return;
    }
    if (kind === 'full') fullDue = false;
    runningKind = kind;
    running = runners[kind](deps, shutdown.signal)
      .then(
        (result) => {
          if (kind === 'full' && result.error_class === 'busy') fullDue = true;
        },
        // The runners answer failures as results; anything thrown is logged by class only.
        (err: unknown) => deps.log.error({ kind, err_class: err instanceof Error ? err.name : 'error' }, 'crm sync run failed'),
      )
      .finally(() => {
        running = null;
        runningKind = null;
        if (fullWaiting && !stopped) {
          fullWaiting = false;
          run('full');
        }
      });
  }

  function checkNightly(): void {
    const at = nowMs();
    const today = localParts(new Date(at), PRACTICE_TIME_ZONE).date;
    const due = zonedInstant(today, NIGHTLY_AT, PRACTICE_TIME_ZONE).getTime();
    if ((lastCheck < due && due <= at) || fullDue) run('full');
    lastCheck = at;
  }

  const first = setTimeout(() => run('incremental'), 0);
  const incremental = setInterval(() => run('incremental'), deps.env.CRM_SYNC_INTERVAL_MS);
  const nightly = setInterval(checkNightly, NIGHTLY_CHECK_MS);
  for (const timer of [first, incremental, nightly]) timer.unref();

  return {
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(incremental);
      clearInterval(nightly);
      shutdown.abort();
      // Only its own run: one an admin started (POST /api/crm/sync) is the routes' to abort and wait for, on close.
      await running;
    },
  };
}
