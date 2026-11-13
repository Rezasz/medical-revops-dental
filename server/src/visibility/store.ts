// The visibility mirror (FD-74): the four scores' weekly points and the tracked patient questions as the `visibility`
// connector last reported them, and the view the Campaigns tab reads. A question is a public search phrase; nothing here
// is about a patient. Times are practice time (the clock module).

import { SEO_TAGS, type ContentItem, type ContentStatus, type TrackedQuestion, type VisibilityScore, type VisibilityView } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import { listItems } from '../content/store.js';
import { VISIBILITY_METRICS, type TrackedQueryInfo, type VisibilityMetric } from '../integrations/contracts/visibility.js';
import { addDays, type LocalDate } from '../lib/time.js';

const DAY_MS = 86_400_000;
export const QUEUE_LIMIT = 12;
const QUEUE_PUBLISHED_DAYS = 30;
/** How long a sync keeps Today's line Live. */
const FRESH_DAYS = 2;

const METRICS: Readonly<Record<VisibilityMetric, Pick<VisibilityScore, 'label' | 'unit' | 'better'>>> = {
  google_position: { label: 'Average Google position', unit: 'position', better: 'lower' },
  ai_share: { label: 'Share of AI answers', unit: 'percent', better: 'higher' },
  answers_owned: { label: 'Answers owned', unit: 'count', better: 'higher' },
  aio_citations: { label: 'AI Overview citations', unit: 'count', better: 'higher' },
};

/** Whether an enabled connector holds the `visibility` role. */
export function visibilityConnector(db: Db): boolean {
  return db.prepare("SELECT 1 FROM integrations WHERE kind = 'connector' AND role = 'visibility' AND enabled = 1 LIMIT 1").get() !== undefined;
}

export interface SyncRow {
  as_of: LocalDate | null;
  last_ok_at: string | null;
  last_try_at: string | null;
  error_class: string | null;
}

export function syncState(db: Db): SyncRow {
  return db.prepare('SELECT as_of, last_ok_at, last_try_at, error_class FROM visibility_sync WHERE id = 1').get() as SyncRow;
}

export interface Snapshot {
  as_of: LocalDate;
  scores: { key: VisibilityMetric; value: number | null; trend: { date: LocalDate; value: number }[] }[];
  queries: TrackedQueryInfo[];
}

/** Replaces the points and the questions in one transaction, and records the sync's success. */
export function storeSnapshot(db: Db, snap: Snapshot, at: string): void {
  tx(db, () => {
    db.prepare('DELETE FROM visibility_scores').run();
    const putScore = db.prepare('INSERT INTO visibility_scores (metric, date, value) VALUES (?, ?, ?) ON CONFLICT (metric, date) DO UPDATE SET value = excluded.value');
    for (const s of snap.scores) {
      for (const p of s.trend) putScore.run(s.key, p.date, p.value);
      if (s.value !== null) putScore.run(s.key, snap.as_of, s.value);
    }
    db.prepare('DELETE FROM visibility_queries').run();
    const putQuery = db.prepare('INSERT INTO visibility_queries (id, query, google_rank, ai_overview, chatgpt, perplexity, checked_on, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const q of snap.queries) putQuery.run(q.id, q.query, q.google_rank, Number(q.ai_overview), Number(q.chatgpt), Number(q.perplexity), q.checked_on, at);
    db.prepare('UPDATE visibility_sync SET as_of = ?, last_ok_at = ?, last_try_at = ?, error_class = NULL WHERE id = 1').run(snap.as_of, at, at);
  });
}

/** A failed try keeps every point and question, and the time of the last good read. */
export function recordFailure(db: Db, errorClass: string, at: string): void {
  db.prepare('UPDATE visibility_sync SET last_try_at = ?, error_class = ? WHERE id = 1').run(at, errorClass);
}

/** The question the provider just accepted, kept at once so the tab shows it even when the sync after it fails. */
export function putQuestion(db: Db, q: TrackedQueryInfo, at: string): void {
  db.prepare(
    `INSERT INTO visibility_queries (id, query, google_rank, ai_overview, chatgpt, perplexity, checked_on, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET query = excluded.query, google_rank = excluded.google_rank, ai_overview = excluded.ai_overview,
       chatgpt = excluded.chatgpt, perplexity = excluded.perplexity, checked_on = excluded.checked_on, synced_at = excluded.synced_at`,
  ).run(q.id, q.query, q.google_rank, Number(q.ai_overview), Number(q.chatgpt), Number(q.perplexity), q.checked_on, at);
}

export function deleteQuestion(db: Db, id: string): void {
  db.prepare('DELETE FROM visibility_queries WHERE id = ?').run(id);
}

export function listQuestions(db: Db): TrackedQuestion[] {
  const rows = db.prepare('SELECT id, query, google_rank, ai_overview, chatgpt, perplexity, checked_on FROM visibility_queries ORDER BY id').all() as (Omit<
    TrackedQuestion,
    'ai_overview' | 'chatgpt' | 'perplexity'
  > & { ai_overview: number; chatgpt: number; perplexity: number })[];
  return rows.map((r) => ({ ...r, ai_overview: r.ai_overview === 1, chatgpt: r.chatgpt === 1, perplexity: r.perplexity === 1 }));
}

const tenth = (n: number): number => Math.round(n * 10) / 10;

export function listScores(db: Db): VisibilityScore[] {
  const asOf = syncState(db).as_of;
  const rows = db.prepare('SELECT metric, date, value FROM visibility_scores ORDER BY metric, date').all() as { metric: VisibilityMetric; date: LocalDate; value: number }[];
  return VISIBILITY_METRICS.map((key): VisibilityScore => {
    const trend = rows.filter((r) => r.metric === key).map((r) => ({ date: r.date, value: r.value }));
    const value = asOf === null ? null : (trend.find((p) => p.date === asOf)?.value ?? null);
    const before = asOf === null ? undefined : trend.find((p) => p.date === addDays(asOf, -28));
    return { key, ...METRICS[key], value, delta_4w: value === null || before === undefined ? null : tenth(value - before.value), trend };
  });
}

/** Not published, or published in the last 30 days; in review first, then needs consent, approved, scheduled, drafting and published; at most 12. */
const QUEUE_ORDER: readonly ContentStatus[] = ['in_review', 'needs_consent', 'approved', 'scheduled', 'drafting', 'published'];
export function buildQueue(items: readonly ContentItem[], now: Date): ContentItem[] {
  const since = now.getTime() - QUEUE_PUBLISHED_DAYS * DAY_MS;
  return items
    .filter((i) => i.status !== 'published' || (i.published_at !== null && Date.parse(i.published_at) >= since))
    .sort((a, b) => QUEUE_ORDER.indexOf(a.status) - QUEUE_ORDER.indexOf(b.status) || b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
    .slice(0, QUEUE_LIMIT);
}

/** `admin` decides whether the error class is shown: staff see none. */
export function visibilityView(db: Db, opts: { admin: boolean; now: Date }): VisibilityView {
  const sync = syncState(db);
  return {
    connector: visibilityConnector(db),
    as_of: sync.as_of,
    synced_at: sync.last_ok_at,
    error: opts.admin ? sync.error_class : null,
    scores: listScores(db),
    questions: listQuestions(db),
    queue: buildQueue(listItems(db, { tags: [...SEO_TAGS] }), opts.now),
  };
}

export interface VisibilityFacts {
  connector: boolean;
  /** a sync in the last 2 practice days */
  fresh: boolean;
  position: number | null;
  owned: number | null;
}

/** What Today's "Local search visibility" line reads. */
export function visibilityFacts(db: Db, now: Date): VisibilityFacts {
  const sync = syncState(db);
  const fresh = sync.last_ok_at !== null && Date.parse(sync.last_ok_at) > now.getTime() - FRESH_DAYS * DAY_MS;
  const scores = listScores(db);
  return {
    connector: visibilityConnector(db),
    fresh,
    position: scores.find((s) => s.key === 'google_position')?.value ?? null,
    owned: scores.find((s) => s.key === 'answers_owned')?.value ?? null,
  };
}
