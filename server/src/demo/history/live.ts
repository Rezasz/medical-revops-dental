import type { DemoHistoryView } from '../../contracts.js';
import type { Db } from '../../db/core.js';

// The history run this process holds, per database. It sits apart from run.ts so that the night (which run.ts reads)
// can ask whether a history runs without importing run.ts back: night.ts and run.ts would otherwise be a cycle.

export interface RunningHistory {
  stop: AbortController;
  done: Promise<DemoHistoryView>;
}

/** A stored `running` that is not in here was a process that ended. */
export const runningHistory = new WeakMap<Db, RunningHistory>();
