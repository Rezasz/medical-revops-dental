import {
  CONTENT_CHANNELS_BY_TYPE,
  CONTENT_STATUSES,
  CONTENT_TYPES,
  SEO_TAGS,
  type BlockReason,
  type ContentChannel,
  type ContentHitView,
  type ContentInput,
  type ContentItem,
  type ContentStatus,
  type ContentTone,
  type ContentType,
  type FeaturedPatient,
  type SeoTag,
  type SocialPostView,
} from '@contracts';
import type { NavRole } from '../../app/nav';
import { ApiError } from '../../lib/api';
import { serverNowMs } from '../../lib/clock';
import { trailingRange, type NoticeRange } from '../demo/model';
import { BLOCK_REASON_TEXT } from '../inbox/model';

// The Content page's pure parts (plan FD-75 "Web"): the pills and the one action per status, the sheet's actions, the
// channels a type may take, the filters and sheets on the URL, and a fixed sentence for each refusal.

/** How long the item's text waits after the last keystroke before it asks `POST /api/content/check`. */
export const CHECK_DEBOUNCE_MS = 400;

/** The server's limits, so a field stops where the server would refuse (store.ts, generate.ts). */
export const LIMITS = { title: 120, visual: 300, brief: 300, note: 200, channels: 6, tags: 4 } as const;
const MAX_BODY: Readonly<Record<ContentType, number>> = { social_post: 2200, video_script: 20_000, blog_article: 20_000, ad_creative: 1000, email_newsletter: 20_000 };
export const maxBody = (type: ContentType): number => MAX_BODY[type];

export const TYPE_LABELS: Readonly<Record<ContentType, string>> = {
  social_post: 'Social post',
  video_script: 'Video script',
  blog_article: 'Blog article',
  ad_creative: 'Ad creative',
  email_newsletter: 'Email',
};

/** The type chips above the library. */
export const TYPE_FILTERS: readonly { value: ContentType | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'social_post', label: 'Social posts' },
  { value: 'video_script', label: 'Video scripts' },
  { value: 'blog_article', label: 'Blog articles' },
  { value: 'ad_creative', label: 'Ad creatives' },
  { value: 'email_newsletter', label: 'Emails' },
];

export const CHANNEL_NAMES: Readonly<Record<ContentChannel, string>> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  google_business: 'Google Business',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  x: 'X',
  pinterest: 'Pinterest',
  nextdoor: 'Nextdoor',
  website: 'Website',
  email: 'Email',
  ads: 'Ads',
};

export const TAG_LABELS: Readonly<Record<SeoTag, string>> = { seo: 'SEO', geo: 'GEO', aeo: 'AEO', aio: 'AIO' };
export const TONE_OPTIONS: readonly { value: ContentTone; label: string }[] = [
  { value: 'warm', label: 'Warm' },
  { value: 'professional', label: 'Professional' },
  { value: 'playful', label: 'Playful' },
];

const STATUS_LABELS: Readonly<Record<ContentStatus, string>> = {
  drafting: 'Drafting',
  needs_consent: 'Needs consent',
  in_review: 'In review',
  approved: 'Approved',
  scheduled: 'Scheduled',
  published: 'Published',
};

export type PillTone = 'muted' | 'warning' | 'accent' | 'success' | 'accent-2' | 'success-outline';
const PILL_TONES: Readonly<Record<ContentStatus, PillTone>> = {
  drafting: 'muted',
  needs_consent: 'warning',
  in_review: 'accent',
  approved: 'success',
  scheduled: 'accent-2',
  published: 'success-outline',
};

/** A status's pill: its words and its tone (content.css paints `.ct-pill--<tone>` from the tokens). */
export function statusPill(status: ContentStatus): { label: string; tone: PillTone } {
  return { label: STATUS_LABELS[status], tone: PILL_TONES[status] };
}

export type CardActionKey = 'approve' | 'schedule' | 'publish_now' | 'request_consent' | 'check_again' | 'edit' | 'open';
const CARD_LABELS: Readonly<Record<CardActionKey, string>> = {
  approve: 'Approve',
  schedule: 'Schedule',
  publish_now: 'Publish now',
  request_consent: 'Request consent',
  check_again: 'Check again',
  edit: 'Edit',
  open: 'Open',
};
const card = (key: CardActionKey) => ({ key, label: CARD_LABELS[key] });

type Actionable = Pick<ContentItem, 'status' | 'featured' | 'hits' | 'channels' | 'scheduled_for' | 'posts'>;

const DAY_MS = 86_400_000;
/** The server asks a patient for photo consent at most once in this many days (content/consent.ts). */
const CONSENT_ASK_EVERY_DAYS = 30;

/**
 * Whether Request consent is worth offering: a featured patient who has not been asked yet, or whose last request is
 * more than 30 days old (FD-75's review m9), by the server's clock.
 */
function consentToAsk(i: Actionable, nowMs: number): boolean {
  const f = i.featured;
  if (f === null) return false;
  if (f.consent === 'needed') return true;
  if (f.consent !== 'requested' || f.requested_at === null) return false;
  return nowMs - Date.parse(f.requested_at) > CONSENT_ASK_EVERY_DAYS * DAY_MS;
}

// The nine social networks (FD-77): a Record, so the type checker holds this to exactly SocialPostView's networks.
const SOCIAL_KEYS: Readonly<Record<SocialPostView['network'], true>> = {
  instagram: true,
  facebook: true,
  google_business: true,
  youtube: true,
  tiktok: true,
  linkedin: true,
  x: true,
  pinterest: true,
  nextdoor: true,
};
const isSocial = (c: ContentChannel): c is SocialPostView['network'] => Object.hasOwn(SOCIAL_KEYS, c);

/** The item's channels a connected account could publish to, in the item's order. */
export const socialChannels = (i: Pick<ContentItem, 'channels'>): SocialPostView['network'][] => i.channels.filter(isSocial);

/**
 * "Due": a scheduled item whose time has come, with a social network to go to and no post on its way. The tick posts it
 * itself where auto-publish is on; anywhere else it waits for Publish now.
 */
export function isDue(i: Pick<ContentItem, 'status' | 'scheduled_for' | 'channels' | 'posts'>, nowMs: number): boolean {
  return (
    i.status === 'scheduled' &&
    i.scheduled_for !== null &&
    Date.parse(i.scheduled_for) <= nowMs &&
    socialChannels(i).length > 0 &&
    !i.posts.some((p) => p.state === 'posting')
  );
}

/**
 * A card's one action. `canAct` is a named staff member: approve, schedule, publish now and request consent are theirs
 * alone (STAFF_MEMBER_ONLY), so anyone else gets Edit, or Check again, which is anyone's. An item with hits is refused at
 * approve, so its card opens it instead. A due scheduled item is Publish now. A published item is read-only: Open.
 */
export function cardAction(i: Actionable, canAct: boolean, nowMs: number = serverNowMs()): { key: CardActionKey; label: string } {
  switch (i.status) {
    case 'needs_consent':
      return card(canAct && consentToAsk(i, nowMs) ? 'request_consent' : 'check_again');
    case 'in_review':
      return card(canAct && i.hits.length === 0 ? 'approve' : 'edit');
    case 'approved':
      return card(canAct ? 'schedule' : 'edit');
    case 'scheduled':
      return card(canAct && isDue(i, nowMs) ? 'publish_now' : 'edit');
    case 'published':
      return card('open');
    default:
      return card('edit');
  }
}

export type SheetAction =
  | 'save'
  | 'submit'
  | 'request_consent'
  | 'check_again'
  | 'approve'
  | 'decline'
  | 'schedule'
  | 'unschedule'
  | 'publish_now'
  | 'mark_published'
  | 'delete';

/**
 * The item sheet's actions, from the plan's status table; a published item has none. Publish now (FD-77) is on an
 * approved or scheduled item with a social network among its channels.
 */
export function sheetActions(i: Actionable, canAct: boolean, nowMs: number = serverNowMs()): SheetAction[] {
  const staff = (...a: SheetAction[]): SheetAction[] => (canAct ? a : []);
  const publish: SheetAction[] = socialChannels(i).length > 0 ? ['publish_now'] : [];
  // An item holding a published or posting social post stays as that post's record; the server answers 409 posted.
  const del: SheetAction[] = i.posts.some((p) => p.state === 'published' || p.state === 'posting') ? [] : ['delete'];
  switch (i.status) {
    case 'drafting':
      return ['save', 'submit', ...del];
    case 'needs_consent':
      return ['save', ...(consentToAsk(i, nowMs) ? staff('request_consent') : []), 'check_again', ...del];
    case 'in_review':
      return ['save', ...staff('approve', 'decline')];
    case 'approved':
      return ['save', ...staff('schedule', ...publish, 'mark_published')];
    case 'scheduled':
      return ['save', ...staff('unschedule', ...publish, 'mark_published')];
    case 'published':
      return [];
  }
}

export interface PostResult {
  network: SocialPostView['network'];
  label: string;
  state: SocialPostView['state'] | 'skipped';
  text: string;
  /** the post's public link: http(s) only, else null */
  url: string | null;
}

const httpUrl = (u: string | null): string | null => (u !== null && /^https?:\/\//i.test(u) ? u : null);

/**
 * Who tries a failed post again. The server allows 3 attempts in all, the first included. The minute tick takes scheduled
 * items only, and Publish now is the sheet's action on an approved or scheduled item; on any other status publishItem
 * refuses the item, so nothing tries the post again.
 */
const retryNote = (status: ContentItem['status']): string =>
  status === 'scheduled'
    ? ' The schedule tries it again, up to 3 attempts in all.'
    : status === 'approved'
      ? ' Publish now tries it again, up to 3 attempts in all.'
      : '';

/**
 * Each account's result (FD-77): one line per social channel of the item, in its order. A channel with no post row had
 * no connected account and was skipped. An item nothing was tried for yet has no lines.
 */
export function postResults(i: Pick<ContentItem, 'channels' | 'posts' | 'status'>): PostResult[] {
  if (i.posts.length === 0) return [];
  return socialChannels(i).map((network) => {
    const label = CHANNEL_NAMES[network];
    const post = i.posts.find((p) => p.network === network);
    if (!post) return { network, label, state: 'skipped', text: 'Skipped: not connected', url: null };
    switch (post.state) {
      case 'published':
        return { network, label, state: 'published', text: 'Published', url: httpUrl(post.url) };
      case 'posting':
        return { network, label, state: 'posting', text: 'Posting…', url: null };
      case 'failed':
        return { network, label, state: 'failed', text: `Failed (${post.error_code ?? 'error'}).${retryNote(i.status)}`, url: null };
    }
  });
}

/** The status select: every status with its count under the type filter, after "All statuses". */
export function statusOptions(counts: Record<ContentStatus, number>): { value: ContentStatus | 'all'; label: string }[] {
  const total = CONTENT_STATUSES.reduce((n, s) => n + counts[s], 0);
  return [{ value: 'all', label: `All statuses · ${total}` }, ...CONTENT_STATUSES.map((s) => ({ value: s, label: `${STATUS_LABELS[s]} · ${counts[s]}` }))];
}

/** The tabs a role sees, by `order`; the list is not touched. */
export function sortTabs<T extends { order: number; roles: readonly NavRole[] }>(tabs: readonly T[], role: NavRole): T[] {
  return tabs.filter((t) => t.roles.includes(role)).sort((a, b) => a.order - b.order);
}

/** The channels a type may go to, in the server's order, with their names. */
export function channelOptions(type: ContentType): { value: ContentChannel; label: string }[] {
  return CONTENT_CHANNELS_BY_TYPE[type].map((c) => ({ value: c, label: CHANNEL_NAMES[c] }));
}

/** The channels kept when the type changes: those the type allows, at most 6, else its first. */
export function channelsFor(type: ContentType, channels: readonly ContentChannel[]): ContentChannel[] {
  const allowed = CONTENT_CHANNELS_BY_TYPE[type];
  const kept = [...new Set(channels)].filter((c) => allowed.includes(c)).slice(0, LIMITS.channels);
  return kept.length > 0 ? kept : allowed.slice(0, 1);
}

/** One chip pressed: on or off, never below one channel or above six. */
export function toggleChannel(channels: readonly ContentChannel[], c: ContentChannel): ContentChannel[] {
  if (channels.includes(c)) return channels.length > 1 ? channels.filter((x) => x !== c) : [...channels];
  return channels.length < LIMITS.channels ? [...channels, c] : [...channels];
}

export function toggleTag(tags: readonly SeoTag[], t: SeoTag): SeoTag[] {
  return tags.includes(t) ? tags.filter((x) => x !== t) : SEO_TAGS.filter((x) => x === t || tags.includes(x));
}

// ───────── the URL ─────────

export interface ContentQuery {
  type: ContentType | null;
  status: ContentStatus | null;
  /** `?item=<id>`: that item's sheet is open */
  item: number | null;
  /** `?generate=<type>&tags=<tag,…>`: Generate is open, prefilled */
  generate: { type: ContentType; tags: SeoTag[] } | null;
}

const isType = (v: string | null): v is ContentType => v !== null && (CONTENT_TYPES as readonly string[]).includes(v);
const isStatus = (v: string | null): v is ContentStatus => v !== null && (CONTENT_STATUSES as readonly string[]).includes(v);
const isTag = (v: string): v is SeoTag => (SEO_TAGS as readonly string[]).includes(v);

/** The page's state from the URL; a value the server would refuse is its default. */
export function contentQuery(search: URLSearchParams): ContentQuery {
  const type = search.get('type');
  const status = search.get('status');
  const item = search.get('item');
  const generate = search.get('generate');
  const tags = [...new Set((search.get('tags') ?? '').split(','))].filter(isTag).slice(0, LIMITS.tags);
  return {
    type: isType(type) ? type : null,
    status: isStatus(status) ? status : null,
    item: item !== null && /^[1-9]\d{0,9}$/.test(item) ? Number(item) : null,
    generate: generate === null ? null : { type: isType(generate) ? generate : 'social_post', tags },
  };
}

/** The URL's query for the page's state: "" for the defaults. */
export function contentSearch(q: ContentQuery): string {
  const params = new URLSearchParams();
  if (q.type !== null) params.set('type', q.type);
  if (q.status !== null) params.set('status', q.status);
  if (q.item !== null) params.set('item', String(q.item));
  if (q.generate !== null) {
    params.set('generate', q.generate.type);
    if (q.generate.tags.length > 0) params.set('tags', q.generate.tags.join(','));
  }
  const s = params.toString();
  return s === '' ? '' : `?${s}`;
}

// ───────── the editor ─────────

/** A new item's fields. */
export function blankInput(type: ContentType = 'social_post'): ContentInput {
  return { type, title: '', body: '', visual: null, channels: channelsFor(type, []), tags: [], featured_patient_id: null };
}

/** An item's fields, as the editor starts from them, with the version it saw. */
export function inputOf(i: ContentItem): ContentInput {
  return { type: i.type, title: i.title, body: i.body, visual: i.visual, channels: [...i.channels], tags: [...i.tags], featured_patient_id: i.featured?.patient_id ?? null, version: i.version };
}

/** The words the check reads, as the server joins them (core.ts `checkedText`): title, body, the picture's words. */
export function checkText(input: Pick<ContentInput, 'title' | 'body' | 'visual'>): string {
  return [input.title, input.body, input.visual ?? ''].join('\n');
}

/** Whether the fields are within the server's limits, so Save can be pressed. */
export function inputReady(input: ContentInput): boolean {
  return (
    input.title.trim().length > 0 &&
    input.title.trim().length <= LIMITS.title &&
    input.body.trim().length > 0 &&
    input.body.length <= maxBody(input.type) &&
    (input.visual ?? '').trim().length <= LIMITS.visual &&
    input.channels.length >= 1 &&
    input.channels.length <= LIMITS.channels
  );
}

/** Whether the editor's fields differ from the item's. */
export function inputChanged(input: ContentInput, item: ContentItem): boolean {
  const a = inputOf(item);
  return (
    a.type !== input.type ||
    a.title !== input.title ||
    a.body !== input.body ||
    (a.visual ?? '') !== (input.visual ?? '') ||
    a.channels.join() !== input.channels.join() ||
    a.tags.join() !== input.tags.join() ||
    a.featured_patient_id !== input.featured_patient_id
  );
}

/** The featured patient's consent in words. */
export function consentLine(f: FeaturedPatient): string {
  switch (f.consent) {
    case 'on_file':
      return 'Photo consent on file';
    case 'requested':
      return 'Photo consent requested';
    default:
      return 'Photo consent needed';
  }
}

/** The hits' labels, once each, in order. */
export const hitLabels = (hits: readonly ContentHitView[]): string[] => [...new Set(hits.map((h) => h.label))];

// ───────── refusals ─────────

const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');

/** The hits of a `content_unsafe` refusal, which the sheet shows in place; null for any other answer. */
export function unsafeHits(err: unknown): ContentHitView[] | null {
  if (!(err instanceof ApiError) || err.code !== 'content_unsafe') return null;
  const hits = (err.body as { hits?: unknown } | null)?.hits;
  return Array.isArray(hits) ? (hits as ContentHitView[]) : [];
}

const NO_MODEL = 'Generate needs an LLM key. Write it yourself with New item.';

/** The fixed sentence for a refused content call; never the server's words, except no_model's own fixed one. */
export function contentErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'no_model':
      return NO_MODEL;
    case 'stale':
      return 'Someone else changed this item. Reload it and try again.';
    case 'bad_status':
      return 'This item has moved on. Reload it to see where it is now.';
    case 'content_unsafe':
      return 'Fix the flagged words first.';
    case 'content_full':
      return 'The library holds 2000 items. Delete some drafts first.';
    case 'unknown_patient':
      return 'That patient could not be found. Pick another, or no one.';
    case 'not_quotable':
      return 'That review has no words that can be quoted. Pick another.';
    case 'generate_limit':
      return 'Generate has run 20 times this hour. Try again later, or write it yourself.';
    case 'model_error':
      return 'The draft could not be written. Try again.';
    case 'rate_limited':
      return 'Checked a moment ago. Try again in a minute.';
    case 'no_featured_patient':
      return 'This item features no patient.';
    case 'consent_on_file':
      return 'Photo consent is already on file.';
    case 'consent_missing':
      return 'No signed photo consent on file for the featured patient.';
    case 'no_accounts':
      return 'None of this item’s networks has a connected account.';
    case 'connector_error':
      return 'The social network did not answer. Try again.';
    case 'no_connector':
      return 'No social connector is set up. Add one in Setup.';
    case 'consent_recently_requested':
      return 'This patient was asked for photo consent in the last 30 days.';
    case 'no_contact':
      return 'This patient has no phone or email on file.';
    case 'send_failed':
      return 'The request could not be delivered. Try again later.';
    case 'posted':
      return 'This item was posted on a social account, so it stays as the record of that post.';
    case 'forbidden':
      return 'Only a named staff member can do this. Sign in as yourself.';
    case 'not_found':
      return 'This item no longer exists.';
    case 'invalid_request':
      return 'Check the fields and try again.';
    default:
      return 'That did not work. Try again.';
  }
}

/** What Request consent says: sent, or the gate's reason in its own fixed sentence. */
export function consentOutcomeText(outcome: 'sent' | 'blocked', reason: BlockReason | null): string {
  if (outcome === 'sent') return 'Consent request sent.';
  return `Not sent. ${reason === null ? 'The send gate held it.' : BLOCK_REASON_TEXT[reason]}`;
}


/** The range the demo note counts on the Content library: the 91 days before now, as long as the generated history. */
export const contentNoticeRange = (nowMs: number): NoticeRange => trailingRange(nowMs, 91);
