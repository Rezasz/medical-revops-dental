// What every KPI module shares (FD-80): the value builders, the thresholds of "too few to say", the words for a window,
// and the reads that several KPIs of one report would otherwise repeat. It imports no group module and not the registry.

import { PRACTICE_TIME_ZONE, type KpiUnavailable, type KpiUnit, type KpiValue, type KpiWindow, type PracticeProfile, type TreatmentFunnel } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { AppDeps } from '../../deps.js';
import { localParts, zonedInstant, type LocalDate } from '../../lib/time.js';
import { addBusinessDays } from '../../practice/hours.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { treatmentFunnel } from '../../treatment/funnel.js';
import { episodesBetween, type Episode } from '../episodes.js';
import { median, type Range } from '../range.js';

type Ok = Extract<KpiValue, { state: 'ok' }>;

/** A ratio whose denominator is under this is too few to say. */
export const MIN_RATIO_DENOMINATOR = 5;
/** The prior-auth turnaround's own bound: a median of fewer than this is too few. */
export const MIN_TURNAROUND_SAMPLE = 3;

// ───────────── builders ─────────────

export function unavailable(reason: KpiUnavailable, detail: string): KpiValue {
  return { state: 'unavailable', reason, detail };
}

/** An ok value. `previous` is always null here: only compute.ts sets it, from the previous period. */
export function okValue(value: number, unit: KpiUnit, extra: Partial<Pick<Ok, 'numerator' | 'denominator' | 'parts' | 'as_of'>> = {}): KpiValue {
  return { state: 'ok', value, unit, numerator: extra.numerator ?? null, denominator: extra.denominator ?? null, previous: null, ...(extra.parts ? { parts: extra.parts } : {}), ...(extra.as_of ? { as_of: extra.as_of } : {}) };
}

export const noData = (window: KpiWindow = 'range'): KpiValue =>
  unavailable('no_data', window === 'range' ? 'Nothing to count in this range' : 'Nothing to count yet');

export const tooFew = (n: number): KpiValue => unavailable('too_few', `Only ${n} so far`);

export interface RatioOptions {
  /** `pct` (default) and `per_100` both multiply by 100; the unit is the words the card shows */
  unit?: 'pct' | 'per_100';
  window?: KpiWindow;
  parts?: Ok['parts'];
  as_of?: LocalDate;
}

/** numerator ÷ denominator × 100. A denominator of 0 is no data; of 1 to 4 it is too few. Unrounded. */
export function ratio(numerator: number, denominator: number, o: RatioOptions = {}): KpiValue {
  if (denominator <= 0) return noData(o.window);
  if (denominator < MIN_RATIO_DENOMINATOR) return tooFew(denominator);
  return okValue((numerator / denominator) * 100, o.unit ?? 'pct', { numerator, denominator, ...(o.parts ? { parts: o.parts } : {}), ...(o.as_of ? { as_of: o.as_of } : {}) });
}

/** The median of a sample. Empty is no data; fewer than `min` (5, or the turnaround's 3) is too few. */
export function medianValue(sample: readonly number[], unit: KpiUnit, o: { min?: number; window?: KpiWindow } = {}): KpiValue {
  const m = median(sample);
  if (m === null) return noData(o.window);
  if (sample.length < (o.min ?? MIN_RATIO_DENOMINATOR)) return tooFew(sample.length);
  return okValue(m, unit);
}

// A connector's own code is not part of the value a card shows, so a KPI that answers `failed` or `timed_out` from one
// leaves it here for the log line to read.
const CODES = new WeakMap<object, string>();

/** An unavailable value that a connector's answer caused, remembering its code for the log. */
export function connectorFailure(reason: 'timed_out' | 'failed', detail: string, code: string): KpiValue {
  const v = unavailable(reason, detail);
  CODES.set(v, code);
  return v;
}

/** The connector code `connectorFailure` left on this value, if any. */
export const codeOf = (v: KpiValue): string | null => CODES.get(v) ?? null;

// ───────────── window labels ─────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** The window in the words a card's chip shows. `latest_report` is told by the day of the report, read relative to the range's end (today). */
export function windowLabel(window: KpiWindow, r: Range, asOf?: LocalDate): string {
  switch (window) {
    case 'range':
      return r.days.length === 1 ? '1 day' : `${r.days.length} days`;
    case 'last_30':
      return 'Last 30 days';
    case 'month':
      return 'This month';
    case 'now':
      return 'Now';
    case 'next_5_days':
      return 'Next 5 open days';
    case 'latest_report': {
      if (asOf === undefined) return 'Latest report';
      const ago = Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86_400_000);
      if (ago <= 0) return "From today's report";
      const d = new Date(`${asOf}T00:00:00Z`);
      if (ago <= 6) return `From ${WEEKDAYS[d.getUTCDay()]}'s report`;
      return `From the ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} report`;
    }
  }
}

// ───────────── shared reads ─────────────

/** The earliest conversation's creation time, UTC ISO; null on an empty database. */
export function dataStart(db: Db): string | null {
  return (db.prepare('SELECT MIN(created_at) FROM conversations').pluck().get() as string | null) ?? null;
}

// One report builds many KPIs over the same `Range` object; the caches are keyed by that object, so the episodes and the
// funnel are read once. A previous period is a `Range` of its own and has its own entry. A throw is not cached.
const EPISODES = new WeakMap<Range, Episode[]>();
const FUNNELS = new WeakMap<Range, TreatmentFunnel>();

/** The range's episodes (FD-79). Throws ReportsError('range_too_big'). */
export function episodesIn(deps: AppDeps, r: Range, now: Date): Episode[] {
  let eps = EPISODES.get(r);
  if (eps === undefined) {
    eps = episodesBetween(deps.db, new Date(r.start), new Date(r.end), now, getPracticeProfile(deps.db));
    EPISODES.set(r, eps);
  }
  return eps;
}

/** FD-49's funnel over the range's own days, for all priorities: the plans presented from `r.from` to `r.to`. */
export function funnelIn(deps: AppDeps, r: Range): TreatmentFunnel {
  let f = FUNNELS.get(r);
  if (f === undefined) {
    f = treatmentFunnel(deps.db, new Date(Date.parse(r.end) - 1), { days: r.days.length - 1, priority: null });
    FUNNELS.set(r, f);
  }
  return f;
}

/** The practice's open days after `from`, up to and including `to`: 0 when `to` is not after `from`. Walked with addBusinessDays. */
export function openDaysAfter(from: LocalDate, to: LocalDate, p: PracticeProfile): number {
  if (to <= from) return 0;
  // noon of the submission day: addBusinessDays keeps the wall time and moves it into the next open day's hours
  const noon = zonedInstant(from, '12:00', PRACTICE_TIME_ZONE);
  const limit = Math.ceil((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  let n = 0;
  for (let k = 1; k <= limit; k += 1) {
    if (localParts(addBusinessDays(noon, k, p), PRACTICE_TIME_ZONE).date > to) break;
    n += 1;
  }
  return n;
}
