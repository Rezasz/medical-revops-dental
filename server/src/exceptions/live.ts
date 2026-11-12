// The exception pattern's live view (FD-54): counts from the rows, the items and their events over the last 7 days, and
// where the check's jobs stand. Codes, ids and counts only: never a name, a carrier or a date of birth.

import { PRACTICE_TIME_ZONE, type ExceptionLive } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { getPromiseTargets, promiseState } from '../conversations/promises.js';
import type { Db } from '../db/core.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { nextOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowRecord } from '../workflows/types.js';
import { EXCEPTION_ACTIONS } from './actions.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { scheduleWords } from './labels.js';
import { getRunState } from './store.js';
import type { CheckSchedule, ExceptionCheck } from './types.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

function nextRun(db: Db, key: string, jobs: readonly CheckSchedule[], now: Date): string | null {
  const profile = getPracticeProfile(db);
  let best: number | null = null;
  for (const j of jobs) {
    const state = getRunState(db, key, j.job);
    let at: Date;
    try {
      if (j.kind === 'nightly') {
        const today = localParts(now, PRACTICE_TIME_ZONE).date;
        const tonight = zonedInstant(today, j.at, PRACTICE_TIME_ZONE);
        at = state?.run_done === 0 ? now : tonight.getTime() > now.getTime() ? tonight : zonedInstant(addDays(today, 1), j.at, PRACTICE_TIME_ZONE);
      } else {
        const after = state?.last_run_at ? Date.parse(state.last_run_at) + j.every_minutes * MINUTE_MS : now.getTime();
        const from = new Date(Math.max(after, now.getTime()));
        at = j.kind === 'open_hours' ? nextOpenAt(from, profile) : from;
      }
    } catch {
      continue; // a profile that never opens has no next run
    }
    best = best === null ? at.getTime() : Math.min(best, at.getTime());
  }
  return best === null ? null : new Date(best).toISOString();
}

/** A check with its own store counts itself (`check.live`); every other check is counted from `exception_checks` and the events. */
export function exceptionLive(db: Db, wf: WorkflowRecord<unknown>, now: Date, checks: readonly ExceptionCheck[] = EXCEPTION_CHECKS): ExceptionLive {
  const check = checks.find((c) => c.key === wf.key);
  if (check?.live) return check.live(db, now);
  const key = wf.key;
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const count = (sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;
  const grouped = (field: string, extra: string): Record<string, number> => {
    const rows = db
      .prepare(
        `SELECT json_extract(detail, '$.${field}') AS k, COUNT(*) AS n FROM conversation_events
         WHERE type = 'exception' AND at >= ? AND json_extract(detail, '$.check') = ? AND ${extra} GROUP BY k`,
      )
      .all(since, key) as { k: string | null; n: number }[];
    return Object.fromEntries(rows.filter((r) => r.k !== null).map((r) => [r.k as string, r.n]));
  };
  const raised = "json_extract(detail, '$.outcome') = 'raised'";
  // A clearing event has an outcome and no action; the action's own event repeats the outcome, so it is left out.
  const cleared = "json_extract(detail, '$.outcome') != 'raised' AND json_extract(detail, '$.action') IS NULL";
  const by_reason = grouped('reason', raised);
  const by_outcome = grouped('outcome', cleared);

  const profile = getPracticeProfile(db);
  const targets = getPromiseTargets(db);
  const openRows = db
    .prepare(
      `SELECT c.id, e.data FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id
       WHERE e.check_key = ? AND c.kind = 'operations' AND c.status != 'resolved'`,
    )
    .all(key) as { id: number; data: string }[];
  let at_risk = 0;
  const failing: Record<string, number> = {};
  for (const r of openRows) {
    const item = getConversation(db, r.id);
    if (!item) continue;
    const teamKey = item.team_id === null ? null : ((db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(item.team_id) as string | undefined) ?? null);
    if (['at_risk', 'breached'].includes(promiseState({ ...item, team_key: teamKey }, now, profile, targets).state)) at_risk += 1;
    try {
      const line = (JSON.parse(r.data) as { line?: unknown }).line;
      if (typeof line === 'string') failing[line] = (failing[line] ?? 0) + 1;
    } catch {
      // data is written by code as JSON; a row that is not simply counts on no line
    }
  }

  const settings = check?.settings.safeParse(wf.settings);
  const jobs = check && settings?.success ? check.schedule(settings.data) : [];
  const last = db.prepare('SELECT last_run_at, last_error_class FROM exception_runs WHERE check_key = ? AND last_run_at IS NOT NULL ORDER BY last_run_at DESC LIMIT 1').get(key) as
    | { last_run_at: string; last_error_class: string | null }
    | undefined;
  const connected = (check?.roles ?? []).every((role) => count("SELECT COUNT(*) FROM integrations WHERE kind = 'connector' AND role = ? AND enabled = 1", role) > 0);

  return {
    at: now.toISOString(),
    check: key,
    schedule: scheduleWords(jobs.map((j) => ({ kind: j.kind, ...(j.kind === 'nightly' ? { at: j.at } : { every_minutes: j.every_minutes }) }))),
    connected,
    last_run_at: last?.last_run_at ?? null,
    last_error_class: last?.last_error_class ?? null,
    next_run_at: nextRun(db, key, jobs, now),
    checked_7d: count('SELECT COUNT(*) FROM exception_checks WHERE check_key = ? AND checked_at >= ?', key, since),
    failed_7d: count(`SELECT COUNT(*) FROM conversation_events WHERE type = 'exception' AND at >= ? AND json_extract(detail, '$.check') = ? AND ${raised}`, since, key),
    open: openRows.length,
    at_risk,
    cleared_7d: Object.values(by_outcome).reduce((a, b) => a + b, 0),
    by_reason,
    by_outcome,
    lines: (check?.lines ?? []).map((l) => ({ id: l.id, label: l.label, how: l.how, failing_open: failing[l.id] ?? 0 })),
    actions: EXCEPTION_ACTIONS.filter((a) => a.checks.includes(key)).map((a) => ({ name: a.name, label: a.label })),
  };
}
