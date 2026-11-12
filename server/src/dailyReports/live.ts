// The report pattern's live view (FD-51): the schedule in words, the next run, the last run's sources and the 7-day counts.
// Ids and counts only: never a name.

import { PRACTICE_TIME_ZONE, REPORT_WEEKDAYS, type PracticeProfile, type ReportLive, type ReportWeekday } from '../contracts.js';
import type { Db } from '../db/core.js';
import { addDays, localParts, weekdayOf, zonedInstant } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowRecord } from '../workflows/types.js';
import { opensOn } from './days.js';
import { countsSince, getRun, newestRun } from './store.js';

const cap = (s: string): string => (s[0]?.toUpperCase() ?? '') + s.slice(1);

/**
 * The settings as far as they are readable. A stored version that is not valid (an older shape, an empty object) must not
 * make a list or a page throw: it reads as no time, no days and no push.
 */
export function readableSettings(raw: unknown): { team_key: string | null; at: string | null; days: ReportWeekday[]; push: boolean } {
  const s = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    team_key: typeof s.team_key === 'string' ? s.team_key : null,
    at: typeof s.at === 'string' && /^\d{2}:\d{2}$/.test(s.at) ? s.at : null,
    days: REPORT_WEEKDAYS.filter((d) => Array.isArray(s.days) && s.days.includes(d)),
    push: s.push === 'on',
  };
}

/** "07:00 · Mon–Fri": a run of three or more days in a row is a range; fewer are listed. */
export function scheduleWords(at: string | null, days: readonly string[]): string {
  const idx = REPORT_WEEKDAYS.flatMap((d, i) => (days.includes(d) ? [i] : []));
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (idx[j + 1] === (idx[j] as number) + 1) j += 1;
    const names = idx.slice(i, j + 1).map((n) => cap(REPORT_WEEKDAYS[n] as string));
    if (names.length >= 3) parts.push(`${names[0]}–${names[names.length - 1]}`);
    else parts.push(...names);
    i = j + 1;
  }
  return `${at ?? '—'} · ${parts.length > 0 ? parts.join(', ') : 'no days'}`;
}

const SEARCH_DAYS = 14;

/**
 * The next run: the first day from today on that is in `days` and that the practice opens, at its time. Today's counts only
 * while it is not yet prepared: before its time that is the time, after it the report is due now. Null when off.
 */
function nextAt(db: Db, wf: WorkflowRecord<unknown>, s: ReturnType<typeof readableSettings>, now: Date, profile: PracticeProfile): string | null {
  if (wf.status !== 'on' || s.at === null) return null;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (!(s.days as readonly string[]).includes(weekdayOf(date)) || !opensOn(date, profile)) continue;
    const at = zonedInstant(date, s.at, PRACTICE_TIME_ZONE);
    if (i === 0) {
      if (getRun(db, wf.key, date)) continue;
      return (at.getTime() > now.getTime() ? at : now).toISOString();
    }
    return at.toISOString();
  }
  return null;
}

/** The next run of a report workflow, for the reads that show "next at". */
export const nextRunAt = (db: Db, wf: WorkflowRecord<unknown>, now: Date): string | null => nextAt(db, wf, readableSettings(wf.settings), now, getPracticeProfile(db));

export function reportLive(db: Db, wf: WorkflowRecord<unknown>, now: Date): ReportLive {
  const s = readableSettings(wf.settings);
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const last = newestRun(db, wf.key, today);
  const counts = countsSince(db, wf.key, addDays(today, -6));
  const teamName = s.team_key !== null ? ((db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(s.team_key) as string | undefined) ?? null) : null;
  return {
    at: now.toISOString(),
    schedule: scheduleWords(s.at, s.days),
    next_at: nextAt(db, wf, s, now, getPracticeProfile(db)),
    last: last ? { day: last.day, prepared_at: last.prepared_at, ms: last.ms, sources: last.sources } : null,
    runs_7d: counts.runs,
    pushes_7d: counts.pushes,
    delivery: { today_card: true, push: s.push, team: teamName },
  };
}
