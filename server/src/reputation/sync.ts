// The reviews sync (FD-70): the `reviews` connector's platforms and reviews into the mirror, a draft and an approval item
// for each new unreplied review of the last 30 days, and a push to the admins for a low rating. It never posts. One run
// per process at a time (a second call joins the running one); across processes the store's upserts and the approval
// item's ops_ref keep each review and item once. The job runs it every 15 minutes of real time, and 5 seconds after a
// webhook nudge.

import { greetNameOf } from '../assistant/guardrails/public.js';
import { updateConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { ApprovalError, requestApproval } from '../exceptions/approvals.js';
import type { Actor } from '../exceptions/types.js';
import { REVIEW_PLATFORM_NAMES } from '../integrations/contracts/reviews.js';
import { getCheck, upsertCheck } from '../exceptions/store.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { PRACTICE_TIME_ZONE, type ReviewView } from '../contracts.js';
import { draftPublicReply } from './draft.js';
import { clearReviewItem, ReviewError } from './post.js';
import { getReviewRow, getReviewView, recordSyncOutcome, saveDraft, storeReviewPage, syncState, upsertPlatforms, type ReviewRow } from './store.js';

const SYSTEM: Actor = { kind: 'system' };
const PAGE = 200;
const MAX_PAGES = 10;
const MAX_QUEUED = 20;
const NEW_DAYS = 30;
const PREVIEW_CHARS = 280;
const DAY_MS = 86_400_000;
export const REVIEW_SYNC_EVERY_MS = 15 * 60_000;
export const NUDGE_DELAY_MS = 5_000;

export interface SyncResult {
  added: number;
  drafted: number;
}

class SyncFailed extends Error {
  override name = 'SyncFailed';
}

const running = new WeakMap<Db, Promise<SyncResult>>();

/** Runs a sync, or joins the one already running over this database. Never posts; never throws for the connector. */
export function syncReviews(deps: AppDeps, signal: AbortSignal): Promise<SyncResult> {
  const cur = running.get(deps.db);
  if (cur) return cur;
  const run = runSync(deps, signal).finally(() => running.delete(deps.db));
  running.set(deps.db, run);
  return run;
}

const errClass = (err: unknown): string => (err instanceof SyncFailed ? err.message : err instanceof Error ? err.name : 'unknown');

async function runSync(deps: AppDeps, signal: AbortSignal): Promise<SyncResult> {
  const client = deps.connectors.forRole('reviews');
  if (!client) return { added: 0, drafted: 0 };
  let added = 0;
  try {
    const platforms = await client.call('list_platforms', {}, signal);
    if (!platforms.ok) throw new SyncFailed(platforms.code);
    upsertPlatforms(deps.db, platforms.value.platforms);
    let repliedElsewhere = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const since = syncState(deps.db).next_seq;
      const res = await client.call('list_reviews', { since_seq: since, limit: PAGE }, signal);
      if (!res.ok) throw new SyncFailed(res.code);
      const stored = storeReviewPage(deps.db, res.value.reviews, res.value.next_seq);
      added += stored.added.length;
      // A reply that first shows up on the platform closes the review's item.
      for (const id of stored.repliedElsewhere) clearReviewItem(deps.db, id, 'replied_elsewhere', SYSTEM);
      repliedElsewhere += stored.repliedElsewhere.length;
      if (res.value.reviews.length < PAGE || res.value.next_seq <= since) break;
    }
    const drafted = await queueNew(deps, signal);
    recordSyncOutcome(deps.db, null);
    deps.log.info({ added, drafted, replied_elsewhere: repliedElsewhere }, 'reviews synced');
    return { added, drafted };
  } catch (err) {
    recordSyncOutcome(deps.db, errClass(err));
    deps.log.warn({ added, err_class: errClass(err) }, 'reviews sync failed');
    return { added, drafted: 0 };
  }
}

/** Unreplied, not dismissed, posted in the last 30 days, and with no approval row yet: newest first, at most 20. */
function candidates(db: Db, now: Date): ReviewRow[] {
  return db
    .prepare(
      `SELECT r.* FROM reviews r
       WHERE r.posted_at > ? AND r.reply_body IS NULL AND r.dismissed_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM exception_checks c WHERE c.check_key = 'review_reply_approval' AND c.ref = 'review_reply:' || r.id)
       ORDER BY r.posted_at DESC, r.id DESC LIMIT ?`,
    )
    .all(new Date(now.getTime() - NEW_DAYS * DAY_MS).toISOString(), MAX_QUEUED) as ReviewRow[];
}

/** A draft (when there is none) and an approval item for each candidate; a low rating is high priority and pushes to the admins. */
async function queueNew(deps: AppDeps, signal: AbortSignal): Promise<number> {
  let drafted = 0;
  for (const c of candidates(deps.db, clockNow())) {
    if (signal.aborted) break;
    const platform = REVIEW_PLATFORM_NAMES[c.platform];
    if (c.draft_body === null) {
      const draft = await draftPublicReply(deps, { kind: 'review', text: c.body, rating: c.rating, greet_name: greetNameOf(c.author), where: platform }, signal);
      saveDraft(deps.db, c.id, draft);
      drafted += 1;
    }
    const row = getReviewRow(deps.db, c.id) as ReviewRow;
    // A reply or dismissal that landed while drafting: nothing to approve.
    if (row.reply_body !== null || row.dismissed_at !== null) continue;
    let item;
    try {
      item = requestApproval(
        deps.db,
        'review_reply',
        {
          ref: String(row.id),
          title: `${row.rating}★ review on ${platform}`,
          patient_id: null,
          preview: previewOf(row, row.draft_body ?? ''),
        },
        SYSTEM,
      );
    } catch (err) {
      // No Review-reply approval workflow on this install: the drafts wait on Reputation.
      if (err instanceof ApprovalError) {
        deps.log.warn({ review: row.id, err_class: err.name, code: err.code }, 'review reply approval not opened');
        break;
      }
      throw err;
    }
    if (row.rating <= 3) {
      updateConversation(deps.db, item.id, { priority: 'high' }, SYSTEM);
      void deps.notifier.notify(
        { role: 'admin' },
        // The tag is the review's id: a later push about the same review replaces this one.
        { title: `New ${row.rating}★ review on ${platform}`, body: 'A low rating needs a reply and a private follow-up.', url: '/reputation?filter=low', tag: `review:${row.id}` },
      );
    }
  }
  return drafted;
}

// ───────────── Regenerate ─────────────

export const REGENERATE_PER_REVIEW_DAY = 5;
export const REGENERATE_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
/** Install-wide Regenerate starts in the last minute of real time (one process serves the install). */
const regenerated: number[] = [];

const previewOf = (row: ReviewRow, draft: string): { label: string; value: string }[] => [
  { label: 'Review', value: row.body.slice(0, PREVIEW_CHARS) },
  { label: 'Draft reply', value: draft },
];

/**
 * Regenerate (and the card's Draft a reply): a new draft for the review, replacing the stored one and its item's
 * preview. At most 5 per review per practice day (429 regenerate_limit) and 30 a minute across the install (429
 * rate_limited). Throws ReviewError not_found, already_replied.
 */
export async function regenerateDraft(deps: AppDeps, reviewId: number, signal: AbortSignal): Promise<ReviewView> {
  const row = getReviewRow(deps.db, reviewId);
  if (!row) throw new ReviewError('not_found', 404);
  if (row.reply_body !== null) throw new ReviewError('already_replied', 409);
  const now = realNowMs();
  while (regenerated.length > 0 && (regenerated[0] as number) <= now - MINUTE_MS) regenerated.shift();
  if (regenerated.length >= REGENERATE_PER_MINUTE) throw new ReviewError('rate_limited', 429);
  const day = localParts(clockNow(), PRACTICE_TIME_ZONE).date;
  // One conditional UPDATE counts the day's Regenerates, so two clicks at once cannot both pass the fifth.
  const counted = deps.db
    .prepare(
      `UPDATE reviews SET regen_count = CASE WHEN regen_day IS ? THEN regen_count + 1 ELSE 1 END, regen_day = ?
       WHERE id = ? AND (regen_day IS NOT ? OR regen_count < ?)`,
    )
    .run(day, day, row.id, day, REGENERATE_PER_REVIEW_DAY).changes;
  if (counted !== 1) throw new ReviewError('regenerate_limit', 429);
  regenerated.push(now);
  const draft = await draftPublicReply(
    deps,
    { kind: 'review', text: row.body, rating: row.rating, greet_name: greetNameOf(row.author), where: REVIEW_PLATFORM_NAMES[row.platform] },
    signal,
  );
  deps.db
    .transaction(() => {
      saveDraft(deps.db, row.id, draft);
      const item = getCheck(deps.db, 'review_reply_approval', `review_reply:${row.id}`);
      if (item && item.state === 'pending') {
        upsertCheck(deps.db, { check_key: item.check_key, ref: item.ref, patient_id: item.patient_id, state: item.state, data: { ...item.data, preview: previewOf(row, draft.body) } });
      }
    })
    .immediate();
  return getReviewView(deps.db, row.id) as ReviewView;
}

/** Tests only: forget the install-wide minute. */
export function resetRegenerateLimitForTests(): void {
  regenerated.length = 0;
}

// ───────────── the job ─────────────

interface ReviewSyncJob {
  stop(): Promise<void>;
  nudge(): void;
}

let active: ReviewSyncJob | null = null;

/** The webhook's nudge: the running job syncs 5 seconds later (nudges inside that wait fold into one). No job, nothing. */
export function nudgeReviewSync(): void {
  active?.nudge();
}

/**
 * Syncs at once, then every `everyMs` of real time, and after a nudge. With no `reviews` connector each run does nothing.
 * `stop()` waits for a running sync, so the database outlives it. `nudgeMs` is an option so a test need not wait 5 s.
 */
export function startReviewSync(deps: AppDeps, everyMs = REVIEW_SYNC_EVERY_MS, nudgeMs = NUDGE_DELAY_MS): ReviewSyncJob {
  const ctrl = new AbortController();
  let current: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let nudgeTimer: NodeJS.Timeout | null = null;

  const tick = (): void => {
    if (stopped) return;
    if (current) {
      again = true;
      return;
    }
    current = syncReviews(deps, ctrl.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ err_class: err instanceof Error ? err.name : 'unknown' }, 'reviews sync threw'))
      .finally(() => {
        current = null;
        if (again && !stopped) {
          again = false;
          tick();
        }
      });
  };

  const first = setTimeout(tick, 0);
  first.unref();
  const timer = setInterval(tick, everyMs);
  timer.unref();

  const job: ReviewSyncJob = {
    nudge() {
      if (stopped || nudgeTimer) return;
      nudgeTimer = setTimeout(() => {
        nudgeTimer = null;
        tick();
      }, nudgeMs);
      nudgeTimer.unref();
    },
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      if (nudgeTimer) clearTimeout(nudgeTimer);
      if (active === job) active = null;
      ctrl.abort();
      await current;
    },
  };
  active = job;
  return job;
}
