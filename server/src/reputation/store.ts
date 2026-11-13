// The reviews mirror (FD-70): platforms and reviews as the `reviews` connector lists them, each review's drafted reply,
// and the views, summary and Today facts read from them. A review's author and text are the platform's public words.
// Upserts are keyed on (platform, external_id), so two processes syncing at once store each review once.

import { PRACTICE_TIME_ZONE, type IsoTime, type ReputationSummary, type ReviewFilter, type ReviewView } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { REVIEW_PLATFORM_NAMES, type PlatformReview, type ReviewPlatform, type ReviewPlatformInfo } from '../integrations/contracts/reviews.js';
import { nowIso } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { topicsOf, topicSummary } from './topics.js';

export interface ReviewRow {
  id: number;
  platform: ReviewPlatform;
  external_id: string;
  author: string;
  rating: number;
  body: string;
  posted_at: IsoTime;
  reply_body: string | null;
  replied_at: IsoTime | null;
  reply_by: 'app' | 'platform' | null;
  reply_staff_id: number | null;
  draft_body: string | null;
  draft_source: 'model' | 'template' | null;
  draft_at: IsoTime | null;
  regen_day: string | null;
  regen_count: number;
  dismissed_at: IsoTime | null;
  topics: string;
  synced_at: IsoTime;
}

const DAY_MS = 86_400_000;

export function getReviewRow(db: Db, id: number): ReviewRow | null {
  return (db.prepare('SELECT * FROM reviews WHERE id = ?').get(id) as ReviewRow | undefined) ?? null;
}

/** Whether an enabled connector holds the `reviews` role. */
export function reviewsConnector(db: Db): boolean {
  return db.prepare("SELECT 1 FROM integrations WHERE kind = 'connector' AND role = 'reviews' AND enabled = 1 LIMIT 1").get() !== undefined;
}

export function upsertPlatforms(db: Db, platforms: readonly ReviewPlatformInfo[]): void {
  const at = nowIso();
  const put = db.prepare(
    `INSERT INTO review_platforms (key, name, connected, rating, review_count, public_url, review_url, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET name = excluded.name, connected = excluded.connected, rating = excluded.rating, review_count = excluded.review_count,
       public_url = excluded.public_url, review_url = excluded.review_url, synced_at = excluded.synced_at`,
  );
  db.transaction(() => {
    for (const p of platforms) put.run(p.key, p.name, p.connected ? 1 : 0, p.rating, p.review_count, p.public_url, p.review_url, at);
  }).immediate();
}

/**
 * Stores one page of the platform's reviews and the cursor after it, in one IMMEDIATE transaction. A review first seen
 * gets its topics; a reply that first shows up on the platform is kept as `platform`'s (the app's own reply is never
 * overwritten). Answers the ids that were added and the ones a platform reply just arrived on.
 */
export function storeReviewPage(db: Db, reviews: readonly PlatformReview[], nextSeq: number): { added: number[]; repliedElsewhere: number[] } {
  const at = nowIso();
  const insert = db.prepare(
    `INSERT INTO reviews (platform, external_id, author, rating, body, posted_at, reply_body, replied_at, reply_by, topics, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (platform, external_id) DO NOTHING`,
  );
  const update = db.prepare('UPDATE reviews SET author = ?, rating = ?, body = ?, synced_at = ? WHERE id = ?');
  const reply = db.prepare("UPDATE reviews SET reply_body = ?, replied_at = ?, reply_by = 'platform' WHERE id = ? AND reply_body IS NULL");
  return db
    .transaction(() => {
      const added: number[] = [];
      const repliedElsewhere: number[] = [];
      for (const r of reviews) {
        const info = insert.run(r.platform, r.id, r.author, r.rating, r.body, r.posted_at, r.reply?.body ?? null, r.reply?.at ?? null, r.reply ? 'platform' : null, JSON.stringify(topicsOf(r.body)), at);
        if (info.changes === 1) {
          added.push(Number(info.lastInsertRowid));
          continue;
        }
        const id = db.prepare('SELECT id FROM reviews WHERE platform = ? AND external_id = ?').pluck().get(r.platform, r.id) as number;
        update.run(r.author, r.rating, r.body, at, id);
        if (r.reply && reply.run(r.reply.body, r.reply.at, id).changes === 1) repliedElsewhere.push(id);
      }
      db.prepare('INSERT INTO review_sync_state (id, next_seq) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET next_seq = MAX(next_seq, excluded.next_seq)').run(nextSeq);
      return { added, repliedElsewhere };
    })
    .immediate();
}

export function syncState(db: Db): { next_seq: number; last_ok_at: IsoTime | null; error_class: string | null } {
  return (db.prepare('SELECT next_seq, last_ok_at, error_class FROM review_sync_state WHERE id = 1').get() as
    | { next_seq: number; last_ok_at: IsoTime | null; error_class: string | null }
    | undefined) ?? { next_seq: 0, last_ok_at: null, error_class: null };
}

export function recordSyncOutcome(db: Db, errorClass: string | null): void {
  db.prepare(
    `INSERT INTO review_sync_state (id, next_seq, last_ok_at, error_class) VALUES (1, 0, ?, ?)
     ON CONFLICT (id) DO UPDATE SET last_ok_at = COALESCE(excluded.last_ok_at, last_ok_at), error_class = excluded.error_class`,
  ).run(errorClass === null ? nowIso() : null, errorClass);
}

export function saveDraft(db: Db, id: number, draft: { body: string; source: 'model' | 'template' }): void {
  db.prepare('UPDATE reviews SET draft_body = ?, draft_source = ?, draft_at = ? WHERE id = ?').run(draft.body, draft.source, nowIso(), id);
}

// ───────────── views ─────────────

export function reviewView(db: Db, r: ReviewRow): ReviewView {
  const staff =
    r.reply_staff_id === null
      ? null
      : ((db.prepare("SELECT first_name || ' ' || last_name FROM agents WHERE id = ?").pluck().get(r.reply_staff_id) as string | undefined) ?? null);
  const followUp = db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_ref = ? ORDER BY id DESC LIMIT 1").pluck().get(`review_followup:${r.id}`) as
    | number
    | undefined;
  return {
    id: r.id,
    platform: r.platform,
    platform_name: REVIEW_PLATFORM_NAMES[r.platform] ?? r.platform,
    author: r.author,
    rating: r.rating as ReviewView['rating'],
    body: r.body,
    posted_at: r.posted_at,
    state: r.reply_body !== null ? 'replied' : r.dismissed_at !== null ? 'dismissed' : r.draft_body !== null ? 'drafted' : 'needs_reply',
    low_rating: r.rating <= 3,
    topics: parseJson<string[]>(r.topics, []),
    draft: r.draft_body !== null && r.draft_source !== null && r.draft_at !== null ? { body: r.draft_body, source: r.draft_source, at: r.draft_at } : null,
    reply: r.reply_body !== null && r.replied_at !== null ? { body: r.reply_body, at: r.replied_at, by: r.reply_by ?? 'platform', staff_name: staff } : null,
    follow_up_id: followUp ?? null,
    linked: db.prepare('SELECT 1 FROM review_links WHERE review_id = ?').get(r.id) !== undefined,
  };
}

export function getReviewView(db: Db, id: number): ReviewView | null {
  const r = getReviewRow(db, id);
  return r ? reviewView(db, r) : null;
}

/** Unreplied and not dismissed: the Needs reply filter and count. */
const NEEDS_REPLY = 'reply_body IS NULL AND dismissed_at IS NULL';
const FILTER_SQL: Record<ReviewFilter, string> = {
  all: '1 = 1',
  needs_reply: NEEDS_REPLY,
  low: 'rating <= 3',
  replied: 'reply_body IS NOT NULL',
};

/** Newest first; the cursor is the last row's `posted_at` and id. */
export function listReviewViews(db: Db, q: { filter: ReviewFilter; platform: ReviewPlatform | null; after: { posted_at: string; id: number } | null; limit: number }): {
  reviews: ReviewView[];
  next: { posted_at: string; id: number } | null;
} {
  const where = [FILTER_SQL[q.filter]];
  const args: (string | number)[] = [];
  if (q.platform !== null) {
    where.push('platform = ?');
    args.push(q.platform);
  }
  if (q.after !== null) {
    where.push('(posted_at < ? OR (posted_at = ? AND id < ?))');
    args.push(q.after.posted_at, q.after.posted_at, q.after.id);
  }
  const rows = db.prepare(`SELECT * FROM reviews WHERE ${where.join(' AND ')} ORDER BY posted_at DESC, id DESC LIMIT ?`).all(...args, q.limit + 1) as ReviewRow[];
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return { reviews: page.map((r) => reviewView(db, r)), next: rows.length > q.limit && last ? { posted_at: last.posted_at, id: last.id } : null };
}

/** FD-76 reads these: reviews posted after a time, at or above a rating, newest first. */
export function reviewsFor(db: Db, q: { posted_after?: IsoTime; min_rating?: number }): ReviewView[] {
  const rows = db
    .prepare('SELECT * FROM reviews WHERE posted_at > ? AND rating >= ? ORDER BY posted_at DESC, id DESC')
    .all(q.posted_after ?? '', q.min_rating ?? 1) as ReviewRow[];
  return rows.map((r) => reviewView(db, r));
}

export function reputationSummary(db: Db, now: Date): ReputationSummary {
  const platforms = db.prepare('SELECT key, name, rating, review_count, synced_at FROM review_platforms WHERE connected = 1 ORDER BY review_count DESC, key').all() as {
    key: ReviewPlatform;
    name: string;
    rating: number | null;
    review_count: number;
    synced_at: IsoTime;
  }[];
  const rated = platforms.filter((p) => p.rating !== null && p.review_count > 0);
  const weight = rated.reduce((n, p) => n + p.review_count, 0);
  const total = platforms.reduce((n, p) => n + p.review_count, 0);
  const month = localParts(now, PRACTICE_TIME_ZONE).date.slice(0, 7);
  const t = now.getTime();
  const last60 = db.prepare('SELECT posted_at, replied_at, topics FROM reviews WHERE posted_at > ?').all(new Date(t - 60 * DAY_MS).toISOString()) as {
    posted_at: IsoTime;
    replied_at: IsoTime | null;
    topics: string;
  }[];
  // Of the last 30 days' reviews at least 24 hours old, the share replied (by either) within 24 hours.
  const judged = last60.filter((r) => Date.parse(r.posted_at) > t - 30 * DAY_MS && Date.parse(r.posted_at) <= t - DAY_MS);
  const fast = judged.filter((r) => r.replied_at !== null && Date.parse(r.replied_at) - Date.parse(r.posted_at) <= DAY_MS).length;
  const thisMonth = (db.prepare('SELECT posted_at FROM reviews WHERE posted_at > ?').pluck().all(new Date(t - 32 * DAY_MS).toISOString()) as string[]).filter(
    (p) => localParts(new Date(p), PRACTICE_TIME_ZONE).date.slice(0, 7) === month && Date.parse(p) <= t,
  ).length;
  return {
    connector: reviewsConnector(db),
    average: weight === 0 ? null : Math.round((rated.reduce((n, p) => n + (p.rating as number) * p.review_count, 0) / weight) * 10) / 10,
    total,
    new_this_month: thisMonth,
    replied_24h_pct: judged.length === 0 ? null : Math.round((fast / judged.length) * 100),
    needs_reply: db.prepare(`SELECT COUNT(*) FROM reviews WHERE ${NEEDS_REPLY}`).pluck().get() as number,
    platforms: platforms.map((p) => ({ key: p.key, name: p.name, rating: p.rating, count: p.review_count, synced_at: p.synced_at })),
    topics: topicSummary(
      last60.map((r) => ({ posted_at: r.posted_at, topics: parseJson<string[]>(r.topics, []) })),
      now,
    ),
  };
}

/** Today's "Reviews and reputation" line (FD-58). */
export interface ReviewFacts {
  connector: boolean;
  connected: number;
  average: number | null;
  needs_reply: number;
}
export function reviewFacts(db: Db, now: Date): ReviewFacts {
  const s = reputationSummary(db, now);
  return { connector: s.connector, connected: s.platforms.length, average: s.average, needs_reply: s.needs_reply };
}
