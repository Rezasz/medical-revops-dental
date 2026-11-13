import { PRACTICE_TIME_ZONE, type DemoNotice } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import { localParts } from '../../lib/time.js';

// What "Includes demo history" counts (FD-78): the conversations history flagged and opened in [from, to), by
// created_at, and the calls it flagged and started there, by started_at. A patient's thread only: the callback items
// history closed are flagged too, and are not conversations a patient had. Null when nothing is flagged in the range, so
// a page with no demo rows shows no note. The notice names the range's own days: the first, and the last one inside it
// (the end is not included).
export function demoNotice(db: Db, from: Date, to: Date): DemoNotice | null {
  const a = from.toISOString();
  const b = to.toISOString();
  const conversations = db
    .prepare("SELECT COUNT(*) FROM conversations WHERE demo = 1 AND kind = 'patient' AND created_at >= ? AND created_at < ?")
    .pluck()
    .get(a, b) as number;
  const calls = db.prepare('SELECT COUNT(*) FROM calls WHERE demo = 1 AND started_at >= ? AND started_at < ?').pluck().get(a, b) as number;
  if (conversations === 0 && calls === 0) return null;
  return {
    from: localParts(from, PRACTICE_TIME_ZONE).date,
    to: localParts(new Date(to.getTime() - 1), PRACTICE_TIME_ZONE).date,
    conversations,
    calls,
  };
}
