import { z } from 'zod';
import { IsoTime } from './mockProvider.js';
import type { PmsTool } from './pms.js';

/**
 * The review platforms' role contract (FD-70, spec §6.2 role `reviews`), shared by the mock platforms and the app's
 * connector. Every tool has FD-9's `PmsTool` shape. `post_reply` is the one tool that speaks in public: in the app only
 * `reputation/post.ts` calls it, behind a named staff member and the public reply check.
 */

function tool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

export const REVIEW_PLATFORMS = ['google', 'facebook', 'yelp', 'zocdoc', 'healthgrades', 'ratemds', 'vitals', 'trustpilot', 'nextdoor'] as const;
export const ReviewPlatform = z.enum(REVIEW_PLATFORMS);
export type ReviewPlatform = z.infer<typeof ReviewPlatform>;

export const REVIEW_PLATFORM_NAMES: Readonly<Record<ReviewPlatform, string>> = {
  google: 'Google',
  facebook: 'Facebook',
  yelp: 'Yelp',
  zocdoc: 'Zocdoc',
  healthgrades: 'Healthgrades',
  ratemds: 'RateMDs',
  vitals: 'Vitals',
  trustpilot: 'Trustpilot',
  nextdoor: 'Nextdoor',
};

const Id = z.string().min(1).max(64);
const Url = z.url().max(500);

export const ReviewPlatformInfo = z.object({
  key: ReviewPlatform,
  name: z.string().min(1).max(60),
  connected: z.boolean(),
  /** the platform's own average, to one decimal; null with no reviews */
  rating: z.number().min(1).max(5).nullable(),
  review_count: z.number().int().min(0),
  public_url: Url.nullable(),
  /** where a patient writes a review (FD-71's review requests link here) */
  review_url: Url.nullable(),
});
export type ReviewPlatformInfo = z.infer<typeof ReviewPlatformInfo>;

export const PlatformReview = z.object({
  id: Id,
  /** the platform's change sequence: list_reviews' since_seq resumes after it */
  seq: z.number().int().min(0),
  platform: ReviewPlatform,
  author: z.string().min(1).max(120),
  rating: z.number().int().min(1).max(5),
  body: z.string().max(4000),
  posted_at: IsoTime,
  reply: z.object({ body: z.string().min(1).max(4096), at: IsoTime }).nullable(),
});
export type PlatformReview = z.infer<typeof PlatformReview>;

export const REVIEW_TOOLS = {
  list_platforms: tool(
    'read',
    'List every review platform, whether it is connected, and its own rating and review count.',
    z.strictObject({}),
    z.object({ platforms: z.array(ReviewPlatformInfo) }),
  ),
  connect_platform: tool(
    'write',
    'Connect a review platform, so its reviews are listed.',
    z.strictObject({ platform: ReviewPlatform }),
    z.object({ platform: ReviewPlatformInfo }),
  ),
  disconnect_platform: tool(
    'write',
    'Disconnect a review platform; its reviews are no longer listed.',
    z.strictObject({ platform: ReviewPlatform }),
    z.object({ platform: ReviewPlatformInfo }),
  ),
  list_reviews: tool(
    'read',
    "Reviews on connected platforms that changed after since_seq, oldest change first, with the platform's reply.",
    z.strictObject({ since_seq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional() }),
    z.object({ reviews: z.array(PlatformReview), next_seq: z.number().int().min(0) }),
  ),
  post_reply: tool(
    'write',
    "Post the practice's public reply to a review. The same idempotency key answers the first result.",
    z.strictObject({ platform: ReviewPlatform, review_id: Id, body: z.string().min(1).max(4096), idempotency_key: z.string().min(1).max(64) }),
    z.object({ posted_at: IsoTime }),
  ),
};

/**
 * What the platforms post to `/webhooks/connectors/reviews/mock`: ids only, never a name or text. `id` is the review's
 * id; `event_id` is the event's own, which the webhook remembers to answer a repeat as a duplicate. The handler only
 * nudges the sync, which reads the review itself. Strict: a key it does not name is refused (FD-146).
 */
export const ReviewsWebhookEvent = z.strictObject({
  event_id: z.string().min(1).max(128),
  id: Id,
  type: z.enum(['review.created', 'review.updated']),
  platform: ReviewPlatform,
  at: IsoTime,
});
export type ReviewsWebhookEvent = z.infer<typeof ReviewsWebhookEvent>;
