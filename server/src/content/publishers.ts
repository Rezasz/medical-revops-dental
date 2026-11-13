// What publishes approved content (FD-75, spec §6.9). Only these publish; every other channel (website, email, ads) is
// Mark published, where staff copy the approved text to where it belongs. Empty here: FD-77 adds the social networks.
// This file is union-merged (.gitattributes): one publisher per line in the list, never reformatted.

import type { ContentChannel, ContentItem } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { socialPublisher } from '../social/publish.js';

export interface ContentPublisher {
  key: string;
  channels: readonly ContentChannel[];
  publish(deps: AppDeps, item: ContentItem, signal: AbortSignal): Promise<{ ok: true } | { ok: false; code: string }>;
}

export const CONTENT_PUBLISHERS: readonly ContentPublisher[] = [
  socialPublisher,
];
