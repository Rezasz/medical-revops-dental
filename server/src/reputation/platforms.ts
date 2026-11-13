// Review platforms, connected and disconnected through the `reviews` connector (FD-71, spec §6.9 "Platforms"). Each
// change is one connector call, its audit row, and then FD-70's sync, so the mirror the page reads is the connector's own
// answer. Disconnecting the only platform the review requests link to while that workflow is on is refused: it would
// leave every message without its link. Logs and audit rows carry platform keys only.

import { recordAudit } from '../audit/index.js';
import type { PlatformView } from '../contracts.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { REVIEW_PLATFORM_NAMES, REVIEW_PLATFORMS, type ReviewPlatform } from '../integrations/contracts/reviews.js';
import { getWorkflow } from '../workflows/store.js';
import { reviewAuditActor, ReviewError } from './post.js';
import { getReviewLinkSettings, linkablePlatforms, saveReviewLinkSettings } from './requests.js';
import { syncReviews } from './sync.js';

interface PlatformRow {
  key: ReviewPlatform;
  connected: number;
  rating: number | null;
  review_count: number;
  public_url: string | null;
  review_url: string | null;
  synced_at: string;
}

/** The nine platforms in the contract's order, as the mirror holds them; one never synced reads not connected. */
export function platformViews(db: Db): PlatformView[] {
  const rows = new Map((db.prepare('SELECT key, connected, rating, review_count, public_url, review_url, synced_at FROM review_platforms').all() as PlatformRow[]).map((r) => [r.key, r]));
  const linked = new Set(getReviewLinkSettings(db).platforms);
  return REVIEW_PLATFORMS.map((key) => {
    const r = rows.get(key);
    return {
      key,
      name: REVIEW_PLATFORM_NAMES[key],
      connected: r?.connected === 1,
      rating: r?.rating ?? null,
      count: r?.review_count ?? 0,
      synced_at: r?.synced_at ?? null,
      public_url: r?.public_url ?? null,
      review_url: r?.review_url ?? null,
      linked: linked.has(key),
    };
  });
}

/** The workflow is on and this is the one platform its links can still use. */
function onlyLink(db: Db, key: ReviewPlatform): boolean {
  if (getWorkflow(db, 'review_requests')?.status !== 'on') return false;
  const urls = linkablePlatforms(db);
  const usable = getReviewLinkSettings(db).platforms.filter((p) => urls.has(p));
  return usable.length === 1 && usable[0] === key;
}

// One change at a time per database: the check that a platform is not the last link and the disconnect that follows must
// not interleave with another disconnect, or two of two platforms could both go.
const queue = new WeakMap<Db, Promise<unknown>>();
function serial<T>(db: Db, work: () => Promise<T>): Promise<T> {
  const run = (queue.get(db) ?? Promise.resolve()).then(work);
  queue.set(db, run.catch(() => undefined));
  return run;
}

/**
 * Connects or disconnects one platform: 409 no_connector with no `reviews` connector, 409 platform_in_use for the last
 * link platform of a workflow that is on, 502 platform_error when the connector refuses. A disconnected platform leaves
 * the link settings. Answers the platforms as the resync left them.
 */
export function setPlatformConnected(deps: AppDeps, key: ReviewPlatform, on: boolean, actor: Actor, signal: AbortSignal): Promise<PlatformView[]> {
  const { db } = deps;
  return serial(db, async () => {
    const client = deps.connectors.forRole('reviews');
    if (!client) throw new ReviewError('no_connector', 409);
    if (!on && onlyLink(db, key)) throw new ReviewError('platform_in_use', 409);
    const res = await client.call(on ? 'connect_platform' : 'disconnect_platform', { platform: key }, signal);
    if (!res.ok) throw new ReviewError('platform_error', 502, [], res.code);
    recordAudit(db, { actor: reviewAuditActor(actor), action: on ? 'review.platform_connect' : 'review.platform_disconnect', target: { kind: 'platform', id: key }, detail: { platform: key } });
    if (!on) {
      const links = getReviewLinkSettings(db);
      if (links.platforms.includes(key)) saveReviewLinkSettings(db, { ...links, platforms: links.platforms.filter((p) => p !== key) });
    }
    await syncReviews(deps, signal);
    return platformViews(db);
  });
}
