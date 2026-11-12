// The daily report engine's types (FD-51, spec §6.5 pattern 4). A report kind is code: what it gathers, how a body is
// read back with names, and the counts-only line a push carries. It never contacts a patient.

import type { ReportSourceState } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';

export interface ReportKind<B = unknown> {
  /** = the workflow key */
  key: string;
  label: string;
  audience: 'team' | 'admins';
  /** the schedule may be set from 19:00 to 23:45 instead of 05:00 to 09:00 (PM consult 30) */
  evening?: true;
  /**
   * Gathers the body: ids, times and counts, never a name. A failing source is not a throw: its lines are empty and the
   * source is marked `ok: false`. A throw, or the signal aborting, means nothing is recorded.
   */
  build(deps: AppDeps, now: Date, signal: AbortSignal): Promise<{ body: B; sources: ReportSourceState[] }>;
  /** Fills the names from the mirror at read time; null where the row is gone. */
  named(db: Db, body: B): B;
  /** Counts only: "6 unconfirmed · 3 insurance unverified · 2h 10m open" */
  pushLine(body: B): string;
  /** The numbers the Workflows list card shows from the last body (the huddle's three tiles); none when absent. */
  figures?(body: B): { value: string; label: string }[];
}

/** `62` as "1h 2m", `130` as "2h 10m", `45` as "45m", `120` as "2h". */
export function minutesLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
}
