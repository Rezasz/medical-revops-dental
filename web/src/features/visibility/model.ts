import type { ContentItem, VisibilityScore } from '@contracts';
import type { NavRole } from '../../app/nav';
import { ApiError } from '../../lib/api';
import { shortDate } from '../../lib/format';

// The SEO·GEO·AEO·AIO tab's pure parts (plan FD-74 "Web"): the tiles' values and arrows, the rank pills, the sparkline's
// path, the fixed sentences for each refusal, and the Campaigns page's choice of what to show for a path and a width.
// The Campaigns shell's rules live here too: they are pure, and this task owns both folders.

const DASH = '—';
const WEEK_MS = 7 * 86_400_000;

/** Below this width the Campaigns page stacks the tabs' cards; the CSS uses the same width. */
export const CAMPAIGNS_WIDE_QUERY = '(min-width: 768px)';

/** The Content page's generate sheet, for a blog article tagged seo (FD-75's `contentQuery` reads it). */
export const NEW_ARTICLE_HREF = '/content?generate=blog_article&tags=seo';

/** A queue card opens its item in the Content page (FD-75's `contentQuery` reads `?item=`). */
export function queueHref(item: Pick<ContentItem, 'id'>): string {
  return `/content?item=${item.id}`;
}

// ───────── the tiles ─────────

/** A trimmed one-decimal number: 12 → "12", 31.25 → "31.3". */
const tenths = (n: number): string => String(Number(n.toFixed(1)));

export type RankTone = 'success' | 'accent' | 'muted';

/** Google #: 1–3 success, 4–10 accent, over 10 muted, a dash when unranked. */
export function rankPill(rank: number | null): { label: string; tone: RankTone } {
  if (rank === null) return { label: DASH, tone: 'muted' };
  return { label: String(rank), tone: rank <= 3 ? 'success' : rank <= 10 ? 'accent' : 'muted' };
}

const UNIT_WORDS: Readonly<Record<VisibilityScore['unit'], string>> = {
  position: 'avg. position',
  percent: 'of AI answers',
  count: 'questions',
};

/** A tile's value and unit; a dash before the first sync, or when no question is ranked. */
export function scoreValue(s: Pick<VisibilityScore, 'value' | 'unit'>): { value: string; unit: string } {
  const unit = UNIT_WORDS[s.unit];
  if (s.value === null) return { value: DASH, unit };
  return { value: s.unit === 'position' ? s.value.toFixed(1) : s.unit === 'percent' ? `${tenths(s.value)}%` : tenths(s.value), unit };
}

export type DeltaTone = 'success' | 'danger' | 'muted';
export interface DeltaView {
  direction: 'up' | 'down' | 'flat' | 'none';
  /** success when the change is the better way for this score (lower for position), danger when it is the worse way */
  tone: DeltaTone;
  /** the size of the change, without a sign: the arrow carries the direction */
  text: string;
  /** for a screen reader */
  label: string;
}

/** The four-week change as an arrow: which way it moved, and whether `better` makes that good. */
export function deltaView(s: Pick<VisibilityScore, 'delta_4w' | 'better' | 'unit'>): DeltaView {
  const d = s.delta_4w;
  if (d === null) return { direction: 'none', tone: 'muted', text: DASH, label: 'No change to compare yet' };
  const size = tenths(Math.abs(d));
  if (Number(size) === 0) return { direction: 'flat', tone: 'muted', text: 'No change', label: 'No change in 4 weeks' };
  const up = d > 0;
  const good = s.better === 'higher' ? up : !up;
  const text = s.unit === 'percent' ? `${size} pts` : size;
  return { direction: up ? 'up' : 'down', tone: good ? 'success' : 'danger', text, label: `${up ? 'Up' : 'Down'} ${text} in 4 weeks, ${good ? 'better' : 'worse'}` };
}

/**
 * The sparkline's path in a `width` × `height` box with `pad` on every side: weekly points left to right, the largest value
 * at the top. A single point, or a constant series, is a flat line mid-box. No trend, no path.
 */
export function sparkPath(trend: VisibilityScore['trend'], width: number, height: number, pad: number): string | null {
  if (trend.length === 0) return null;
  const mid = height / 2;
  if (trend.length === 1) return `M${pad} ${mid} L${width - pad} ${mid}`;
  const values = trend.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo;
  // The server leaves out a week with no value, so x follows the whole weeks since the first point, and a missing week
  // lifts the pen. Dates that do not read as strictly later weeks fall back to one slot per point.
  const first = Date.parse(trend[0]!.date);
  let weeks = trend.map((p) => Math.round((Date.parse(p.date) - first) / WEEK_MS));
  if (weeks.some((w, i) => !Number.isFinite(w) || (i > 0 && w <= weeks[i - 1]!))) weeks = trend.map((_, i) => i);
  const step = (width - 2 * pad) / weeks[weeks.length - 1]!;
  return trend
    .map((p, i) => {
      const x = Number((pad + weeks[i]! * step).toFixed(2));
      const y = span === 0 ? mid : Number((height - pad - ((p.value - lo) / span) * (height - 2 * pad)).toFixed(2));
      return `${i === 0 || weeks[i]! - weeks[i - 1]! > 1 ? 'M' : 'L'}${x} ${y}`;
    })
    .join(' ');
}

const COMPACT_LABELS: Readonly<Record<VisibilityScore['key'], string>> = {
  google_position: 'Avg. position',
  ai_share: 'AI share',
  answers_owned: 'Answers owned',
  aio_citations: 'AIO citations',
};

/** The strip's order: Answers owned first, on the brand gradient, then the rest as the server lists them. */
export function tileOrder<T extends Pick<VisibilityScore, 'key'>>(scores: readonly T[]): T[] {
  return [...scores.filter((s) => s.key === 'answers_owned'), ...scores.filter((s) => s.key !== 'answers_owned')];
}

/** The phone card's four values in the order given, each with its arrow. */
export function compactItems(scores: readonly VisibilityScore[]): { key: VisibilityScore['key']; label: string; value: string; delta: DeltaView }[] {
  return scores.map((s) => ({ key: s.key, label: COMPACT_LABELS[s.key], value: scoreValue(s).value, delta: deltaView(s) }));
}

/** The footer: when the data is from. `today` is the practice's date. */
export function footerText(asOf: string | null, today: string): string {
  return `${asOf === null ? 'Not synced yet' : `Updated ${shortDate(asOf, today)}`} · refreshes daily`;
}

export const NO_CONNECTOR_COPY = 'Connect a search-visibility provider in Setup.';
export const NOT_SYNCED_COPY = 'Nothing has been read from the provider yet. An admin can use Refresh now.';

// ───────── tracked questions ─────────

/** Add is on once the question has 3 characters; the server holds the rest (160, folding, no names or numbers). */
export function canTrack(text: string): boolean {
  return text.trim().length >= 3;
}

const code = (err: unknown): string => (err instanceof ApiError ? err.code : '');

/** One fixed sentence for each refusal; a refusal's own words, and the question, are never shown. */
export function visibilityErrorText(err: unknown): string {
  switch (code(err)) {
    case 'refresh_limit':
      return 'Search visibility was refreshed in the last 10 minutes. Try again soon.';
    case 'exists':
      return 'You already track that question.';
    case 'questions_full':
      return 'You track 50 questions, the most there is room for. Remove one first.';
    case 'looks_personal':
      return 'Track a public search phrase, never a patient’s name, email or phone number.';
    case 'invalid_request':
      return 'A question is 3 to 160 characters.';
    case 'no_connector':
      return NO_CONNECTOR_COPY;
    case 'provider_error':
      return 'The search-visibility provider did not answer. Try again in a moment.';
    case 'forbidden':
      return 'Only an admin can change what is tracked.';
    default:
      return 'That did not work. Try again.';
  }
}

/** The error class alone, for the console. */
export function failureCode(err: unknown): string {
  return code(err) || (err instanceof Error ? err.name : 'error');
}

// ───────── the Campaigns shell ─────────

interface TabLike {
  key: string;
  order: number;
  /** omitted: both roles */
  roles?: readonly NavRole[];
}

/** The tabs a role sees, by `order`; the list is not touched. */
export function sortCampaignTabs<T extends TabLike>(tabs: readonly T[], role: NavRole): T[] {
  return tabs.filter((t) => t.roles === undefined || t.roles.includes(role)).sort((a, b) => a.order - b.order);
}

export type CampaignView<T> = { kind: 'none' } | { kind: 'redirect'; to: string } | { kind: 'tab'; tab: T } | { kind: 'stack'; tabs: T[] };

/**
 * What `/campaigns/:tab` shows. From 768px, a path that names no tab the role may see goes to the first tab. On a phone,
 * `/campaigns` stacks every visible tab's card, a tab's own path shows its Panel, and an unknown one goes back to the stack.
 */
export function campaignView<T extends TabLike>(tabs: readonly T[], role: NavRole, key: string | undefined, wide: boolean): CampaignView<T> {
  const visible = sortCampaignTabs(tabs, role);
  const first = visible[0];
  if (first === undefined) return { kind: 'none' };
  const tab = key === undefined || key === '' ? undefined : visible.find((t) => t.key === key);
  if (tab !== undefined) return { kind: 'tab', tab };
  if (wide) return { kind: 'redirect', to: `/campaigns/${first.key}` };
  return key === undefined || key === '' ? { kind: 'stack', tabs: visible } : { kind: 'redirect', to: '/campaigns' };
}
