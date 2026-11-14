// The Reports page's pure parts (plan FD-79): text for the figures, the range the viewer picked, and the rows each panel
// draws. Nothing here reads a clock: the page passes "today" and "now" in, from the server's clock (lib/clock.ts).

import type { HandledRow, LiveReport, LiveTiles, PresenceRow, RangePreset, TrafficHour, Weekday } from '@contracts';
import { shortDate } from '../../lib/format';
import { seriesColor } from '../../ui/charts/palette';

const DASH = '—';

// ───────── the figures ─────────

const pad2 = (n: number): string => String(n).padStart(2, '0');

function minutesText(minutes: number): string {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${pad2(minutes % 60)}`;
}

/** "4 s", "12 min", "1 h 05"; "—" with no reply. The assistant's median is in seconds, a team's in business minutes. */
export function replyText(r: HandledRow['first_reply']): string {
  if (r === null) return DASH;
  const rounded = Math.round(r.median);
  if (r.unit === 's') return rounded < 60 ? `${rounded} s` : minutesText(Math.round(r.median / 60));
  return minutesText(rounded);
}

/** Kept over decided promises as a whole percent; null while none is decided. */
export function keptPercent(p: HandledRow['promises']): number | null {
  return p.due === 0 ? null : Math.round((p.kept / p.due) * 100);
}

export function keptText(p: HandledRow['promises']): string {
  const percent = keptPercent(p);
  return percent === null ? DASH : `${percent} %`;
}

/** The survey average to one place; "—" until the survey is on (FD-84). */
export function satisfactionText(s: HandledRow['satisfaction']): string {
  return s === null ? DASH : s.average.toFixed(1);
}

/** 0 → "12 am", 9 → "9 am", 12 → "12 pm", 17 → "5 pm". */
export function hourLabel(h: number): string {
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`;
}

/** The axis's short form: "12a", "9a", "3p". */
export function hourTick(h: number): string {
  return `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`;
}

const WEEKDAYS: Record<Weekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

/** "Busiest: Tue 9 am · 38"; null with no conversation. */
export function peakLine(peak: LiveReport['peak']): string | null {
  return peak === null ? null : `Busiest: ${WEEKDAYS[peak.weekday]} ${hourLabel(peak.hour)} · ${peak.count}`;
}

/** The callout under the chart; null when nothing came after hours, or nothing at all. */
export function afterHoursLine(share: number | null): string | null {
  if (share === null || share === 0) return null;
  return `After hours, the assistant took ${Math.round(share * 100)} % of all conversations`;
}

export function trafficRows(traffic: readonly TrafficHour[]): { hour: number; label: string; office: number; after_hours: number }[] {
  return traffic.map((t) => ({ hour: t.hour, label: hourTick(t.hour), office: t.office, after_hours: t.after_hours }));
}

/** The chart's numbers for its Table view. */
export function trafficTable(traffic: readonly TrafficHour[]): { columns: string[]; rows: (string | number)[][] } {
  return { columns: ['Hour', 'Office hours', 'After hours'], rows: traffic.map((t) => [hourLabel(t.hour), t.office, t.after_hours]) };
}

// ───────── the Handled by table ─────────

export interface HandledView {
  key: string;
  label: string;
  kind: 'assistant' | 'team' | 'unrouted';
  conversations: number;
  /** 0 to 100: this row's conversations against the busiest row's */
  barPct: number;
  reply: string;
  /** whole percent, for the ring; null while no promise is decided */
  kept: number | null;
  keptText: string;
  satisfaction: string;
  /** a team's colour dot: a series colour, in team order; the assistant and unrouted have none */
  color: string | null;
}

export function handledRows(rows: readonly HandledRow[]): HandledView[] {
  const busiest = Math.max(0, ...rows.map((r) => r.conversations));
  let teams = 0;
  return rows.map((r) => {
    const kind = r.key === 'assistant' ? 'assistant' : r.key === 'unrouted' ? 'unrouted' : 'team';
    return {
      key: r.key,
      label: r.label,
      kind,
      conversations: r.conversations,
      barPct: busiest === 0 ? 0 : (r.conversations * 100) / busiest,
      reply: replyText(r.first_reply),
      kept: keptPercent(r.promises),
      keptText: keptText(r.promises),
      satisfaction: satisfactionText(r.satisfaction),
      color: kind === 'team' ? seriesColor(teams++) : null,
    };
  });
}

// ───────── who is online ─────────

export function onlineHeading(rows: readonly PresenceRow[]): string {
  return `${rows.filter((r) => r.state === 'online').length} online`;
}

const STATE_WORDS: Record<PresenceRow['state'], string> = { online: 'Online', away: 'Away', offline: 'Offline' };
export function stateLabel(s: PresenceRow['state']): string {
  return STATE_WORDS[s];
}

// ───────── the tiles ─────────

export interface TileView {
  key: 'open' | 'unattended' | 'unassigned' | 'pending';
  label: string;
  value: number;
  /** the patient inbox, in the view that matches the tile where the inbox has one */
  href: string;
  chip: string | null;
}

const PATIENT_INBOX = '/inbox?view=all&kind=patient';

export function tileViews(t: LiveTiles): TileView[] {
  return [
    { key: 'open', label: 'Open', value: t.open, href: PATIENT_INBOX, chip: null },
    { key: 'unattended', label: 'Unattended', value: t.unattended, href: PATIENT_INBOX, chip: t.unattended_at_risk > 0 ? `${t.unattended_at_risk} at risk` : null },
    { key: 'unassigned', label: 'Unassigned', value: t.unassigned, href: '/inbox?view=unassigned&kind=patient', chip: null },
    { key: 'pending', label: 'Pending approval', value: t.pending_approval, href: PATIENT_INBOX, chip: null },
  ];
}

/** "Updated 12 s ago". `fetchedAtMs` and `nowMs` are both the server's clock (serverNowMs). */
export function updatedText(fetchedAtMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - fetchedAtMs) / 1000));
  if (seconds < 5) return 'Updated just now';
  return seconds < 60 ? `Updated ${seconds} s ago` : `Updated ${Math.floor(seconds / 60)} min ago`;
}

// ───────── the range ─────────

export type RangeSel = { preset: RangePreset } | { from: string; to: string };

export const DEFAULT_RANGE: RangeSel = { preset: '7d' };

export const PRESET_OPTIONS: { value: RangePreset; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

const PRESET_SUBS: Record<RangePreset, string> = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' };

export function rangeQuery(sel: RangeSel): { range?: string; from?: string; to?: string } {
  return 'preset' in sel ? { range: sel.preset } : { from: sel.from, to: sel.to };
}

/** The KPI route's query: it takes 7d, 30d or 90d only, so anything else (the tab never draws one) is asked as 7d. */
export function kpiQuery(sel: RangeSel): { range: '7d' | '30d' | '90d' } {
  return { range: 'preset' in sel && (sel.preset === '30d' || sel.preset === '90d') ? sel.preset : '7d' };
}

/** A string that changes whenever the range does: the polling's dependency. */
export function rangeKey(sel: RangeSel): string {
  return 'preset' in sel ? `preset:${sel.preset}` : `custom:${sel.from}:${sel.to}`;
}

/**
 * The range a tab draws: the page's own range when the tab offers it (a tab with no `presets` offers all), else 7 days.
 * It never changes the page's state, so the Live tab gets a custom range or Today back after a visit to a tab without them.
 */
export function rangeForTab(sel: RangeSel, presets: readonly RangePreset[] | undefined): RangeSel {
  if (presets === undefined) return sel;
  return 'preset' in sel && presets.includes(sel.preset) ? sel : { preset: '7d' };
}

/** "Last 7 days", or a custom range's dates: "Oct 3 – Oct 12". `today` is the practice's date. */
export function rangeSub(sel: RangeSel, today: string): string {
  if ('preset' in sel) return PRESET_SUBS[sel.preset];
  return sel.from === sel.to ? shortDate(sel.from, today) : `${shortDate(sel.from, today)} – ${shortDate(sel.to, today)}`;
}

const DAY_MS = 86_400_000;
// The server's limits (reports/range.ts): the page says so before it asks.
const MAX_DAYS = 92;
const MAX_LOOKBACK_DAYS = 400;

function dayMs(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day ? null : ms;
}

/** Why a custom range cannot be asked for, in words; null when it can. */
export function customRangeProblem(from: string, to: string, today: string): string | null {
  const a = dayMs(from);
  const b = dayMs(to);
  const t = dayMs(today);
  if (a === null || b === null || t === null) return 'Pick both dates.';
  if (a > b) return 'The start is after the end.';
  if (Math.round((b - a) / DAY_MS) + 1 > MAX_DAYS) return `A range is at most ${MAX_DAYS} days.`;
  if (a < t - MAX_LOOKBACK_DAYS * DAY_MS) return `A range reaches back at most ${MAX_LOOKBACK_DAYS} days.`;
  return null;
}

// ───────── the page ─────────

/** No conversation began in the range, so there is nothing to chart or tabulate. */
export function isEmptyReport(r: Pick<LiveReport, 'peak'>): boolean {
  return r.peak === null;
}

/** A tab of the page: `order` places it, whatever order the union-merged list holds them in. */
export function sortTabs<T extends { order: number }>(tabs: readonly T[]): T[] {
  return [...tabs].sort((a, b) => a.order - b.order);
}

/** A refused report in words; the server's code is all the console carries. */
export function failureMessage(code: string): string {
  if (code === 'range_too_big') return 'That range holds too many conversations to chart. Pick a shorter one.';
  if (code === 'invalid_range') return 'That range is not valid.';
  return 'The report could not load.';
}
