// The connector webhook's handlers (FD-70), one per line: each names its role, the event its body must parse as, and
// what it does. FD-73 and FD-77 add theirs. git merges this file with the union driver.

import type { z } from 'zod';
import type { AppDeps } from '../deps.js';
import { ReviewsWebhookEvent } from '../integrations/contracts/reviews.js';
import { nudgeReviewSync } from '../reputation/sync.js';
import type { ConnectorRole } from './roles.js';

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

export const CONNECTOR_WEBHOOK_HANDLERS: readonly ConnectorWebhookHandler[] = [
  reviewsWebhook as ConnectorWebhookHandler,
];
