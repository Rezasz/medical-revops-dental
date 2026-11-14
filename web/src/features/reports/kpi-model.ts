// The KPIs tab's pure parts (plan FD-80): a figure in words per unit, the delta against the earlier period, the words for an
// unavailable one and the screen that fixes it, the hero band, the groups, and the rows each chart draws. Nothing here reads
// a clock or the page.

import type { ArAgingBody, CallOutcome, KpiGroup, KpiReport, KpiUnavailable, KpiUnit, KpiView, SiteStats } from '@contracts';
import { shortDate } from '../../lib/format';
import { outcomeLabel } from '../calls/model';
import { replyText } from './model';

// ───────── the figures ─────────

const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const ONE_PLACE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function minutesText(minutes: number): string {
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  const rest = whole % 60;
  return rest === 0 ? `${Math.floor(whole / 60)} h` : `${Math.floor(whole / 60)} h ${rest} min`;
}

/**
 * A figure in the words its unit takes: "$62", "4 s", "12 min", "3.2 days", "18 per 100", "74 %", "1,204", "31 h", "6 h 30 min",
 * "4.8". The server sends the unrounded value, so every rounding is here.
 */
export function valueText(value: number, unit: KpiUnit): string {
  switch (unit) {
    case 'cents':
      return `$${WHOLE.format(Math.round(value / 100))}`;
    case 'seconds':
      return replyText({ median: value, unit: 's' });
    case 'business_min':
      return replyText({ median: value, unit: 'business_min' });
    case 'business_days':
      return `${value.toFixed(1)} days`;
    case 'per_100':
      return `${WHOLE.format(Math.round(value))} per 100`;
    case 'pct':
      // Under 1 % a whole number reads "0 %" beside a count that is not 0; zero itself stays "0 %"
      return value > 0 && value < 1 ? `${value.toFixed(1)} %` : `${WHOLE.format(Math.round(value))} %`;
    case 'count':
      return ONE_PLACE.format(value);
    case 'hours':
      return `${WHOLE.format(Math.round(value))} h`;
    case 'minutes':
      return minutesText(value);
    case 'rating':
      return value.toFixed(1);
  }
}

/** What a figure shows in its unit, as a number: a change that shows as 0 is "No change". */
function shownNumber(value: number, unit: KpiUnit): number {
  if (unit === 'business_days' || unit === 'count' || unit === 'rating') return Math.round(value * 10) / 10;
  if (unit === 'cents') return Math.round(value / 100);
  return Math.round(value);
}

// ───────── the delta ─────────

export interface Delta {
  /** "▲ 4 pts", "▼ $43", "No change" */
  text: string;
  tone: 'success' | 'danger' | 'neutral';
  /** what it is against: "the previous 7 days", "last month" */
  vs: string;
}

/**
 * The change against the earlier period, in the unit, coloured by whether it moved the `better` way. Null without an earlier
 * period, and for a figure that is not there. The arrow always points the way it moved: lower-is-better only swaps the colour.
 */
export function deltaOf(view: KpiView): Delta | null {
  const v = view.value;
  if (v.state !== 'ok' || v.previous === null) return null;
  const vs = view.window === 'month' ? 'last month' : `the previous ${view.window_label}`;
  const change = v.value - v.previous;
  if (shownNumber(Math.abs(change), v.unit) === 0) return { text: 'No change', tone: 'neutral', vs };
  const amount = v.unit === 'pct' ? `${WHOLE.format(Math.round(Math.abs(change)))} pts` : valueText(Math.abs(change), v.unit);
  const up = change > 0;
  const good = view.better === null ? null : (view.better === 'higher') === up;
  return { text: `${up ? '▲' : '▼'} ${amount}`, tone: good === null ? 'neutral' : good ? 'success' : 'danger', vs };
}

// ───────── a figure that is not there ─────────

const REASONS: Record<KpiUnavailable, string> = {
  no_connector: 'Not connected yet',
  timed_out: 'Took too long to answer',
  no_data: 'Nothing to count in this range',
  too_few: 'Too few to show yet',
  no_report: 'No report yet',
  not_measured: 'Not measured yet',
  failed: "Couldn't count this right now",
};

/** The reason in words, for the card whose `detail` is empty. */
export const reasonText = (reason: KpiUnavailable): string => REASONS[reason];

const PRACTICE_INTEGRATIONS = '/settings/integrations#ig-practice';
const GROWTH_INTEGRATIONS = '/settings/integrations#ig-growth';
const CONNECTOR_FIX: Readonly<Record<string, string>> = {
  open_chair_time: PRACTICE_INTEGRATIONS,
  cost_per_booked: GROWTH_INTEGRATIONS,
  rating: GROWTH_INTEGRATIONS,
  review_reply_time: GROWTH_INTEGRATIONS,
  visibility: GROWTH_INTEGRATIONS,
};
const REPORT_FIX: Readonly<Record<string, string>> = {
  unscheduled_treatment: '/workflows/treatment_list',
  ar_over: '/workflows/ar_aging',
};

/** The screen that fixes a missing connector or report: Integrations, or the workflow's page. No other reason links anywhere. */
export function fixLink(view: KpiView): { href: string; label: string } | null {
  const v = view.value;
  if (v.state !== 'unavailable') return null;
  if (v.reason === 'no_connector' && Object.hasOwn(CONNECTOR_FIX, view.key)) return { href: CONNECTOR_FIX[view.key]!, label: 'Open Integrations' };
  if (v.reason === 'no_report' && Object.hasOwn(REPORT_FIX, view.key)) return { href: REPORT_FIX[view.key]!, label: 'Open the report' };
  return null;
}

// ───────── a card ─────────

/** "312 of 412 conversations"; null unless the numerator, the denominator and the noun are all there. */
export function countsLine(view: KpiView): string | null {
  const v = view.value;
  if (v.state !== 'ok' || v.numerator === null || v.denominator === null || view.noun === null) return null;
  return `${WHOLE.format(v.numerator)} of ${WHOLE.format(v.denominator)} ${view.noun}`;
}

/** The parts of a figure, each in its own unit. */
export function partsOf(view: KpiView): { label: string; text: string }[] {
  const v = view.value;
  return v.state === 'ok' ? (v.parts ?? []).map((p) => ({ label: p.label, text: valueText(p.value, p.unit) })) : [];
}

// ───────── the hero band and the groups ─────────

export interface HeroItem {
  view: KpiView;
  delta: Delta | null;
  /** the weekly line; only containment has one */
  spark: number[] | null;
}

/** Three figures lead the page; the groups hold the rest. */
export const HERO_KEYS = ['containment', 'recall_population', 'cost_per_booked'] as const;

/**
 * The hero band: containment with its delta and the weekly line, patients due for recall (a figure for now, so no delta), and
 * cost per booked with its delta against last month and no line. A figure the report does not hold is left out.
 */
export function heroOf(report: KpiReport): HeroItem[] {
  return HERO_KEYS.flatMap((key) => {
    const view = report.kpis.find((k) => k.key === key);
    if (view === undefined) return [];
    const weekly = key === 'containment' ? (report.charts.containment_weekly ?? []).flatMap((w) => (w.pct === null ? [] : [w.pct])) : [];
    return [{ view, delta: key === 'recall_population' ? null : deltaOf(view), spark: weekly.length > 0 ? weekly : null }];
  });
}

const GROUPS: { key: KpiGroup; title: string }[] = [
  { key: 'front_desk', title: 'Front desk' },
  { key: 'patients', title: 'Patients' },
  { key: 'operations', title: 'Operations' },
  { key: 'money', title: 'Money' },
  { key: 'growth', title: 'Growth' },
];

/** The figures outside the hero band, by group, in the report's order; a group with none is left out. */
export function groupsOf(kpis: readonly KpiView[]): { key: KpiGroup; title: string; views: KpiView[] }[] {
  const lead = new Set<string>(HERO_KEYS);
  return GROUPS.flatMap((g) => {
    const views = kpis.filter((k) => k.group === g.key && !lead.has(k.key));
    return views.length > 0 ? [{ ...g, views }] : [];
  });
}

// ───────── the charts ─────────

const dayLabel = (day: string): string => shortDate(day, day);

/** Containment by week: each week's first day, and its percent; null for a week with no conversation. */
export function containmentRows(weeks: readonly { week: string; pct: number | null }[]): { label: string; pct: number | null }[] {
  return weeks.map((w) => ({ label: dayLabel(w.week), pct: w.pct }));
}

/** Calls by outcome, in the words the Calls screen uses, in the order the server sent them (highest first). */
export function outcomeRows(rows: readonly { outcome: CallOutcome; count: number }[]): { key: CallOutcome; label: string; count: number }[] {
  return rows.map((r) => ({ key: r.outcome, label: outcomeLabel(r.outcome), count: r.count }));
}

const AR_LABELS: Record<ArAgingBody['buckets'][number]['bucket'], string> = {
  d0_30: '0–30 days',
  d31_60: '31–60 days',
  d61_90: '61–90 days',
  d90_plus: 'Over 90 days',
};

/** The AR buckets as the stacked bar's four segments: each with its share of the total, which is 0 (never NaN) when nothing is owed. */
export function arSegments(buckets: ArAgingBody['buckets']): { key: string; label: string; cents: number; share: number; text: string }[] {
  const total = buckets.reduce((sum, b) => sum + b.cents, 0);
  return buckets.map((b) => ({ key: b.bucket, label: AR_LABELS[b.bucket], cents: b.cents, share: total > 0 ? (b.cents * 100) / total : 0, text: valueText(b.cents, 'cents') }));
}

/** The website's 30 days: a day's label, its visitors and its bookings. */
export function trendRows(trend: SiteStats['trend']): { day: string; label: string; visitors: number; bookings: number }[] {
  return trend.map((t) => ({ day: t.day, label: dayLabel(t.day), visitors: t.visitors, bookings: t.bookings }));
}

/** The one muted line a chart with nothing to draw shows. */
export const EMPTY_CHART = {
  containment: 'No conversations to chart yet',
  funnel: 'No treatment plans in this window',
  ar: 'No AR report yet',
  outcomes: 'No calls in this range',
  site: 'No website visits to show',
} as const;
