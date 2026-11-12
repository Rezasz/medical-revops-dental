// What the treatment list, AR aging and weekly summary views decide, pure (FD-52): money as "$12.4k", change arrows and their
// colours, zeros as dashes, the funnel's and the buckets' bars, the six weekly tiles. Every value is text for React to
// escape; nothing here is HTML. A name is never written here: the body carries it (filled at read) or it reads as "a patient".

import {
  PRACTICE_TIME_ZONE,
  TREATMENT_REASONS,
  type ArAgingBody,
  type ArBucket,
  type DailyReport,
  type TreatmentFunnel,
  type TreatmentListBody,
  type TreatmentListRow,
  type TreatmentReason,
  type WeeklyBody,
} from '@contracts';
import { clockLabel } from './model';

/** What a zero, and a figure that does not exist, read as. */
export const DASH = '—';

// ───────── numbers ─────────

/** 1240 reads "1,240", 0 reads "—". */
export const countText = (n: number): string => (n === 0 ? DASH : n.toLocaleString('en-US'));

const trimmed = (n: number): string => String(Math.round(n * 10) / 10);

/**
 * Cents as short dollars: 1240000 is "$12.4k", 1200000 "$12k", 85000 "$850", 123456789 "$1.2M"; under a dollar is "<$1" and
 * zero is "—". Staff-facing only: never in a push or a log line.
 */
export function moneyShort(cents: number): string {
  if (cents === 0) return DASH;
  const sign = cents < 0 ? '−' : '';
  const dollars = Math.round(Math.abs(cents) / 100);
  if (dollars === 0) return `${sign}<$1`;
  if (dollars < 1000) return `${sign}$${dollars}`;
  if (dollars < 1_000_000) return `${sign}$${trimmed(dollars / 1000)}k`;
  return `${sign}$${trimmed(dollars / 1_000_000)}M`;
}

/** A share as "81%", and "—" when there is nothing to share (no conversations). */
export const percentText = (part: number, whole: number): string => (whole === 0 ? DASH : `${Math.round((part / whole) * 100)}%`);
const percentOf = (part: number, whole: number): number | null => (whole === 0 ? null : Math.round((part / whole) * 100));

// ───────── change arrows ─────────

/** `danger` and `success` are the theme's two colours; `muted` is no change, or nothing to compare with. */
export type Tone = 'danger' | 'success' | 'muted';
export interface Trend {
  arrow: '▲' | '▼' | typeof DASH;
  tone: Tone;
}

/**
 * The arrow for a change and its colour. `goodWhen` is the direction that is good news: balances owed are good when they
 * fall (so "▲" is the danger colour and "▼" the success colour), a count of conversations when it rises. No change and no
 * comparison are both "—".
 */
export function trendOf(delta: number | null, goodWhen: 'up' | 'down'): Trend {
  if (delta === null || delta === 0) return { arrow: DASH, tone: 'muted' };
  const rose = delta > 0;
  return { arrow: rose ? '▲' : '▼', tone: rose === (goodWhen === 'up') ? 'success' : 'danger' };
}

export interface Change extends Trend {
  /** "▲ $1.2k", "▼ 4 pts", or "—" */
  text: string;
}

/** AR's change in one bucket: a rise is the danger colour. Null (no report a week before) and zero are "—". */
export function arChange(cents: number | null): Change {
  const t = trendOf(cents, 'down');
  return { ...t, text: t.arrow === DASH ? DASH : `${t.arrow} ${moneyShort(Math.abs(cents ?? 0))}` };
}

// ───────── the treatment list ─────────

export interface PriorityTile {
  priority: 'A' | 'B' | 'C';
  plans: string;
  value: string;
}

export function priorityTiles(b: TreatmentListBody): PriorityTile[] {
  return (['A', 'B', 'C'] as const).map((priority) => ({ priority, plans: countText(b.by_priority[priority].plans), value: moneyShort(b.by_priority[priority].value_cents) }));
}

/** "Showing the first 50 of 63 plans", or null when every plan is listed. */
export function shownNote(b: TreatmentListBody): string | null {
  const total = b.by_priority.A.plans + b.by_priority.B.plans + b.by_priority.C.plans;
  return total > b.rows.length ? `Showing the first ${b.rows.length} of ${total} plans` : null;
}

const STAGE_WORDS: Record<TreatmentFunnel['stages'][number]['key'], string> = {
  presented: 'Presented',
  contacted: 'Contacted',
  replied: 'Replied',
  reason: 'Gave a reason',
  scheduled: 'Scheduled',
  completed: 'Completed',
};

export interface FunnelCell {
  key: string;
  label: string;
  count: string;
  /** the bar's width, 0 to 100, against the plans presented */
  width: number;
}

export function funnelCells(f: TreatmentFunnel): FunnelCell[] {
  const presented = f.stages.find((s) => s.key === 'presented')?.count ?? 0;
  return f.stages.map((s) => ({ key: s.key, label: STAGE_WORDS[s.key], count: countText(s.count), width: presented === 0 ? 0 : Math.min(100, Math.round((s.count / presented) * 100)) }));
}

/** "41 days", "1 day", "Today". */
export const planAge = (days: number): string => (days <= 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`);

const SHORT_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
/** "Wed Nov 25": a practice date written as its weekday, month and day. */
const shortDate = (date: string): string => SHORT_DAY.format(new Date(`${date}T00:00:00Z`)).replace(',', '');
/** The next visit's day, or "None". */
export const nextVisitText = (date: string | null): string => (date === null ? 'None' : shortDate(date));

/** The reason as words ("Cost"); "—" when none was recorded. */
export const reasonWords = (reason: TreatmentReason | null): string => (reason === null ? DASH : (TREATMENT_REASONS.find((r) => r.key === reason)?.label ?? reason));

const PRACTICE_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: PRACTICE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayNumber = (ms: number): number => Date.parse(`${PRACTICE_DATE.format(new Date(ms))}T00:00:00Z`) / 86_400_000;

/** "Today", "Yesterday", "5 days ago" by practice days, from the server's clock (`serverNowMs()`); "No contact yet" for none. */
export function contactWords(iso: string | null, nowMs: number): string {
  if (iso === null) return 'No contact yet';
  const ago = Math.round(dayNumber(nowMs) - dayNumber(Date.parse(iso)));
  return ago <= 0 ? 'Today' : ago === 1 ? 'Yesterday' : `${ago} days ago`;
}

export interface TreatmentRowText {
  plan_id: string;
  patient_id: string;
  who: string;
  priority: TreatmentListRow['priority'];
  items: string;
  value: string;
  age: string;
  next_visit: string;
  reason: string;
  in_workflow: boolean;
  last_contact: string;
}

export function treatmentRows(b: TreatmentListBody, nowMs: number): TreatmentRowText[] {
  return b.rows.map((r) => ({
    plan_id: r.plan_id,
    patient_id: r.patient_id,
    who: r.patient_name ?? 'a patient',
    priority: r.priority,
    items: countText(r.items),
    value: moneyShort(r.value_cents),
    age: planAge(r.plan_age_days),
    next_visit: nextVisitText(r.next_visit),
    reason: reasonWords(r.reason),
    in_workflow: r.in_workflow,
    last_contact: contactWords(r.last_contact_at, nowMs),
  }));
}

// ───────── AR aging ─────────

const BUCKET_WORDS: Record<ArBucket, string> = { d0_30: '0–30', d31_60: '31–60', d61_90: '61–90', d90_plus: '90+' };

export interface BucketSegment {
  bucket: ArBucket;
  label: string;
  money: string;
  accounts: string;
  /** the segment's share of the total, 0 to 100 */
  share: number;
  change: Change;
}

const accountsText = (n: number): string => (n === 0 ? DASH : n === 1 ? '1 account' : `${n.toLocaleString('en-US')} accounts`);

export function arSegments(b: ArAgingBody): BucketSegment[] {
  const sum = b.buckets.reduce((n, x) => n + x.cents, 0);
  return b.buckets.map((x) => ({
    bucket: x.bucket,
    label: BUCKET_WORDS[x.bucket],
    money: moneyShort(x.cents),
    accounts: accountsText(x.accounts),
    share: sum === 0 ? 0 : (x.cents / sum) * 100,
    change: arChange(x.change_cents),
  }));
}

export interface OldestRow {
  patient_id: string;
  who: string;
  total: string;
  d90_plus: string;
  in_workflow: boolean;
}

export const oldestRows = (b: ArAgingBody): OldestRow[] =>
  b.oldest.map((o) => ({ patient_id: o.patient_id, who: o.patient_name ?? 'a patient', total: moneyShort(o.total_cents), d90_plus: moneyShort(o.d90_plus_cents), in_workflow: o.in_workflow }));

// ───────── the weekly summary ─────────

export interface KpiTile {
  id: 'conversations' | 'assistant' | 'booked' | 'recall' | 'cleared' | 'kept';
  label: string;
  value: string;
  /** against the week before: "▲ 12", "▼ 4 pts", or "—" with none to compare with */
  delta: Change;
}

const countDelta = (now: number, before: number | null): Change => {
  const t = trendOf(before === null ? null : now - before, 'up');
  return { ...t, text: t.arrow === DASH ? DASH : `${t.arrow} ${Math.abs(now - (before ?? now)).toLocaleString('en-US')}` };
};
const pointsDelta = (now: number | null, before: number | null): Change => {
  const t = trendOf(now === null || before === null ? null : now - before, 'up');
  return { ...t, text: t.arrow === DASH ? DASH : `${t.arrow} ${Math.abs((now ?? 0) - (before ?? 0))} pts` };
};

const recallBooked = (w: Pick<WeeklyBody, 'workflows'>): number => w.workflows.find((x) => x.key === 'recall')?.booked ?? 0;

export function weeklyTiles(b: WeeklyBody): KpiTile[] {
  const p = b.previous;
  return [
    { id: 'conversations', label: 'Conversations', value: countText(b.handled.conversations), delta: countDelta(b.handled.conversations, p?.handled.conversations ?? null) },
    {
      id: 'assistant',
      label: 'Handled by the assistant',
      value: percentText(b.handled.by_assistant, b.handled.conversations),
      delta: pointsDelta(percentOf(b.handled.by_assistant, b.handled.conversations), p ? percentOf(p.handled.by_assistant, p.handled.conversations) : null),
    },
    { id: 'booked', label: 'Booked', value: countText(b.booked.total), delta: countDelta(b.booked.total, p?.booked.total ?? null) },
    { id: 'recall', label: 'Recall booked', value: countText(recallBooked(b)), delta: countDelta(recallBooked(b), p ? recallBooked(p) : null) },
    { id: 'cleared', label: 'Exceptions cleared', value: countText(b.exceptions.cleared), delta: countDelta(b.exceptions.cleared, p?.exceptions.cleared ?? null) },
    {
      id: 'kept',
      label: 'Promises kept',
      value: percentText(b.promises.kept, b.promises.due),
      delta: pointsDelta(percentOf(b.promises.kept, b.promises.due), p ? percentOf(p.promises.kept, p.promises.due) : null),
    },
  ];
}

export interface ViaBar {
  label: string;
  count: string;
  /** the bar's width, 0 to 100, against the largest */
  width: number;
}

export function viaBars(b: WeeklyBody): ViaBar[] {
  const top = Math.max(0, ...b.booked.by_via.map((v) => v.count));
  return b.booked.by_via.map((v) => ({ label: v.label, count: countText(v.count), width: top === 0 ? 0 : Math.round((v.count / top) * 100) }));
}

export interface WorkflowRowText {
  key: string;
  name: string;
  sent: string;
  replied: string;
  booked: string;
}

export const workflowRows = (b: WeeklyBody): WorkflowRowText[] => b.workflows.map((w) => ({ key: w.key, name: w.name, sent: countText(w.sent), replied: countText(w.replied), booked: countText(w.booked) }));

/** "Mon Nov 9 – Sun Nov 15". */
export const weekWords = (from: string, to: string): string => `${shortDate(from)} – ${shortDate(to)}`;

/** The lines under the tiles: what the six do not show. */
export function alsoLines(b: WeeklyBody): { label: string; text: string; change?: Change }[] {
  return [
    { label: 'Treatment plans', text: `${countText(b.treatment.presented)} presented · ${countText(b.treatment.scheduled)} scheduled` },
    { label: 'Open balances', text: b.ar.total_cents === null ? DASH : moneyShort(b.ar.total_cents), change: arChange(b.ar.change_cents) },
    { label: 'Exceptions', text: `${countText(b.exceptions.raised)} raised · ${countText(b.exceptions.open)} open` },
    { label: 'Opt-outs', text: countText(b.opt_outs) },
  ];
}

// ───────── the header and the sources ─────────

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: PRACTICE_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "Prepared at 7:30 AM · for Front Office"; an admins report has no team and reads "for the admins". */
export const preparedWords = (r: Pick<DailyReport, 'prepared_at' | 'team'>): string => `Prepared at ${clockLabel(HM.format(new Date(r.prepared_at)))} · for ${r.team ? r.team.name : 'the admins'}`;

/** The sources that could not be read, by name: the view says so rather than showing their lines as zero. */
export const failedSources = (sources: DailyReport['sources']): string[] => sources.filter((s) => !s.ok).map((s) => s.label);
