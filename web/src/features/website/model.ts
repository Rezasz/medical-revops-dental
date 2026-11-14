import type { SitePageSummary, SiteStats } from '@contracts';
import { buildUrl } from '../../lib/api';
import { practiceToday, shortDate } from '../../lib/format';
import { stepDay } from '../calls/model';
import { trailingRange, type NoticeRange } from '../demo/model';

// The Website page's words and numbers (plan FD-67), pure: the four tiles, a page's status and line, the live site's
// host, the preview frame's attributes, its scale and the sparkline. Nothing here reads a clock, the DOM or the network:
// "now" is passed in (the server's, serverNowMs()).

const NUMBER = new Intl.NumberFormat('en-US');
/** 8210 → "8,210". */
const count = (n: number): string => NUMBER.format(n);

/** A ratio as a percentage with at most one decimal: 0.043 → "4.3%", 0 → "0%"; none (no visitors yet) → "—". */
export function rateText(r: number | null): string {
  if (r === null || !Number.isFinite(r)) return '—';
  const pct = Math.round(r * 1000) / 10;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

export interface WebsiteTile {
  key: 'visitors' | 'bookings' | 'rate' | 'chats';
  label: string;
  value: string;
  /** the one tile drawn on the brand gradient */
  gradient?: boolean;
}

/** The four tiles of `GET /api/site/stats`, in the page's order. The visitors tile also draws `trend` (Tiles.tsx). */
export function tileTexts(s: SiteStats): WebsiteTile[] {
  return [
    { key: 'visitors', label: `Visitors · ${s.days} days`, value: count(s.visitors) },
    { key: 'bookings', label: 'Online bookings', value: count(s.bookings), gradient: true },
    { key: 'rate', label: 'Visitor → booking', value: rateText(s.visitor_to_booking) },
    { key: 'chats', label: 'Chats started', value: count(s.chats) },
  ];
}

const STATUS: Record<SitePageSummary['state'], { text: string; tone: 'published' | 'draft' | 'off' }> = {
  published: { text: 'Published', tone: 'published' },
  draft_changes: { text: 'Draft changes', tone: 'draft' },
  unpublished: { text: 'Not published', tone: 'off' },
};

/** A page's status dot and its word. */
export const statusWord = (s: SitePageSummary['state']): { text: string; tone: 'published' | 'draft' | 'off' } => STATUS[s];

/** "4,210 views · 4.3% conversion", over the last 30 days. */
export const pageLine = (p: Pick<SitePageSummary, 'views_30d' | 'conversion_rate'>): string =>
  `${count(p.views_30d)} ${p.views_30d === 1 ? 'view' : 'views'} · ${rateText(p.conversion_rate)} conversion`;

/** The live site's host for the eyebrow, from the API's `site_url`; null for anything but an http(s) URL, so the link is never another scheme. */
export function siteHost(siteUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    return null;
  }
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.host : null;
}

/** "Published today", "Published yesterday by Dana Reyes", "Published Oct 22": in practice days, against the server's `nowMs`. */
export function publishedLine(p: Pick<SitePageSummary, 'published_at' | 'published_by'>, nowMs: number): string {
  if (p.published_at === null) return 'Not published yet';
  const today = practiceToday(new Date(nowMs));
  const day = practiceToday(new Date(p.published_at));
  const when = day === today ? 'today' : day === stepDay(today, -1) ? 'yesterday' : shortDate(day, today);
  return `Published ${when}${p.published_by === null ? '' : ` by ${p.published_by}`}`;
}

export type PreviewMode = 'desktop' | 'mobile';

/** The width the page is laid out at in each mode: a desktop scaled to fit, or a phone. */
export const FRAME_WIDTH: Record<PreviewMode, number> = { desktop: 1200, mobile: 390 };

/**
 * Every attribute of the preview's `<iframe>`: the staff preview route on the app's own origin (never the live site's
 * host), `sandbox` empty so nothing in it runs or reaches the app, and a title that names the page. A page with draft
 * changes, or none published, shows its draft.
 */
export function previewFrame(p: Pick<SitePageSummary, 'id' | 'state' | 'nav_label'>, mode: PreviewMode) {
  const state = p.state === 'published' ? 'published' : 'draft';
  return {
    src: buildUrl('GET /api/site/pages/:id/preview', { params: { id: String(p.id) }, query: { state } }),
    sandbox: '',
    title: `Preview of ${p.nav_label}`,
    width: FRAME_WIDTH[mode],
    referrerPolicy: 'no-referrer' as const,
  };
}

/** How far a frame `frameWidth` wide is scaled to fit a box `boxWidth` wide: down only, and 1 before the box is measured. */
export const fitScale = (boxWidth: number, frameWidth: number): number => (boxWidth <= 0 ? 1 : Math.min(1, boxWidth / frameWidth));

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** An SVG polyline's points for `values` in a w × h box: evenly across, zero at the bottom, the largest at the top. */
export function sparkPoints(values: readonly number[], w: number, h: number): string {
  if (values.length === 0) return '';
  const max = Math.max(...values);
  const y = (v: number): number => r1(max <= 0 ? h : h - (v / max) * h);
  if (values.length === 1) return `0,${y(values[0]!)} ${w},${y(values[0]!)}`;
  return values.map((v, i) => `${r1((i * w) / (values.length - 1))},${y(v)}`).join(' ');
}

/** The tabs in their `order`, whatever order the union-merged list holds them in. */
export const sortTabs = <T extends { order: number }>(tabs: readonly T[]): T[] => [...tabs].sort((a, b) => a.order - b.order);

/** The range the demo note counts on Website stats: the 30 days its tiles read. */
export const websiteNoticeRange = (nowMs: number): NoticeRange => trailingRange(nowMs, 30);
