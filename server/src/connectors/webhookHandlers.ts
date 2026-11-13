// The connector webhook's handlers (FD-70), one per line: each names its role, the event its body must parse as, and
// what it does. FD-73 and FD-77 add theirs. git merges this file with the union driver.

import type { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { ReviewsWebhookEvent } from '../integrations/contracts/reviews.js';
import { SocialWebhookEvent } from '../integrations/contracts/social.js';
import { nudgeReviewSync } from '../reputation/sync.js';
import { nudgeSocialSync } from '../social/inbox.js';
import type { ConnectorRole } from './roles.js';
import { adsWebhook } from '../ads/leads.js';

export interface ConnectorWebhookHandler<E = unknown> {
  role: ConnectorRole;
  event: z.ZodType<E>;
  /** `ok` is 200; `retry` is 409, so the sender tries again. A throw is a 500. */
  handle(deps: AppDeps, event: E, signal: AbortSignal): Promise<'ok' | 'retry'>;
}

/** The review platforms: a new or changed review only nudges the sync, which reads it through the connector. */
export const reviewsWebhook: ConnectorWebhookHandler<ReviewsWebhookEvent> = {
  role: 'reviews',
  event: ReviewsWebhookEvent,
  async handle() {
    nudgeReviewSync();
    return 'ok';
  },
};

/**
 * The social networks (FD-77): a new comment or DM nudges that account's inbox sync, which reads it through the
 * connector. post.published is ignored: the app records the network's answer when it publishes.
 */
export const socialWebhook: ConnectorWebhookHandler<SocialWebhookEvent> = {
  role: 'social',
  event: SocialWebhookEvent,
  async handle(_deps, event) {
    if (event.type !== 'post.published') nudgeSocialSync(event.account_id);
    return 'ok';
  },
};

export const CONNECTOR_WEBHOOK_HANDLERS: readonly ConnectorWebhookHandler[] = [
  reviewsWebhook as ConnectorWebhookHandler,
  adsWebhook as ConnectorWebhookHandler,
  socialWebhook as ConnectorWebhookHandler,
];
