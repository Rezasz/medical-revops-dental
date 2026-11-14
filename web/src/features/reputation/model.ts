import type { PlatformView, PublicHitView, ReputationSummary, ReviewFilter, ReviewLinkSettings, ReviewRequestsView, ReviewView } from '@contracts';
import { REVIEW_FILTERS } from '@contracts';
import type { NavRole } from '../../app/nav';
import { ApiError } from '../../lib/api';
import { shortDate } from '../../lib/format';
import { trailingRange, type NoticeRange } from '../demo/model';

// The Reputation page's pure parts (plan FD-70 "Web"): the tiles' and hero's words, the filters on the URL, the check's
// newest-answer guard, where a hit is underlined, relative times and the fixed sentences for each refusal.

type Platform = ReviewView['platform'];

/** How long the reply box waits after the last keystroke before it asks `POST /api/reviews/check`. */
export const CHECK_DEBOUNCE_MS = 400;

/** The sheet's words, the plan's, word for word. */
export const SUGGESTIONS_COPY = 'Suggestions are a guess from the name and recent visits. Confirm before you reach out.';
export const NO_CONNECTOR_COPY = 'Connect a reviews provider in Setup to see your reviews.';
export const RULES_FOOT = 'Checked before anything is posted.';

// The server's platform keys (integrations/contracts/reviews.ts, which the barrel does not export). A Record, so the type
// checker holds this to exactly the nine.
const PLATFORM_KEYS: Readonly<Record<Platform, true>> = {
  google: true,
  facebook: true,
  yelp: true,
  zocdoc: true,
  healthgrades: true,
  ratemds: true,
  vitals: true,
  trustpilot: true,
  nextdoor: true,
};
const isPlatform = (v: string | null): v is Platform => v !== null && Object.hasOwn(PLATFORM_KEYS, v);
const isFilter = (v: string | null): v is ReviewFilter => v !== null && (REVIEW_FILTERS as readonly string[]).includes(v);

const DASH = '—';
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const stars = (avg: number | null): string => `${avg === null ? DASH : avg.toFixed(1)}★`;

export interface KpiTile {
  key: 'average' | 'total' | 'new' | 'replied';
  label: string;
  /** the whole number the tile tweens to (the average in tenths); null shows "—" */
  value: number | null;
  /** the tile's words when the tween has landed */
  text: string;
}

/** The four tiles of `GET /api/reviews/summary`. */
export function kpiTiles(s: ReputationSummary): KpiTile[] {
  return [
    { key: 'average', label: 'Average rating', value: s.average === null ? null : Math.round(s.average * 10), text: s.average === null ? DASH : stars(s.average) },
    { key: 'total', label: 'Reviews · all platforms', value: s.total, text: String(s.total) },
    { key: 'new', label: 'New this month', value: s.new_this_month, text: String(s.new_this_month) },
    { key: 'replied', label: 'Replied in 24 h', value: s.replied_24h_pct, text: s.replied_24h_pct === null ? DASH : `${s.replied_24h_pct}%` },
  ];
}

/** A tile's words for a tweened value (the average's tenths back to one decimal). */
export function tileText(tile: KpiTile, value: number): string {
  if (tile.value === null) return DASH;
  if (tile.key === 'average') return `${(value / 10).toFixed(1)}★`;
  if (tile.key === 'replied') return `${value}%`;
  return String(value);
}

/** The hero card: "4.7★ across 4 platforms". */
export function heroLine(s: ReputationSummary): string {
  return `${stars(s.average)} across ${plural(s.platforms.length, 'platform', 'platforms')}`;
}

/** The phone's hero: "4.7★ · 799 reviews · 4 platforms · 41 need a reply". */
export function mobileSummaryLine(s: ReputationSummary): string {
  return `${stars(s.average)} · ${plural(s.total, 'review', 'reviews')} · ${plural(s.platforms.length, 'platform', 'platforms')} · ${s.needs_reply} need a reply`;
}

export function filterOptions(needsReply: number): { value: ReviewFilter; label: string }[] {
  return [
    { value: 'all', label: 'All' },
    { value: 'needs_reply', label: `Needs reply · ${needsReply}` },
    { value: 'low', label: '1–3★' },
    { value: 'replied', label: 'Replied' },
  ];
}

/** A topic's change against the 30 days before, in whole points. */
export function deltaText(delta: number): { text: string; tone: 'up' | 'down' | 'flat' } {
  if (delta > 0) return { text: `▲ ${delta}`, tone: 'up' };
  if (delta < 0) return { text: `▼ ${-delta}`, tone: 'down' };
  return { text: '0', tone: 'flat' };
}

/** A topic key's words: the summary's label when it has the topic, else the key in words. */
export function topicLabel(key: string, topics: ReputationSummary['topics']): string {
  const known = topics.find((t) => t.key === key)?.label;
  if (known) return known;
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The tabs a role sees, by `order`; the list is not touched. */
export function sortTabs<T extends { order: number; roles: readonly NavRole[] }>(tabs: readonly T[], role: NavRole): T[] {
  return tabs.filter((t) => t.roles.includes(role)).sort((a, b) => a.order - b.order);
}

export interface ReviewQuery {
  filter: ReviewFilter;
  platform: Platform | null;
}

/** The feed's filters from the URL; a value the server would refuse is its default. */
export function queryFromSearch(search: URLSearchParams): ReviewQuery {
  const filter = search.get('filter');
  const platform = search.get('platform');
  return { filter: isFilter(filter) ? filter : 'all', platform: isPlatform(platform) ? platform : null };
}

/** The URL's query for the filters: "" for the defaults. */
export function searchFromQuery(q: ReviewQuery): string {
  const params = new URLSearchParams();
  if (q.filter !== 'all') params.set('filter', q.filter);
  if (q.platform !== null) params.set('platform', q.platform);
  const s = params.toString();
  return s === '' ? '' : `?${s}`;
}

/**
 * The reply box's guard on check answers: each request takes a number, and an answer is taken only when no newer one
 * has been taken already, so a slow, older answer never replaces a newer one.
 */
export function createLatest() {
  let issued = 0;
  let taken = 0;
  return {
    issue(): number {
      issued += 1;
      return issued;
    },
    accept(seq: number): boolean {
      if (seq <= taken) return false;
      taken = seq;
      return true;
    },
  };
}

/** The display name's first word when it is 2 to 20 letters (the server's `greetNameOf`): the check lets the reply greet it. */
export function greetNameOf(author: string): string | null {
  const first = author.trim().split(/\s+/)[0] ?? '';
  return /^\p{L}{2,20}$/u.test(first) ? first : null;
}

// One character as the server's `foldText` reads it: format characters dropped, accents dropped, lower case, Spanish
// opening marks dropped, curly quotes straight.
function foldChar(ch: string): string {
  if (/\p{Cf}/u.test(ch)) return '';
  return ch
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[¿¡]/g, '')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"');
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The typed text cut into runs, each marked when it lies under a hit. The server matched on folded text (lower case, no
 * accents, one space for a run of spaces), so the text is folded here character by character, keeping where each folded
 * character came from, and each match is found again there as a whole word.
 */
export function hitSpans(text: string, hits: readonly PublicHitView[]): { text: string; hit: boolean }[] {
  let folded = '';
  const start: number[] = [];
  const end: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
    const f = /\s/u.test(ch) ? (folded.endsWith(' ') ? '' : ' ') : foldChar(ch);
    if (f === '' && /\s/u.test(ch) && end.length > 0) end[end.length - 1] = i + ch.length;
    for (const c of f) {
      folded += c;
      start.push(i);
      end.push(i + ch.length);
    }
    i += ch.length;
  }
  const marked = new Array<boolean>(text.length).fill(false);
  for (const match of new Set(hits.map((h) => h.match).filter((m) => m.trim() !== ''))) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}'])${escapeRe(match)}(?![\\p{L}\\p{N}])`, 'gu');
    for (const m of folded.matchAll(pattern)) {
      const from = start[m.index];
      const to = end[m.index + m[0].length - 1];
      if (from === undefined || to === undefined) continue;
      for (let k = from; k < to; k++) marked[k] = true;
    }
  }
  const spans: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = spans.at(-1);
    if (last && last.hit === marked[i]) last.text += text[i];
    else spans.push({ text: text[i] ?? '', hit: marked[i] ?? false });
  }
  return spans.length === 0 ? [{ text: '', hit: false }] : spans;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Just now", "25 min ago", "2 h ago", "Yesterday", "4 days ago", then the date. `nowMs` is the server's clock. */
export function relativeTime(iso: string, nowMs: number): string {
  const ago = nowMs - Date.parse(iso);
  if (ago < MINUTE) return 'Just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (ago < 2 * DAY) return 'Yesterday';
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)} days ago`;
  return shortDate(iso.slice(0, 10), new Date(nowMs).toISOString().slice(0, 10));
}

/** A suggestion's last visit: "Oct 12" this year, else with the year. */
export function visitDate(date: string, nowMs: number): string {
  return shortDate(date, new Date(nowMs).toISOString().slice(0, 10));
}

const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');

/** The hits of a `reply_unsafe` refusal, which the box shows in place; null for any other answer. */
export function unsafeHits(err: unknown): PublicHitView[] | null {
  if (!(err instanceof ApiError) || err.code !== 'reply_unsafe') return null;
  const hits = (err.body as { hits?: unknown } | null)?.hits;
  return Array.isArray(hits) ? (hits as PublicHitView[]) : [];
}

const ALREADY = 'This review already has a reply.';

/** The fixed sentence for a refused post. */
export function postErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'already_replied':
      return ALREADY;
    case 'post_in_progress':
      return 'A reply to this review is being posted. Wait a moment, then reload.';
    case 'rate_limited':
      return 'Too many tries just now. Wait a minute, then try again.';
    case 'platform_error':
      return 'The review platform did not take the reply. Nothing was posted; try again in a moment.';
    case 'no_connector':
      return 'Connect a reviews provider in Setup to post replies.';
    default:
      if (err instanceof ApiError && err.status === 429) return 'Too many tries just now. Wait a minute, then try again.';
      return 'The reply could not be posted. Try again.';
  }
}

/** The fixed sentence for a refused Regenerate. */
export function regenerateErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'regenerate_limit':
      return 'This review has had 5 new drafts today. Edit this one instead.';
    case 'rate_limited':
      return 'Too many new drafts just now. Try again in a minute.';
    case 'already_replied':
      return ALREADY;
    default:
      return 'A new draft could not be written. Try again.';
  }
}

/** The fixed sentence for a refused No reply needed, suggestion or follow-up. */
export function actionErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'already_replied':
      return ALREADY;
    case 'unknown_patient':
      return 'That patient could not be found. Pick another, or no one.';
    case 'forbidden':
      return 'Only a named staff member can do this.';
    default:
      return 'That did not work. Try again.';
  }
}

/** The letter on a platform's chip. */
export function platformLetter(name: string): string {
  return name.charAt(0).toUpperCase() || '?';
}

// ───────────── review requests and platforms (FD-71) ─────────────

/** The Requests tab's words, the plan's, word for word. */
export const REQUESTS_HERO = 'Ask every patient the same way.';
export const SAME_LINK_TITLE = 'Same link for everyone';
export const SAME_LINK_COPY = 'Every patient gets the same message and the same public link. Anyone can reply privately instead. No one is filtered by how they might rate us.';
export const ROTATE_CAPTION = 'Rotates by send order — never by rating or by who the patient is.';
export const LOW_RATING_LINE = 'Low ratings always alert the office manager.';
/** The most platforms a request can link to (the server's rule). */
export const MAX_LINK_PLATFORMS = 3;

export interface BubblePart {
  text: string;
  link: boolean;
}

/** The first web link in a text: the one the preview filled in. */
const LINK = /https?:\/\/[^\s]+/;

/**
 * The preview's filled text cut at its link, which the bubble styles as one; no empty part is left. `url` is the link
 * when the caller knows it; without one, the first web link in the text is it.
 */
export function bubbleParts(sms: string, url: string | null): BubblePart[] {
  const target = url !== null && url !== '' ? url : (LINK.exec(sms)?.[0] ?? null);
  const at = target === null ? -1 : sms.indexOf(target);
  if (target === null || at < 0) return sms === '' ? [] : [{ text: sms, link: false }];
  const parts: BubblePart[] = [
    { text: sms.slice(0, at), link: false },
    { text: target, link: true },
    { text: sms.slice(at + target.length), link: false },
  ];
  return parts.filter((p) => p.text !== '');
}

export interface PlatformLines {
  connected: boolean;
  /** "4.9★ · 520 reviews"; null when not connected */
  stats: string | null;
  /** "Synced 25 min ago"; null when not connected */
  synced: string | null;
  /** "Not connected" for a platform that is not */
  status: string | null;
}

/** A platform card's lines. A platform that is not connected shows nothing the mirror may still hold. */
export function platformLines(p: PlatformView, nowMs: number): PlatformLines {
  if (!p.connected) return { connected: false, stats: null, synced: null, status: 'Not connected' };
  const rating = p.rating === null ? DASH : p.rating.toFixed(1);
  let synced = 'Not synced yet';
  if (p.synced_at !== null) {
    const ago = relativeTime(p.synced_at, nowMs);
    synced = `Synced ${ago === 'Just now' || ago === 'Yesterday' ? ago.toLowerCase() : ago}`;
  }
  return { connected: true, stats: `${rating}★ · ${plural(p.count, 'review', 'reviews')}`, synced, status: null };
}

export interface LinkChoice {
  key: PlatformView['key'];
  name: string;
  selected: boolean;
  disabled: boolean;
}

/** The platforms a link can name: connected, with a review link. The last one picked stays, and at three the rest wait. */
export function linkChoices(platforms: readonly PlatformView[], links: ReviewLinkSettings): LinkChoice[] {
  const picked = links.platforms.length;
  return platforms
    .filter((p) => p.connected && p.review_url !== null)
    .map((p) => {
      const selected = links.platforms.includes(p.key);
      return { key: p.key, name: p.name, selected, disabled: selected ? picked <= 1 : picked >= MAX_LINK_PLATFORMS };
    });
}

/** The settings with `key` picked or cleared; null when that would leave none or more than three. */
export function toggleLink(links: ReviewLinkSettings, key: PlatformView['key']): ReviewLinkSettings | null {
  const next = links.platforms.includes(key) ? links.platforms.filter((k) => k !== key) : [...links.platforms, key];
  return next.length < 1 || next.length > MAX_LINK_PLATFORMS ? null : { ...links, platforms: next };
}

/** The three tiles of the right column; a null count reads "—". */
export function requestTiles(stats: ReviewRequestsView['stats']): { label: string; text: string }[] {
  const text = (n: number | null): string => (n === null ? DASH : String(n));
  return [
    { label: 'Sent (30 days)', text: text(stats.sent_30d) },
    { label: 'Private replies (30 days)', text: text(stats.replied_30d) },
    { label: 'New reviews since on', text: text(stats.new_reviews_since_on) },
  ];
}

export function statusPill(status: ReviewRequestsView['workflow']['status']): { label: string; tone: 'success' | 'muted' } {
  switch (status) {
    case 'on':
      return { label: 'On', tone: 'success' };
    case 'off':
      return { label: 'Off', tone: 'muted' };
    case 'archived':
      return { label: 'Archived', tone: 'muted' };
    case 'missing':
      return { label: 'Not set up', tone: 'muted' };
  }
}

/** The fixed sentence for a refused link save, connect or disconnect. */
export function requestsErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'platform_in_use':
      return 'This is the only platform the review requests link to, and they are on. Switch them off or pick another link first.';
    case 'no_connector':
      return 'Connect a reviews provider in Setup to manage platforms.';
    case 'platform_error':
      return 'The review platform did not take the change. Try again in a moment.';
    case 'platform_unavailable':
      return 'That platform is no longer connected with a review link. Reload and pick another.';
    case 'forbidden':
      return 'Only an admin can do this.';
    default:
      return 'That did not work. Try again.';
  }
}

/** The range the demo note counts on Reputation: the 30 days the summary's reply share and topics read. */
export const reputationNoticeRange = (nowMs: number): NoticeRange => trailingRange(nowMs, 30);
