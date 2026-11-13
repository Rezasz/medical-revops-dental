// Posting a public reply (FD-70, spec §6.12): the only file that names the platforms' reply tool. A reply is posted only
// by a named staff member (the route, or the approval kind behind a person's click), only after the public check passes
// on the very body being posted, and at most once: a conditional write claims `review_posts` before the call.

import { greetNameOf } from '../assistant/guardrails/public.js';
import { recordAudit, type AuditInput } from '../audit/index.js';
import type { PublicHitView, ReviewErrorCode, ReviewView } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { ConnectorErrorCode, ConnectorResult } from '../connectors/client.js';
import { getCheck, clearException } from '../exceptions/store.js';
import type { Actor } from '../exceptions/types.js';
import { nowIso, realNowMs } from '../lib/clock.js';
import { publicReplyHits } from './draft.js';
import { getReviewRow, getReviewView, type ReviewRow } from './store.js';

const MAX_BODY = 1000;
/** A claim left `posting` this long (real time) by a process that died is taken again; the call's idempotency key keeps it one reply. */
const STALE_CLAIM_MS = 5 * 60_000;
/** `review_posts.updated_at` is real time: the claim is a lock timer, so the demo offset must neither age it nor keep it young. */
const realIso = (): string => new Date(realNowMs()).toISOString();

export type ReviewFailure = ReviewErrorCode | 'not_found' | 'invalid_request' | 'forbidden';

/** A refusal the routes answer as `{ error: code }` (with `hits`, or the connector's `code`). Its message is the code. */
export class ReviewError extends Error {
  override name = 'ReviewError';
  constructor(
    readonly code: ReviewFailure,
    readonly status: number,
    readonly hits: PublicHitView[] = [],
    readonly connectorCode: ConnectorErrorCode | null = null,
  ) {
    super(code);
  }
}

/** The item a review's approval opened, when there is one: the check `review_reply_approval`, ref `review_reply:<id>`. */
export function clearReviewItem(db: Db, reviewId: number, outcome: string, actor: Actor): void {
  const row = getCheck(db, 'review_reply_approval', `review_reply:${reviewId}`);
  if (row) clearException(db, row, outcome, actor);
}

export const reviewAuditActor = (a: Actor): AuditInput['actor'] =>
  a.kind === 'staff' ? { kind: 'staff', id: a.id } : a.kind === 'break_glass' ? { kind: 'break_glass', id: null } : { kind: 'system', id: null };

function claim(db: Db, row: ReviewRow, clientRef: string, staffId: number): 'claimed' | ReviewView {
  return db
    .transaction((): 'claimed' | ReviewView => {
      const cur = getReviewRow(db, row.id) as ReviewRow;
      const post = db.prepare('SELECT client_ref, state FROM review_posts WHERE review_id = ?').get(row.id) as { client_ref: string; state: string } | undefined;
      // The same client_ref answers the first result.
      if (post?.client_ref === clientRef && post.state === 'posted') return getReviewView(db, row.id) as ReviewView;
      if (cur.reply_body !== null) throw new ReviewError('already_replied', 409);
      const at = realIso();
      const stale = new Date(realNowMs() - STALE_CLAIM_MS).toISOString();
      const won = db
        .prepare(
          `INSERT INTO review_posts (review_id, client_ref, state, staff_id, updated_at) VALUES (?, ?, 'posting', ?, ?)
           ON CONFLICT (review_id) DO UPDATE SET client_ref = excluded.client_ref, state = 'posting', staff_id = excluded.staff_id, updated_at = excluded.updated_at
           WHERE review_posts.state = 'failed' OR (review_posts.state = 'posting' AND review_posts.updated_at < ?)`,
        )
        .run(row.id, clientRef, staffId, at, stale).changes;
      if (won !== 1) throw new ReviewError('post_in_progress', 409);
      return 'claimed';
    })
    .immediate();
}

/**
 * Posts `body` as the review's public reply, as the staff member `actor`. Throws ReviewError: 404 not_found, 400
 * invalid_request, 409 already_replied, 400 reply_unsafe (with the hits, no override), 409 post_in_progress, 503
 * no_connector, 502 platform_error (the claim is left failed, so it can be tried again).
 */
export async function postReviewReply(deps: AppDeps, reviewId: number, body: string, actor: Actor, clientRef: string, signal: AbortSignal): Promise<ReviewView> {
  if (actor.kind !== 'staff') throw new ReviewError('forbidden', 403);
  const row = getReviewRow(deps.db, reviewId);
  if (!row) throw new ReviewError('not_found', 404);
  const text = body.trim();
  if (text.length < 1 || text.length > MAX_BODY) throw new ReviewError('invalid_request', 400);
  const replayed = deps.db.prepare("SELECT 1 FROM review_posts WHERE review_id = ? AND client_ref = ? AND state = 'posted'").get(row.id, clientRef);
  if (replayed) return getReviewView(deps.db, row.id) as ReviewView;
  if (row.reply_body !== null) throw new ReviewError('already_replied', 409);
  // The check runs on the very text being posted, never on the stored draft.
  const hits = publicReplyHits(deps, text, greetNameOf(row.author));
  if (hits.length > 0) throw new ReviewError('reply_unsafe', 400, hits);
  const client = deps.connectors.forRole('reviews');
  if (!client) throw new ReviewError('no_connector', 503);
  const claimed = claim(deps.db, row, clientRef, actor.id);
  if (claimed !== 'claimed') return claimed;

  let res: ConnectorResult<{ posted_at: string }>;
  try {
    res = await client.call('post_reply', { platform: row.platform, review_id: row.external_id, body: text, idempotency_key: `reply:${row.id}` }, signal);
  } catch (err) {
    deps.log.warn({ review: row.id, err_class: err instanceof Error ? err.name : 'unknown' }, 'review reply post threw');
    res = { ok: false, code: 'unavailable' };
  }
  if (!res.ok) {
    deps.db.prepare("UPDATE review_posts SET state = 'failed', updated_at = ? WHERE review_id = ?").run(realIso(), row.id);
    deps.log.warn({ review: row.id, platform: row.platform, code: res.code }, 'review reply post failed');
    throw new ReviewError('platform_error', 502, [], res.code);
  }
  const postedAt = res.value.posted_at;
  deps.db
    .transaction(() => {
      deps.db
        .prepare("UPDATE reviews SET reply_body = ?, replied_at = ?, reply_by = 'app', reply_staff_id = ? WHERE id = ? AND reply_body IS NULL")
        .run(text, postedAt, actor.id, row.id);
      deps.db.prepare("UPDATE review_posts SET state = 'posted', updated_at = ? WHERE review_id = ?").run(realIso(), row.id);
      clearReviewItem(deps.db, row.id, 'posted', actor);
      recordAudit(deps.db, { actor: reviewAuditActor(actor), action: 'review.reply_post', target: { kind: 'review', id: row.id }, detail: { review: row.id, platform: row.platform } });
    })
    .immediate();
  deps.log.info({ review: row.id, platform: row.platform }, 'review reply posted');
  return getReviewView(deps.db, row.id) as ReviewView;
}

/** No reply needed: the review leaves Needs reply and its item closes as declined. A replied review is left as it is. */
export function dismissReview(db: Db, reviewId: number, actor: Actor): ReviewView {
  const row = getReviewRow(db, reviewId);
  if (!row) throw new ReviewError('not_found', 404);
  if (row.reply_body !== null) throw new ReviewError('already_replied', 409);
  db.transaction(() => {
    if (db.prepare('UPDATE reviews SET dismissed_at = ? WHERE id = ? AND dismissed_at IS NULL').run(nowIso(), reviewId).changes === 1) {
      recordAudit(db, { actor: reviewAuditActor(actor), action: 'review.dismiss', target: { kind: 'review', id: reviewId }, detail: { review: reviewId } });
    }
    clearReviewItem(db, reviewId, 'declined', actor);
  }).immediate();
  return getReviewView(db, reviewId) as ReviewView;
}
