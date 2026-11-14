// What the survey's answers add up to (FD-84, spec §6.11): FD-79's Satisfaction column reads satisfactionBy, and the
// Settings card reads the 30-day count. Aggregates only, over the demo history's answers too (its note labels them).

import type { Db } from '../db/core.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** "In the last 30 days", as the Settings card words it. */
const ANSWERED_DAYS = 30;

/**
 * The average score and the number of answers per `handled_by`, over the answered rows whose thread was resolved in
 * [from, to). A handler with no answer has no entry.
 */
export function satisfactionBy(db: Db, from: Date, to: Date): Map<string, { average: number; answers: number }> {
  const rows = db
    .prepare(
      `SELECT handled_by, AVG(score) AS average, COUNT(*) AS answers FROM survey_requests
        WHERE state = 'answered' AND resolved_at >= ? AND resolved_at < ? GROUP BY handled_by`,
    )
    .all(from.toISOString(), to.toISOString()) as { handled_by: string; average: number; answers: number }[];
  return new Map(rows.map((r) => [r.handled_by, { average: r.average, answers: r.answers }]));
}

/** Answers given in the last 30 days before `now`. */
export function answeredLast30Days(db: Db, now: Date): number {
  const since = new Date(now.getTime() - ANSWERED_DAYS * DAY_MS).toISOString();
  return db.prepare("SELECT COUNT(*) FROM survey_requests WHERE state = 'answered' AND answered_at > ?").pluck().get(since) as number;
}
