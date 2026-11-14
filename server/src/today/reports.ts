// The morning huddle and this morning's other reports on Today (plan FD-122), and the engines' line for them. Reads only.
// `today/` reads FD-51's report store, kinds and schedule; nothing in `dailyReports/` imports `today/`.

import { isAdmin } from '../auth/roles.js';
import { PRACTICE_TIME_ZONE, type EngineState, type IsoTime, type SessionUser, type TodayExtras } from '../contracts.js';
import { REPORT_KINDS } from '../dailyReports/kinds.js';
import { nextRunAt, readableSettings } from '../dailyReports/live.js';
import { getRun, latestReport } from '../dailyReports/store.js';
import type { ReportKind } from '../dailyReports/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { localParts } from '../lib/time.js';
import { getWorkflow } from '../workflows/store.js';

export const HUDDLE_KEY = 'morning_huddle';

/** An admins kind is read by the owner and admins only (the huddle's too, should its kind say so). */
const mayRead = (kind: ReportKind, user: SessionUser): boolean => kind.audience !== 'admins' || isAdmin(user);

/** "7:00 AM" from an instant, in practice time. */
function clock12(at: Date): string {
  const time = localParts(at, PRACTICE_TIME_ZONE).time;
  const h = Number(time.slice(0, 2));
  return `${h % 12 === 0 ? 12 : h % 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`;
}

type MorningReports = Pick<TodayExtras, 'huddle' | 'huddle_at' | 'reports'>;

/**
 * The huddle prepared on today's practice date (demo time included: `now` is the practice clock) with its names filled, and
 * today's prepared reports of the other `on` report workflows the viewer may read, each with its kind's counts-only push line.
 */
export function morningReports(db: Db, log: AppDeps['log'], user: SessionUser, now: Date, kinds: readonly ReportKind[] = REPORT_KINDS): MorningReports {
  const today = localParts(now, PRACTICE_TIME_ZONE).date;

  const huddleKind = kinds.find((k) => k.key === HUDDLE_KEY);
  const huddleReadable = huddleKind !== undefined && mayRead(huddleKind, user);
  const latest = huddleReadable ? latestReport(db, HUDDLE_KEY, today, kinds) : null;
  const wf = huddleReadable ? getWorkflow(db, HUDDLE_KEY) : null;
  const huddleAt = wf?.pattern === 'report' && wf.status === 'on' ? readableSettings(wf.settings).at : null;

  const reports: TodayExtras['reports'] = [];
  for (const kind of kinds) {
    if (kind.key === HUDDLE_KEY || !mayRead(kind, user)) continue;
    const other = getWorkflow(db, kind.key);
    if (!other || other.pattern !== 'report' || other.status !== 'on') continue;
    const run = getRun(db, kind.key, today);
    if (!run) continue;
    try {
      reports.push({ key: kind.key, name: other.name, prepared_at: run.prepared_at, line: kind.pushLine(run.body) });
    } catch (err) {
      // A stored body this kind cannot read leaves its row out, and it must not take Today down; the class says which.
      log.warn({ report: kind.key, err_class: err instanceof Error ? err.name : typeof err }, 'morning report line failed');
    }
  }
  reports.sort((a, b) => Date.parse(a.prepared_at) - Date.parse(b.prepared_at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  return { huddle: latest !== null && latest.day === today ? (latest as MorningReports['huddle']) : null, huddle_at: huddleAt, reports };
}

// ───────────── the engines' line ─────────────

/** What the "Morning huddle and reports" line reads: the huddle workflow's state and the words for its detail. */
export interface HuddleFacts {
  state: 'on' | 'off' | 'none';
  /** "Prepared 7:00 AM", "Next 7:00 AM" or "Due now" while on; the banner while off */
  detail: string | null;
}

export function huddleFacts(db: Db, now: Date): HuddleFacts {
  const wf = getWorkflow(db, HUDDLE_KEY);
  if (!wf || wf.pattern !== 'report' || wf.status === 'archived') return { state: 'none', detail: null };
  if (wf.status === 'off') return { state: 'off', detail: (db.prepare('SELECT banner FROM workflows WHERE id = ?').pluck().get(wf.id) as string | null | undefined) ?? null };
  const run = getRun(db, HUDDLE_KEY, localParts(now, PRACTICE_TIME_ZONE).date);
  if (run) return { state: 'on', detail: `Prepared ${clock12(new Date(run.prepared_at))}` };
  // Not prepared yet: the schedule's next time, which is today's while it has not passed and the next open day's after.
  const next: IsoTime | null = nextRunAt(db, wf, now);
  if (next === null) return { state: 'on', detail: null };
  // The schedule's time has passed with no report: it is due now, not "next" at a time already gone.
  return { state: 'on', detail: Date.parse(next) <= now.getTime() ? 'Due now' : `Next ${clock12(new Date(next))}` };
}

export function huddleLine(f: HuddleFacts): { state: EngineState; detail: string | null; href?: string } {
  const href = `/workflows/${HUDDLE_KEY}`;
  if (f.state === 'on') return { state: 'live', detail: f.detail, href };
  if (f.state === 'off') return { state: 'setting_up', detail: f.detail, href };
  return { state: 'available', detail: null };
}
