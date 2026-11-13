// Reputation (FD-70, spec §6.9): the reviews feed with drafted replies, the approval queue's posts, the private
// follow-up and the summary. A review's author and text are the platform's public words; nothing here links a review
// to a patient unless a staff member picked one (`linked`).

import type { PublicCheckKey } from '../assistant/guardrails/public.js';
import type { ReviewPlatform } from '../integrations/contracts/reviews.js';
import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';

/** The three public reply rules, word for word (spec §6.9): the drafting prompt and the web's Reply rules card read them. */
export const REPLY_RULES = [
  'Never confirm someone is a patient.',
  'Never mention treatment.',
  'Never discuss billing in public.',
] as const;

export const REVIEW_FILTERS = ['all', 'needs_reply', 'low', 'replied'] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

export interface PublicHitView {
  key: PublicCheckKey;
  label: string;
  match: string;
}
export type ReviewState = 'needs_reply' | 'drafted' | 'replied' | 'dismissed';
export interface ReviewView {
  id: number;
  platform: ReviewPlatform;
  platform_name: string;
  author: string;
  rating: 1 | 2 | 3 | 4 | 5;
  body: string;
  posted_at: IsoTime;
  state: ReviewState;
  low_rating: boolean;
  topics: string[];
  draft: { body: string; source: 'model' | 'template'; at: IsoTime } | null;
  reply: { body: string; at: IsoTime; by: 'app' | 'platform'; staff_name: string | null } | null;
  follow_up_id: number | null;
  linked: boolean;
}
export interface ReputationSummary {
  connector: boolean;
  average: number | null;
  total: number;
  new_this_month: number;
  /** 0–100, whole percent */
  replied_24h_pct: number | null;
  needs_reply: number;
  platforms: { key: ReviewPlatform; name: string; rating: number | null; count: number; synced_at: IsoTime | null }[];
  topics: { key: string; label: string; share: number /* 0–1 */; delta: number /* points vs the 30 days before */ }[];
}
export interface PatientSuggestion {
  patient_id: string;
  name: string;
  last_visit: LocalDate;
}

/** The codes a reputation route answers with besides the common ones (`not_found`, `invalid_request`, `forbidden`). */
export type ReviewErrorCode =
  | 'already_replied'
  | 'reply_unsafe'
  | 'post_in_progress'
  | 'platform_error'
  | 'no_connector'
  | 'regenerate_limit'
  | 'rate_limited'
  | 'unknown_patient';

type Id = { params: { id: string } };
export interface ReputationApi {
  'GET /api/reviews': { query: { filter?: ReviewFilter; platform?: string; cursor?: string; limit?: string }; res: { reviews: ReviewView[]; next: string | null } };
  'GET /api/reviews/summary': { res: ReputationSummary };
  'POST /api/reviews/check': { body: { text: string; greet_name?: string | null }; res: { hits: PublicHitView[] } };
  'POST /api/reviews/:id/regenerate': Id & { res: { review: ReviewView } };
  'POST /api/reviews/:id/reply': Id & { body: { body: string; client_ref: string }; res: { review: ReviewView } };
  'POST /api/reviews/:id/dismiss': Id & { res: { review: ReviewView } };
  'POST /api/reviews/:id/suggestions': Id & { res: { suggestions: PatientSuggestion[] } };
  'POST /api/reviews/:id/follow-up': Id & { body: { patient_id: string | null }; res: { conversation_id: number } };
  'POST /api/reviews/sync': { res: { ok: true } };
}

export const REPUTATION_ROUTES = [
  'GET /api/reviews',
  'GET /api/reviews/summary',
  'POST /api/reviews/check',
  'POST /api/reviews/:id/regenerate',
  'POST /api/reviews/:id/reply',
  'POST /api/reviews/:id/dismiss',
  'POST /api/reviews/:id/suggestions',
  'POST /api/reviews/:id/follow-up',
  'POST /api/reviews/sync',
] as const satisfies readonly (keyof ReputationApi)[];
