// The KPI report (FD-80): every KPI starts at once, each under its own 5 s limit, and one KPI's trouble never fails the
// response. A KPI that cannot be counted is `unavailable` with its reason; it is never a zero. Logs carry the KPI's key,
// the reason, the error's class and milliseconds: never a message, a name or an amount.

import { PRACTICE_TIME_ZONE, type ArAgingBody, type CallOutcome, type KpiCharts, type KpiReport, type KpiValue, type KpiView } from '../../contracts.js';
import { callStats } from '../../calls/read.js';
import { latestReport } from '../../dailyReports/store.js';
import { demoNotice } from '../../demo/history/notice.js';
import type { AppDeps } from '../../deps.js';
import { addDays, localParts } from '../../lib/time.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { siteStats } from '../../site/store.js';
import { handledBetween } from '../../today/handled.js';
import { ReportsError } from '../episodes.js';
import { makeRange, practiceDayStart, type Range } from '../range.js';
import { KPIS, type KpiDef } from './registry.js';
import { codeOf, dataStart, funnelIn, unavailable, windowLabel } from './values.js';

export const KPI_TIMEOUT_MS = 5000;
const WEEKS = 13;

/** Where the limit fell, in words; a KPI that reads no connector says it took too long. */
const TIMED_OUT: Readonly<Record<string, string>> = {
  open_chair_time: "Dentrix didn't answer in time",
  cost_per_booked: "The ad platform didn't answer in time",
};

const failure = (err: unknown): KpiValue =>
  err instanceof ReportsError ? unavailable('failed', 'This range holds too many conversations to count') : unavailable('failed', "Couldn't count this right now");

const errClass = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

type Warn = (what: string, reason: 'failed' | 'timed_out', errClassName: string, ms: number) => void;

/**
 * Runs `work` under `signal` joined with the KPI limit. The work is raced against the abort, as FD-35's `openTimeOf`
 * races its call: a connector that accepts the connection and never answers is not waited for, and the call it leaves
 * behind is caught so a late failure is not an unhandled rejection.
 */
async function guarded(key: string, signal: AbortSignal, work: (signal: AbortSignal) => Promise<KpiValue>, warn: Warn): Promise<KpiValue> {
  const started = performance.now();
  const joined = AbortSignal.any([signal, AbortSignal.timeout(KPI_TIMEOUT_MS)]);
  const call = (async () => work(joined))();
  const settled = call.catch(() => {});
  const aborted = new Promise<'aborted'>((resolve) => {
    const answer = (): void => resolve('aborted');
    if (joined.aborted) return answer();
    joined.addEventListener('abort', answer, { once: true });
    void settled.then(() => joined.removeEventListener('abort', answer));
  });
  const ms = (): number => Math.round(performance.now() - started);
  try {
    const answer = await Promise.race([call, aborted]);
    if (answer === 'aborted') {
      warn(key, 'timed_out', joined.reason instanceof Error ? joined.reason.name : 'AbortError', ms());
      return unavailable('timed_out', TIMED_OUT[key] ?? 'This took too long to count');
    }
    if (answer.state === 'unavailable' && (answer.reason === 'failed' || answer.reason === 'timed_out')) warn(key, answer.reason, codeOf(answer) ?? 'none', ms());
    return answer;
  } catch (err) {
    warn(key, 'failed', errClass(err), ms());
    return failure(err);
  }
}

/** A previous period's value: ok or nothing. A throw or an unavailable answer is no previous. */
async function valueOf(run: () => Promise<KpiValue>): Promise<number | null> {
  try {
    const v = await run();
    return v.state === 'ok' ? v.value : null;
  } catch {
    // a previous that cannot be counted is shown as none: the current figure carries the error
    return null;
  }
}

const firstOfMonth = (day: string): string => `${day.slice(0, 7)}-01`;

/** The previous period's figure for `def`, or null: only a `range` or `month` KPI has one, and only over data that covers it. */
function previousOf(deps: AppDeps, def: KpiDef, r: Range, now: Date, signal: AbortSignal, start0: string | null): Promise<number | null> {
  if (start0 === null) return Promise.resolve(null);
  const origin = Date.parse(start0);
  if (def.window === 'range') {
    if (Date.parse(r.prevStart) < origin) return Promise.resolve(null);
    const prev = makeRange(r.prev_from, r.prev_to);
    return valueOf(() => def.compute(deps, prev, now, signal));
  }
  if (def.window === 'month') {
    const thisMonth = firstOfMonth(localParts(now, PRACTICE_TIME_ZONE).date);
    const lastMonth = firstOfMonth(addDays(thisMonth, -1));
    if (Date.parse(practiceDayStart(lastMonth)) < origin) return Promise.resolve(null);
    // the month's figure as it stood at its last millisecond
    const then = new Date(Date.parse(practiceDayStart(thisMonth)) - 1);
    return valueOf(() => def.compute(deps, r, then, signal));
  }
  return Promise.resolve(null);
}

async function runKpi(deps: AppDeps, def: KpiDef, r: Range, now: Date, signal: AbortSignal, start0: string | null, warn: Warn): Promise<KpiView> {
  const value = await guarded(
    def.key,
    signal,
    async (s) => {
      const [current, previous] = await Promise.all([def.compute(deps, r, now, s), previousOf(deps, def, r, now, s, start0)]);
      return current.state === 'ok' ? { ...current, previous } : current;
    },
    warn,
  );
  return {
    key: def.key,
    group: def.group,
    label: def.label,
    how: def.how,
    window: def.window,
    window_label: windowLabel(def.window, r, value.state === 'ok' ? value.as_of : undefined),
    source: def.source,
    better: def.better,
    noun: def.noun,
    value,
  };
}

// ───────────── charts ─────────────

/** `week` is each week's first day: 13 weeks of 7 days, the last ending `today`. */
function containmentWeekly(deps: AppDeps, today: string): KpiCharts['containment_weekly'] {
  return Array.from({ length: WEEKS }, (_, i) => {
    const week = addDays(today, -6 - 7 * (WEEKS - 1 - i));
    const h = handledBetween(deps.db, new Date(practiceDayStart(week)), new Date(practiceDayStart(addDays(week, 7))));
    return { week, pct: h.conversations === 0 ? null : (h.by_assistant / h.conversations) * 100 };
  });
}

function callsByOutcome(deps: AppDeps, r: Range): { outcome: CallOutcome; count: number }[] {
  const by = callStats(deps.db, { from: r.from, to: r.to }, getPracticeProfile(deps.db)).by_outcome;
  return (Object.entries(by) as [CallOutcome, number][])
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => ({ outcome, count }))
    .sort((a, b) => b.count - a.count);
}

/** The latest AR aging report's buckets, or null without a report. */
function arBuckets(deps: AppDeps, today: string): KpiCharts['ar_aging'] {
  const report = latestReport(deps.db, 'ar_aging', today);
  return report === null ? null : (report.body as ArAgingBody).buckets;
}

/** A chart that throws is null, with the same warn line a KPI gets. */
function chart<T>(name: string, warn: Warn, build: () => T): T | null {
  const started = performance.now();
  try {
    return build();
  } catch (err) {
    warn(`chart:${name}`, 'failed', errClass(err), Math.round(performance.now() - started));
    return null;
  }
}

/**
 * Every KPI of `defs` over `r`, at `now`. `signal` is the caller's: aborting it answers every unfinished KPI `timed_out`.
 * `defs` is the registry; a test passes its own.
 */
export async function kpiReport(deps: AppDeps, r: Range, now: Date, signal: AbortSignal, defs: readonly KpiDef[] = KPIS): Promise<KpiReport> {
  const warn: Warn = (what, reason, err_class, ms) => deps.log.warn({ kpi: what, reason, err_class, ms }, 'kpi unavailable');
  const start0 = dataStart(deps.db);
  const kpis = await Promise.all(defs.map((def) => runKpi(deps, def, r, now, signal, start0, warn)));
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const charts: KpiCharts = {
    containment_weekly: chart('containment_weekly', warn, () => containmentWeekly(deps, today)),
    treatment_funnel: chart('treatment_funnel', warn, () => funnelIn(deps, r)),
    calls_by_outcome: chart('calls_by_outcome', warn, () => callsByOutcome(deps, r)),
    ar_aging: chart('ar_aging', warn, () => arBuckets(deps, today)),
    site_trend: chart('site_trend', warn, () => siteStats(deps.db, now).trend),
  };
  return {
    range: { from: r.from, to: r.to, days: r.days.length },
    kpis,
    charts,
    demo: demoNotice(deps.db, new Date(r.start), new Date(r.end)),
  };
}
