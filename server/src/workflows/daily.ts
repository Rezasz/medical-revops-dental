// A daily job's slot (FD-51, FD-54), in its own module so the scheduler, the engines and the pattern engines that need it
// share no import cycle: this file imports nothing from them.

import { PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { localParts, type LocalDate, type LocalTime } from '../lib/time.js';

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

/** Gives a claimed day back (a build that failed): that key's row for that day only, so the next tick that day claims it again. */
export function releaseDaily(db: Db, key: string, day: LocalDate): void {
  db.prepare('DELETE FROM workflow_daily WHERE key = ? AND day = ?').run(key, day);
}
