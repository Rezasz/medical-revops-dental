// Content (FD-75, spec §6.9 Content, §6.12, §7 pattern 3): the library of posts, scripts, articles, ads and emails, each
// with its source, channels and status; Generate under the guardrails; a featured patient only with a signed photo
// consent on file; approval through FD-57's Content approval queue. No picture is stored or sent: `visual` describes it.

import type { PublicCheckKey } from '../assistant/guardrails/public.js';
import type { SocialNetwork } from '../integrations/contracts/social.js';
import type { IsoTime } from './common.js';
import type { BlockReason } from './gate.js';

export const CONTENT_TYPES = ['social_post', 'video_script', 'blog_article', 'ad_creative', 'email_newsletter'] as const;
export const CONTENT_STATUSES = ['drafting', 'needs_consent', 'in_review', 'approved', 'scheduled', 'published'] as const;
export const CONTENT_CHANNELS = ['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x', 'pinterest', 'nextdoor', 'website', 'email', 'ads'] as const;
export const SEO_TAGS = ['seo', 'geo', 'aeo', 'aio'] as const;
export const CONTENT_TONES = ['warm', 'professional', 'playful'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export type ContentStatus = (typeof CONTENT_STATUSES)[number];
export type ContentChannel = (typeof CONTENT_CHANNELS)[number];
export type SeoTag = (typeof SEO_TAGS)[number];
export type ContentTone = (typeof CONTENT_TONES)[number];
export type ContentSource = 'manual' | 'generated' | 'review' | 'blog' | 'tip' | 'closure' | 'consent_reel' | 'top_ad';

/** The channels each type may go to: a social post to the nine networks, the rest to their one or four places. */
export const CONTENT_CHANNELS_BY_TYPE: Readonly<Record<ContentType, readonly ContentChannel[]>> = {
  social_post: ['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x', 'pinterest', 'nextdoor'],
  video_script: ['youtube', 'tiktok', 'instagram', 'facebook'],
  blog_article: ['website'],
  ad_creative: ['ads'],
  email_newsletter: ['email'],
};

/**
 * One hit of the content check: FD-27's outbound keys with FD-70's labels, plus `patient_name` for the featured
 * patient's first or last name. A `patient_name` hit's `match` is always empty: no answer carries the name.
 */
export type ContentHitKey = PublicCheckKey | 'patient_name';
export interface ContentHitView {
  key: ContentHitKey;
  label: string;
  match: string;
}

export interface FeaturedPatient {
  patient_id: string;
  /** first and last name, from the mirror; empty when the patient is no longer in it */
  name: string;
  consent: 'on_file' | 'needed' | 'requested';
  requested_at: IsoTime | null;
  checked_at: IsoTime | null;
}

/** One account's post of an item (FD-77): a network with no connected account has none, and was skipped. */
export interface SocialPostView {
  account_id: string;
  network: SocialNetwork;
  state: 'posting' | 'published' | 'failed';
  url: string | null;
  /** the connector's code of the last failed attempt */
  error_code: string | null;
}

export interface ContentItem {
  id: number;
  type: ContentType;
  title: string;
  body: string;
  visual: string | null;
  channels: ContentChannel[];
  tags: SeoTag[];
  status: ContentStatus;
  source: ContentSource;
  source_ref: string | null;
  /** "From a 5★ Google review", "Weekly tip", … */
  source_label: string;
  ai: boolean;
  featured: FeaturedPatient | null;
  scheduled_for: IsoTime | null;
  published_at: IsoTime | null;
  review_note: string | null;
  hits: ContentHitView[];
  version: number;
  updated_at: IsoTime;
  /** the open Content approval item (a conversation id), when there is one */
  approval_id: number | null;
  /** what was published to the social accounts, one per account tried (FD-77) */
  posts: SocialPostView[];
}

export interface ContentInput {
  type: ContentType;
  title: string;
  body: string;
  visual: string | null;
  channels: ContentChannel[];
  tags: SeoTag[];
  featured_patient_id: string | null;
  /** the version the editor started from: an edit of a moved item is 409 stale */
  version?: number;
}

export interface GenerateInput {
  type: ContentType;
  brief: string;
  tone: ContentTone;
  channels: ContentChannel[];
  tags: SeoTag[];
  from_review_id: number | null;
}

export interface QuotableReview {
  id: number;
  platform_name: string;
  excerpt: string;
  posted_at: IsoTime;
}

/** The codes a content route answers with, besides `invalid_request`, `not_found`, `unauthorized` and `forbidden`. */
export type ContentErrorCode =
  | 'content_unsafe'
  | 'stale'
  | 'bad_status'
  | 'content_full'
  | 'unknown_patient'
  | 'no_model'
  | 'model_error'
  | 'not_quotable'
  | 'generate_limit'
  | 'rate_limited'
  | 'no_featured_patient'
  | 'consent_on_file'
  | 'consent_missing'
  | 'consent_recently_requested'
  | 'no_contact'
  | 'send_failed'
  | 'posted';

type Id = { params: { id: string } };

export interface ContentApi {
  'GET /api/content': {
    query: { type?: string; status?: string; tag?: string; cursor?: string; limit?: string };
    res: { items: ContentItem[]; next: string | null; counts: Record<ContentStatus, number> };
  };
  'GET /api/content/:id': Id & { res: { item: ContentItem } };
  'POST /api/content': { body: ContentInput; res: { item: ContentItem } };
  'PUT /api/content/:id': Id & { body: ContentInput; res: { item: ContentItem } };
  'DELETE /api/content/:id': Id & { res: { ok: true } };
  'POST /api/content/generate': { body: GenerateInput; res: { item: ContentItem } };
  'POST /api/content/check': { body: { text: string; featured_patient_id: string | null }; res: { hits: ContentHitView[] } };
  'GET /api/content/quotable-reviews': { res: { reviews: QuotableReview[] } };
  'POST /api/content/:id/submit': Id & { res: { item: ContentItem } };
  /** `version`: the one the approver saw; another is 409 stale. */
  'POST /api/content/:id/approve': Id & { body: { version: number }; res: { item: ContentItem } };
  'POST /api/content/:id/decline': Id & { body: { note: string | null }; res: { item: ContentItem } };
  'POST /api/content/:id/schedule': Id & { body: { at: IsoTime | null }; res: { item: ContentItem } };
  'POST /api/content/:id/published': Id & { res: { item: ContentItem } };
  'POST /api/content/:id/request-consent': Id & {
    body: { client_ref: string };
    res: { item: ContentItem; outcome: 'sent' | 'blocked'; reason: BlockReason | null };
  };
  'POST /api/content/:id/consent-check': Id & { res: { item: ContentItem } };
}

export const CONTENT_ROUTES = [
  'GET /api/content',
  'GET /api/content/:id',
  'POST /api/content',
  'PUT /api/content/:id',
  'DELETE /api/content/:id',
  'POST /api/content/generate',
  'POST /api/content/check',
  'GET /api/content/quotable-reviews',
  'POST /api/content/:id/submit',
  'POST /api/content/:id/approve',
  'POST /api/content/:id/decline',
  'POST /api/content/:id/schedule',
  'POST /api/content/:id/published',
  'POST /api/content/:id/request-consent',
  'POST /api/content/:id/consent-check',
] as const satisfies readonly (keyof ContentApi)[];
