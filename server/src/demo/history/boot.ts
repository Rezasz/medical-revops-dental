import type { DemoHistoryView } from '../../contracts.js';
import type { AppDeps } from '../../deps.js';
import { syncCursor } from '../../crm/store.js';
import { DEFAULT_DAYS } from './mix.js';
import { generateHistory, historyState } from './run.js';

// First boot (FD-78): a fictional Atlantic install with DEMO_HISTORY=on and no history yet writes it by itself, once
// FD-18's first full sync has put the practice's patients and bookings in the mirror: the history reads them. The check is
// every 60 seconds on a timer that never keeps the process alive, and it stops for good at the first of: the run's start,
// or a history that is there (the route or the CLI began one). A history that reads `interrupted` (a restart, such as a
// deploy, stopped it part-way) is resumed from `done_through`, with its stored seed and window, under the same conditions:
// first boot is meant to leave a full history, and a partial one that nobody notices is not that. A `failed` one is left for
// an admin's POST or the CLI: a failure is deterministic (same seed, same context), so a retry at every start would fail the
// same way. `opts` is for tests (a short interval and window); production passes none. `buildTestApp` never calls it.

const CHECK_MS = 60_000;

/** The days written so far, from the window's first day to `done_through`, both included. */
function doneDays(view: DemoHistoryView): number {
  if (view.from === null || view.done_through === null) return 0;
  return Math.round((Date.parse(`${view.done_through}T00:00:00Z`) - Date.parse(`${view.from}T00:00:00Z`)) / 86_400_000) + 1;
}

export function startHistoryOnBoot(deps: AppDeps, opts: { everyMs?: number; days?: number } = {}): { stop(): Promise<void> } {
  const { db, env, log } = deps;
  if (env.DATA_MODE !== 'fictional' || env.INSTALL_PROFILE !== 'atlantic' || env.DEMO_HISTORY !== 'on') return { stop: async () => {} };

  const stop = new AbortController();
  let run: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const clear = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  const check = (): void => {
    if (stop.signal.aborted) return clear();
    // Something is there already (a run, a finished history, one that failed): this job has nothing left to do, but an
    // interrupted one, which it resumes
    const view = historyState(db);
    if (view.state !== 'none' && view.state !== 'interrupted') return clear();
    if (syncCursor(db).fullSyncedAt === null) return;
    clear();
    // Days and counts only: the rows hold fictional patients, and the log never names one. An interrupted row that wrote no day
    // (a crash before day 1) has nothing to resume: generateHistory starts it afresh over the window asked for, so it is a start.
    const days = opts.days ?? DEFAULT_DAYS;
    if (view.state === 'interrupted' && view.done_through !== null) log.info({ days: view.days, done_days: doneDays(view), counts: view.counts }, 'demo history resumed at boot');
    else log.info({ days }, 'demo history started at boot');
    run = generateHistory(deps, { seed: env.DEMO_HISTORY_SEED, days, actor: { kind: 'system' }, signal: stop.signal }).then(
      () => undefined,
      // A refusal (HistoryBlockedError) or a bad window: the run's own errors are saved in its state, never thrown
      (err: unknown) => log.warn({ err_class: err instanceof Error ? err.constructor.name : 'Error' }, 'demo history did not start at boot'),
    );
  };

  timer = setInterval(check, opts.everyMs ?? CHECK_MS);
  timer.unref();
  check();

  return {
    async stop() {
      clear();
      stop.abort();
      // A running history stops between days and is saved as interrupted, so the database outlives its last write
      await run;
    },
  };
}
