// Publishing approved content to the connected social accounts (FD-77, spec §6.9). This is the one module that names
// the `publish_post` tool. Every publish, the minute tick's or a staff member's Publish now, goes through publishItem,
// which reads the featured patient's photo consent and the content check again before any call: consent gone sends
// the item to needs consent, a hit sends it to drafting, and nothing is posted either way. Each (item, account) is
// claimed once in a transaction, posted with the key `post:<item>:<account>`, and tried at most 3 times in all. The
// app's clock drives timing; the network's own scheduling tool is never called. Pause all outreach does not apply:
// these are not patient messages. Logs carry item, account and post ids, outcomes and codes, never the text.
// A post a dead process left `posting` is failed as `interrupted` when the tick starts, and tried again with its key, so
// a post the network took before the crash comes back as that post (FD-145). A tick reads nothing when nothing can be
// claimed.

import type { ContentItem } from '../contracts.js';
import type { ContentPublisher } from '../content/publishers.js';
import { audit, consentOnFile, ContentError, getRowOrThrow, moveAt, rowHits, toItem, type ContentRow } from '../content/core.js';
import { consentGone, transition } from '../content/store.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { SOCIAL_NETWORKS, type SocialNetwork } from '../integrations/contracts/social.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { SocialError } from './accounts.js';

const SYSTEM: Actor = { kind: 'system' };
export const MAX_PUBLISH_ATTEMPTS = 3;
export const PUBLISH_TICK_EVERY_MS = 60_000;
const MAX_TEXT = 2200;
const MAX_VISUAL = 300;

interface Target {
  account_id: string;
  network: SocialNetwork;
  auto_publish: boolean;
}

/** The item's social networks, in the contract's order. */
function networksOf(row: ContentRow): SocialNetwork[] {
  const channels = JSON.parse(row.channels) as string[];
  return SOCIAL_NETWORKS.filter((n) => channels.includes(n));
}

/** For each of the item's networks, the connected account there (the first by id), with its auto-publish toggle. */
function targetsOf(db: Db, row: ContentRow): Target[] {
  const out: Target[] = [];
  for (const network of networksOf(row)) {
    const a = db.prepare('SELECT id, auto_publish FROM social_accounts WHERE network = ? AND connected = 1 ORDER BY id LIMIT 1').get(network) as
      | { id: string; auto_publish: number }
      | undefined;
    if (a) out.push({ account_id: a.id, network, auto_publish: a.auto_publish === 1 });
  }
  return out;
}

const labelsOf = (hits: { label: string }[]): string => [...new Set(hits.map((h) => h.label))].join(', ');

type PostState = { state: string; attempts: number } | undefined;

const postOf = (db: Db, itemId: number, accountId: string): PostState =>
  db.prepare('SELECT state, attempts FROM social_posts WHERE item_id = ? AND account_id = ?').get(itemId, accountId) as PostState;

/** Whether an (item, account) post can be claimed: no row yet, or a failed one with attempts left. */
const claimable = (post: PostState): boolean => !post || (post.state === 'failed' && post.attempts < MAX_PUBLISH_ATTEMPTS);

/**
 * Claims one (item, account) post: a new row, or a failed one with attempts left, moves to posting; one posting,
 * published or out of attempts is not claimed. The item must still be the version and status the checks read.
 */
function claim(db: Db, row: ContentRow, accountId: string): boolean {
  return db
    .transaction((): boolean => {
      const cur = db.prepare('SELECT status, version FROM content_items WHERE id = ?').get(row.id) as { status: string; version: number } | undefined;
      if (!cur || cur.version !== row.version || (cur.status !== 'approved' && cur.status !== 'scheduled')) return false;
      const post = postOf(db, row.id, accountId);
      if (!claimable(post)) return false;
      const at = nowIso();
      if (!post) {
        db.prepare("INSERT INTO social_posts (item_id, account_id, state, attempts, updated_at) VALUES (?, ?, 'posting', 1, ?)").run(row.id, accountId, at);
        return true;
      }
      return (
        db
          .prepare("UPDATE social_posts SET state = 'posting', attempts = attempts + 1, error_code = NULL, updated_at = ? WHERE item_id = ? AND account_id = ? AND state = 'failed'")
          .run(at, row.id, accountId).changes === 1
      );
    })
    .immediate();
}

async function postOne(deps: AppDeps, row: ContentRow, accountId: string, actor: Actor, signal: AbortSignal): Promise<boolean> {
  const { db } = deps;
  const client = deps.connectors.forRole('social');
  const res = client
    ? await client.call(
        'publish_post',
        { account_id: accountId, text: row.body.slice(0, MAX_TEXT), visual: row.visual === null ? null : row.visual.slice(0, MAX_VISUAL), idempotency_key: `post:${row.id}:${accountId}` },
        signal,
      )
    : ({ ok: false, code: 'unavailable' } as const);
  const at = nowIso();
  if (res.ok) {
    db.prepare("UPDATE social_posts SET state = 'published', post_id = ?, url = ?, error_code = NULL, updated_at = ? WHERE item_id = ? AND account_id = ?").run(
      res.value.post_id,
      res.value.url,
      at,
      row.id,
      accountId,
    );
  } else {
    db.prepare("UPDATE social_posts SET state = 'failed', error_code = ?, updated_at = ? WHERE item_id = ? AND account_id = ?").run(res.code, at, row.id, accountId);
  }
  const outcome = res.ok ? 'published' : 'failed';
  audit(db, actor, 'social.publish', row.id, { item: row.id, account: accountId, outcome });
  deps.log.info({ item: row.id, account_id: accountId, outcome, ...(res.ok ? { post_id: res.value.post_id } : { code: res.code }) }, 'social publish');
  return res.ok;
}

/** Published once every network with a connected account has a published post; a concurrent move wins quietly. */
function finishIfDone(db: Db, id: number, actor: Actor): void {
  const row = getRowOrThrow(db, id);
  if (row.status !== 'approved' && row.status !== 'scheduled') return;
  const targets = targetsOf(db, row);
  if (targets.length === 0) return;
  const done = targets.every((t) => db.prepare("SELECT 1 FROM social_posts WHERE item_id = ? AND account_id = ? AND state = 'published'").get(id, t.account_id));
  if (!done) return;
  try {
    transition(db, id, ['approved', 'scheduled'], 'published', { published_at: nowIso() }, actor);
  } catch (err) {
    if (!(err instanceof ContentError && (err.code === 'stale' || err.code === 'bad_status'))) throw err;
  }
}

/**
 * Publishes an approved or scheduled item: `tick` to the connected accounts with auto-publish on, `now` (Publish now)
 * to every connected account among its networks. The consent and the content check are read again first. Throws
 * ContentError bad_status, consent_missing (consent gone moves the item to needs consent; a Dentrix that did not answer
 * moves nothing) or content_unsafe (the item moves to drafting with a note naming the labels), and SocialError
 * no_accounts for Publish now with no connected account.
 */
export async function publishItem(deps: AppDeps, id: number, mode: 'tick' | 'now', actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  const { db } = deps;
  const first = getRowOrThrow(db, id);
  if (first.status !== 'approved' && first.status !== 'scheduled') throw new ContentError('bad_status', 409);
  const all = targetsOf(db, first);
  const targets = mode === 'tick' ? all.filter((t) => t.auto_publish) : all;
  if (targets.length === 0) {
    if (mode === 'now') throw new SocialError('no_accounts', 409);
    return toItem(db, first);
  }
  // The tick with nothing it could claim (all posted, or out of attempts) reads no consent and writes no audit row: it
  // only finishes an item whose last post was saved just before a crash. Publish now always reads.
  if (mode === 'tick' && !targets.some((t) => claimable(postOf(db, id, t.account_id)))) {
    finishIfDone(db, id, actor);
    return toItem(db, getRowOrThrow(db, id));
  }

  if (first.featured_patient_id !== null) {
    const consent = await consentOnFile(deps, first.featured_patient_id, signal);
    audit(db, actor, 'content.consent_check', id, { item: id, patient: first.featured_patient_id, result: consent });
    if (consent !== 'on_file') {
      if (consent === 'needed') consentGone(db, getRowOrThrow(db, id), actor);
      throw new ContentError('consent_missing', 409);
    }
  }
  // The text posted is the text checked here: a version that moves after this is not claimed.
  const row = getRowOrThrow(db, id);
  if (row.status !== 'approved' && row.status !== 'scheduled') throw new ContentError('bad_status', 409);
  const hits = rowHits(db, row);
  if (hits.length > 0) {
    moveAt(db, id, row.version, ['approved', 'scheduled'], 'drafting', { scheduled_for: null, review_note: `Found before publishing: ${labelsOf(hits)}.` }, actor);
    deps.log.warn({ item: id, hits: hits.map((h) => h.key) }, 'social publish refused');
    throw new ContentError('content_unsafe', 409, hits);
  }

  for (const t of targets) {
    if (signal.aborted) break;
    if (!claim(db, row, t.account_id)) continue;
    await postOne(deps, row, t.account_id, actor, signal);
  }
  finishIfDone(db, id, actor);
  return toItem(db, getRowOrThrow(db, id));
}

/** Publish now (a named staff member, routes): every connected account among the item's networks. */
export function publishNow(deps: AppDeps, id: number, actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  return publishItem(deps, id, 'now', actor, signal);
}

/**
 * The minute tick: scheduled items whose time has come on the practice clock, to their auto-publish accounts. An
 * approved item with no time is never the tick's. Answers how many items it went through.
 */
export async function publishDue(deps: AppDeps, now: Date, signal: AbortSignal): Promise<number> {
  const ids = deps.db
    .prepare("SELECT id FROM content_items WHERE status = 'scheduled' AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY scheduled_for, id")
    .pluck()
    .all(now.toISOString()) as number[];
  let n = 0;
  for (const id of ids) {
    if (signal.aborted) break;
    try {
      await publishItem(deps, id, 'tick', SYSTEM, signal);
      n += 1;
    } catch (err) {
      deps.log.warn({ item: id, err_class: err instanceof Error ? err.name : 'unknown', code: err instanceof ContentError || err instanceof SocialError ? err.code : null }, 'social publish tick');
    }
  }
  return n;
}

/**
 * FD-75's publisher list: the networks this module posts to, with the tick's reach (the connected accounts with
 * auto-publish on, as the system). Publish now to every connected account stays a named staff member's act
 * (`POST /api/content/:id/publish`), so a caller of the list never posts where an admin left auto-publish off.
 */
export const socialPublisher: ContentPublisher = {
  key: 'social',
  channels: SOCIAL_NETWORKS,
  async publish(deps, item, signal) {
    try {
      await publishItem(deps, item.id, 'tick', SYSTEM, signal);
      return { ok: true };
    } catch (err) {
      if (err instanceof ContentError || err instanceof SocialError) return { ok: false, code: err.code };
      throw err;
    }
  },
};

/**
 * Runs publishDue every minute of real time, on the practice clock. One round at a time; a tick while one runs is
 * skipped. `stop()` clears the timer, aborts a round in flight and waits for it.
 *
 * At start, before the timer, every `posting` row is failed as `interrupted`: main.ts starts the jobs before the app
 * listens, and one process runs one app on its database, so no round or request of this process has claimed one yet,
 * and each belongs to a process that is gone. The claim already counted its attempt; the next tick claims it like any
 * failed row with attempts left, reading consent and the check again, and posts with the same key.
 */
export function startPublishTick(deps: AppDeps, everyMs = PUBLISH_TICK_EVERY_MS): { stop(): Promise<void> } {
  const interrupted = deps.db
    .prepare("UPDATE social_posts SET state = 'failed', error_code = 'interrupted', updated_at = ? WHERE state = 'posting' RETURNING item_id, account_id")
    .all(nowIso()) as { item_id: number; account_id: string }[];
  if (interrupted.length > 0) {
    deps.log.info({ count: interrupted.length, posts: interrupted.map((p) => ({ item: p.item_id, account_id: p.account_id })) }, 'social posts interrupted');
  }
  const ctrl = new AbortController();
  let current: Promise<void> | null = null;
  let stopped = false;
  const tick = (): void => {
    if (stopped || current) return;
    current = publishDue(deps, clockNow(), ctrl.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ err_class: err instanceof Error ? err.name : 'unknown' }, 'social publish tick threw'))
      .finally(() => {
        current = null;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      ctrl.abort();
      await current;
    },
  };
}
