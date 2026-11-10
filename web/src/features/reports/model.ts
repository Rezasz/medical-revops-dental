import { SOURCES, type AgentReportRow, type FunnelStage, type LeadSource, type ReportOverview } from '@contracts';
import { SOURCE_LABELS, STATUS_LABELS } from '../../lib/format';

// Pure helpers for the reports screens: date ranges, delta text and chart data. No DOM.

/** Chart colours as CSS variables, so charts follow the light and dark theme (SVG attributes accept var()). */
export const BRAND = {
  accent: 'var(--accent)',
  accent2: 'var(--accent-2)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--danger)',
  muted: 'var(--muted)',
  border: 'var(--border)',
  text: 'var(--text)',
  surface: 'var(--surface)',
} as const;

// ───────────── ranges ─────────────

export type RangePreset = 'today' | '7d' | '30d' | 'custom';
const MAX_DAYS = 366;
const DAY_MS = 86_400_000;

function shiftDay(day: string, n: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive practice-day range ending today. `today` is a YYYY-MM-DD from practiceToday(). */
export function presetRange(preset: Exclude<RangePreset, 'custom'>, today: string): { from: string; to: string } {
  const days = preset === 'today' ? 1 : preset === '7d' ? 7 : 30;
  return { from: shiftDay(today, -(days - 1)), to: today };
}

/** Message for an unusable custom range, null when the server will accept it. */
export function customRangeError(from: string, to: string): string | null {
  if (!from || !to) return 'Pick both dates';
  if (from > to) return 'The start is after the end';
  const days = Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY_MS) + 1;
  return days > MAX_DAYS ? `Pick at most ${MAX_DAYS} days` : null;
}

// ───────────── deltas ─────────────

export interface DeltaView {
  arrow: '↑' | '↓' | '';
  text: string;
  tone: 'good' | 'bad' | 'neutral';
}

/**
 * Change against the previous period, as relative percent. Neutral when there is nothing to
 * compare with. `goodWhen` says which direction is an improvement (reply times: 'down').
 */
export function deltaView(value: number | null, previous: number | null, goodWhen: 'up' | 'down' = 'up'): DeltaView {
  if (value === null || previous === null || previous === 0) return { arrow: '', text: '–', tone: 'neutral' };
  const pct = Math.round(((value - previous) / previous) * 100);
  if (pct === 0) return { arrow: '', text: '0%', tone: 'neutral' };
  const up = pct > 0;
  return { arrow: up ? '↑' : '↓', text: `${Math.abs(pct)}%`, tone: up === (goodWhen === 'up') ? 'good' : 'bad' };
}

// ───────────── chart data ─────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-10-05" → "5 Oct". */
export function dayLabel(day: string): string {
  const [, m, d] = day.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''}`;
}

export function perDayChart(rows: ReportOverview['per_day']) {
  return rows.map((r) => ({ date: r.date, label: dayLabel(r.date), leads: r.leads, qualified: r.qualified }));
}

const SOURCE_COLORS: Record<LeadSource, string> = { bayut: BRAND.accent, propertyfinder: BRAND.warning, whatsapp: BRAND.accent2 };

export function sourceSlices(rows: ReportOverview['by_source']) {
  return SOURCES.flatMap((source) => {
    const count = rows.find((r) => r.source === source)?.count ?? 0;
    return count > 0 ? [{ key: source, label: SOURCE_LABELS[source], value: count, color: SOURCE_COLORS[source] }] : [];
  });
}

const STAGE_COLORS: Record<FunnelStage, string> = {
  new: BRAND.muted,
  chatting: BRAND.accent,
  qualified: BRAND.warning,
  handed_over: BRAND.accent,
  contacted: BRAND.accent2,
  viewing: BRAND.accent2,
  won: BRAND.success,
  lost: BRAND.danger,
};

export function funnelBars(rows: ReportOverview['funnel']) {
  const first = rows[0]?.count ?? 0;
  return rows.map((r) => ({
    stage: r.stage,
    label: STATUS_LABELS[r.stage],
    count: r.count,
    share: first > 0 ? r.count / first : 0,
    color: STAGE_COLORS[r.stage],
  }));
}

/** Top agents by contacted + viewing + won, with first names for the axis. */
export function leaderboard(rows: AgentReportRow[], limit = 8) {
  return [...rows]
    .sort((a, b) => b.contacted + b.viewing + b.won - (a.contacted + a.viewing + a.won) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((r) => ({ id: r.agent_id, name: r.name.split(' ')[0] ?? r.name, contacted: r.contacted, viewing: r.viewing, won: r.won }));
}

/** Two-slice data for the close-rate ring. */
export function ringData(rate: number | null) {
  if (rate === null) return [{ name: 'rest', value: 1, color: BRAND.border }];
  const r = Math.min(1, Math.max(0, rate));
  return [
    { name: 'won', value: r, color: BRAND.success },
    { name: 'rest', value: 1 - r, color: BRAND.border },
  ];
}
