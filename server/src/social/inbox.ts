// Comments and DMs into the shared inbox (FD-77, spec §6.9): the `social` connector's new comments and DMs on each
// connected account with routing on become inbound messages on the `social` channel. A DM at or after the account's
// routed_at runs FD-15's default chain (FD-30's assistant may answer, through the gate); an older one is history and
// runs DM_HISTORY_CHAIN, which is empty. A comment runs COMMENT_CHAIN alone, which never holds the assistant. FD-14's dedupe on the provider's message id makes a repeat a no-op, so two syncs at once import each
// message once. Logs carry account and conversation ids, counts and error classes, never a name or a text.

import { handleInbound } from '../channels/inbound.js';
import type { NormalizedInbound } from '../channels/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { SocialComment, SocialMessage } from '../integrations/contracts/social.js';
import { now } from '../lib/clock.js';
import { syncAccounts } from './accounts.js';
import { publicCommentHandler } from './comments.js';

/** A comment's chain: the public comment handler and nothing else. */
export const COMMENT_CHAIN = [publicCommentHandler] as const;
/** A DM from before routing went on: imported and counted, with no handler, so no assistant turn and no send. */
export const DM_HISTORY_CHAIN = [] as const;

const PAGE = 200;
const MAX_PAGES = 5;
const BACKFILL_DAYS = 7;
const BACKFILL_MAX = 50;
const MAX_TEXT = 4000;
const DAY_MS = 86_400_000;
export const SOCIAL_ACCOUNTS_EVERY_MS = 30 * 60_000;
export const SOCIAL_INBOX_EVERY_MS = 5 * 60_000;
export const SOCIAL_NUDGE_MS = 3_000;

interface Cursors {
  connected: number;
  route_inbox: number;
  comments_seq: number | null;
  messages_seq: number | null;
  routed_at: string | null;
}

const cursorsOf = (db: Db, id: string): Cursors | undefined =>
  db.prepare('SELECT connected, route_inbox, comments_seq, messages_seq, routed_at FROM social_accounts WHERE id = ?').get(id) as Cursors | undefined;

const routed = (c: Cursors | undefined): c is Cursors => c !== undefined && c.connected === 1 && c.route_inbox === 1;

/** Moves a cursor on, only while the account is still routed: one turned off mid-sync keeps its place. */
function saveCursor(db: Db, id: string, column: 'comments_seq' | 'messages_seq', seq: number): void {
  db.prepare(`UPDATE social_accounts SET ${column} = ? WHERE id = ? AND connected = 1 AND route_inbox = 1`).run(seq, id);
}

/**
 * Reads one kind from the cursor, at most 5 pages of 200. With no cursor (routing just turned on) it reads from the
 * start and keeps the last 7 days, the newest 50; after that, everything new.
 */
async function readNew<T extends { at: string }>(
  cursor: number | null,
  page: (since: number) => Promise<{ items: T[]; next_seq: number } | null>,
): Promise<{ items: T[]; next_seq: number } | null> {
  let since = cursor ?? 0;
  let items: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const res = await page(since);
    if (!res) return null;
    items.push(...res.items);
    const done = res.next_seq === since || res.items.length < PAGE;
    since = res.next_seq;
    if (done) break;
  }
  if (cursor === null) {
    const from = now().getTime() - BACKFILL_DAYS * DAY_MS;
    items = items.filter((x) => Date.parse(x.at) >= from).slice(-BACKFILL_MAX);
  }
  return { items, next_seq: since };
}

function inboundOf(from: string, to: string, text: string, id: string, at: string): NormalizedInbound {
  return { channel: 'social', from, to, body: text.slice(0, MAX_TEXT), subject: null, media: [], provider_message_id: id, received_at: at };
}

function writeThread(db: Db, conversationId: number, t: { account_id: string; kind: 'dm' | 'comment'; ref: string; post_id: string | null; author: string }): void {
  db.prepare('INSERT OR IGNORE INTO social_threads (conversation_id, account_id, kind, external_ref, post_id, author_name) VALUES (?, ?, ?, ?, ?, ?)').run(
    conversationId,
    t.account_id,
    t.kind,
    t.ref,
    t.post_id,
    t.author.slice(0, 120),
  );
}

/**
 * One account's new DMs and comments into the inbox. Nothing happens unless the account is connected with routing on.
 * The thread row is written before the message's handlers run, so the comment handler reads its author. Throws
 * nothing for a connector error: that kind waits for the next sync.
 */
export async function syncSocialInbox(deps: AppDeps, accountId: string, signal: AbortSignal): Promise<{ dms: number; comments: number }> {
  const db = deps.db;
  const counts = { dms: 0, comments: 0 };
  const start = cursorsOf(db, accountId);
  if (!routed(start)) return counts;
  const client = deps.connectors.forRole('social');
  if (!client) return counts;

  const dms = await readNew<SocialMessage>(start!.messages_seq, async (since) => {
    const res = await client.call('list_messages', { account_id: accountId, since_seq: since, limit: PAGE }, signal);
    return res.ok ? { items: res.value.messages, next_seq: res.value.next_seq } : null;
  });
  // Routing turned off while the page was read: nothing of it is imported. routed_at is read here, after the page, so a
  // toggle off and on during the read counts what was read as history, the side that sends nothing.
  const after = cursorsOf(db, accountId);
  if (dms && routed(after) && !signal.aborted) {
    const from = after.routed_at === null ? null : Date.parse(after.routed_at);
    for (const m of dms.items) {
      const inbound = inboundOf(`dm:${accountId}:${m.user_id}`, accountId, m.text, m.id, m.at);
      const history = from === null || Date.parse(m.at) < from;
      const result = history ? handleInbound(deps, inbound, DM_HISTORY_CHAIN) : handleInbound(deps, inbound);
      writeThread(db, result.conversation.id, { account_id: accountId, kind: 'dm', ref: m.user_id, post_id: null, author: m.user_name });
      if (!result.duplicate) counts.dms += 1;
    }
    saveCursor(db, accountId, 'messages_seq', dms.next_seq);
  }
  if (signal.aborted) return counts;

  const comments = await readNew<SocialComment>(start!.comments_seq, async (since) => {
    const res = await client.call('list_comments', { account_id: accountId, since_seq: since, limit: PAGE }, signal);
    return res.ok ? { items: res.value.comments, next_seq: res.value.next_seq } : null;
  });
  if (comments && routed(cursorsOf(db, accountId)) && !signal.aborted) {
    for (const c of comments.items) {
      // The practice's own replies are its messages, already in the thread when sent from here.
      if (c.author_id === accountId) continue;
      const root = c.parent_id ?? c.id;
      const result = handleInbound(deps, inboundOf(`cm:${accountId}:${root}`, accountId, c.text, c.id, c.at), COMMENT_CHAIN);
      writeThread(db, result.conversation.id, { account_id: accountId, kind: 'comment', ref: root, post_id: c.post_id, author: c.author_name });
      if (!result.duplicate) counts.comments += 1;
    }
    saveCursor(db, accountId, 'comments_seq', comments.next_seq);
  }
  return counts;
}

// ───────────── the job ─────────────

export interface SocialSyncJob {
  nudge(accountId: string): void;
  stop(): Promise<void>;
}

let active: SocialSyncJob | null = null;

/** The webhook's nudge: the running job syncs that account 3 seconds later (nudges inside that wait fold into one). */
export function nudgeSocialSync(accountId: string): void {
  active?.nudge(accountId);
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

/**
 * Syncs the accounts at once and every 30 minutes, each routed inbox every 5 minutes, and an account 3 s after a
 * nudge, all on real-time timers. Each account's sync is single-flight: a call while one runs folds into one more run
 * after it. `stop()` clears the timers, aborts a round in flight and waits for it. The times are options for tests.
 */
export function startSocialSync(
  deps: AppDeps,
  opts: { accountsEveryMs?: number; inboxEveryMs?: number; nudgeMs?: number } = {},
): SocialSyncJob {
  const ctrl = new AbortController();
  const running = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const nudges = new Map<string, NodeJS.Timeout>();
  let stopped = false;

  const run = (key: string, work: () => Promise<unknown>): void => {
    if (stopped) return;
    if (running.has(key)) {
      again.add(key);
      return;
    }
    const p = work()
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ job: 'social_sync', account_id: key === '*' ? null : key, err_class: classOf(err) }, 'social sync failed'))
      .finally(() => {
        running.delete(key);
        if (again.delete(key) && !stopped) run(key, work);
      });
    running.set(key, p);
  };

  const inbox = (accountId: string): void => run(accountId, () => syncSocialInbox(deps, accountId, ctrl.signal));
  const inboxes = (): void => {
    for (const id of deps.db.prepare('SELECT id FROM social_accounts WHERE connected = 1 AND route_inbox = 1 ORDER BY id').pluck().all() as string[]) inbox(id);
  };
  const accounts = (): void =>
    run('*', async () => {
      if (!deps.connectors.forRole('social')) return;
      await syncAccounts(deps, ctrl.signal);
      inboxes();
    });

  const first = setTimeout(accounts, 0);
  first.unref();
  const accountsTimer = setInterval(accounts, opts.accountsEveryMs ?? SOCIAL_ACCOUNTS_EVERY_MS);
  accountsTimer.unref();
  const inboxTimer = setInterval(inboxes, opts.inboxEveryMs ?? SOCIAL_INBOX_EVERY_MS);
  inboxTimer.unref();

  const job: SocialSyncJob = {
    nudge(accountId) {
      if (stopped || nudges.has(accountId)) return;
      const t = setTimeout(() => {
        nudges.delete(accountId);
        inbox(accountId);
      }, opts.nudgeMs ?? SOCIAL_NUDGE_MS);
      t.unref();
      nudges.set(accountId, t);
    },
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(accountsTimer);
      clearInterval(inboxTimer);
      for (const t of nudges.values()) clearTimeout(t);
      nudges.clear();
      if (active === job) active = null;
      ctrl.abort();
      await Promise.all([...running.values()]);
    },
  };
  active = job;
  return job;
}
