// Practice knowledge in SQLite (FD-39): documents, their chunks and the FTS5 index the chunks' triggers keep
// (migration 020). Every save indexes inside its own transaction, so a document is never half indexed; the limits are
// counted in the same IMMEDIATE transaction as the write. Times come from the clock. Nothing here logs.

import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  KNOWLEDGE_BODY_MAX,
  KNOWLEDGE_CHARS_MAX,
  KNOWLEDGE_DOCS_MAX,
  KNOWLEDGE_SOURCE_NAME_MAX,
  KNOWLEDGE_TITLE_MAX,
  type KnowledgeDoc,
  type KnowledgeInput,
  type KnowledgeSource,
  type ReviewEveryDays,
} from '../contracts/knowledge.js';
import type { Db } from '../db/core.js';
import { now, nowIso } from '../lib/clock.js';
import { chunkText, cleanText, ftsQuery } from './chunk.js';

const DAY_MS = 86_400_000;
/** Passages a search answers unless asked for fewer. */
const SEARCH_LIMIT = 3;
/** Passages one document gives a search while another document also matches. */
const PER_DOC_MAX = 2;

/** A request body for a document: the text as stored (cleanText), names of fields only on failure. */
export const knowledgeInput = z.strictObject({
  title: z.string().transform((s) => cleanText(s).trim()).pipe(z.string().min(1).max(KNOWLEDGE_TITLE_MAX)),
  source: z.enum(['text', 'file', 'pdf']),
  source_name: z
    .string()
    .transform((s) => cleanText(s).trim())
    .pipe(z.string().max(KNOWLEDGE_SOURCE_NAME_MAX))
    .nullable()
    .transform((s) => (s === '' ? null : s)),
  body: z
    .string()
    .transform(cleanText)
    .pipe(z.string().min(1).max(KNOWLEDGE_BODY_MAX).refine((s) => s.trim() !== '', 'empty')),
  enabled: z.boolean(),
  review_every_days: z.union([z.literal(90), z.literal(180), z.literal(365)]),
}) satisfies z.ZodType<KnowledgeInput, unknown>;

/** A document as written: FD-67's site sync may also write 'website'. */
type DocWrite = Omit<KnowledgeInput, 'source'> & { source: KnowledgeSource };

interface DocRow {
  id: number;
  title: string;
  source: KnowledgeSource;
  source_name: string | null;
  enabled: number;
  status: 'synced' | 'processing';
  review_every_days: ReviewEveryDays;
  reviewed_at: string;
  read_at: string | null;
  chars: number;
  chunks: number;
}

const DOC_COLUMNS = `d.id, d.title, d.source, d.source_name, d.enabled, d.status, d.review_every_days, d.reviewed_at, d.read_at,
  length(d.body) AS chars, (SELECT count(*) FROM knowledge_chunks c WHERE c.doc_id = d.id) AS chunks`;

/** Past its review date: reviewed_at plus review_every_days days is before `at`. */
export function isOutOfDate(reviewedAt: string, everyDays: number, at: Date): boolean {
  return Date.parse(reviewedAt) + everyDays * DAY_MS < at.getTime();
}

function view(row: DocRow, at: Date): KnowledgeDoc {
  return {
    id: row.id,
    title: row.title,
    source: row.source,
    source_name: row.source_name,
    enabled: row.enabled === 1,
    status: row.status === 'processing' ? 'processing' : isOutOfDate(row.reviewed_at, row.review_every_days, at) ? 'out_of_date' : 'synced',
    review_every_days: row.review_every_days,
    reviewed_at: row.reviewed_at,
    read_at: row.read_at,
    chunks: row.chunks,
    chars: row.chars,
  };
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

function docRow(db: Db, id: number): DocRow | undefined {
  return db.prepare(`SELECT ${DOC_COLUMNS} FROM knowledge_docs d WHERE d.id = ?`).get(id) as DocRow | undefined;
}

/** Every document, by title. */
export function listDocs(db: Db): KnowledgeDoc[] {
  const at = now();
  const rows = db.prepare(`SELECT ${DOC_COLUMNS} FROM knowledge_docs d ORDER BY lower(d.title), d.id`).all() as DocRow[];
  return rows.map((r) => view(r, at));
}

export function getDoc(db: Db, id: number): { doc: KnowledgeDoc; body: string; chunks: { seq: number; heading: string | null; chars: number }[] } | null {
  const row = docRow(db, id);
  if (!row) return null;
  const body = db.prepare('SELECT body FROM knowledge_docs WHERE id = ?').pluck().get(id) as string;
  const chunks = db.prepare('SELECT seq, heading, length(body) AS chars FROM knowledge_chunks WHERE doc_id = ? ORDER BY seq').all(id) as {
    seq: number;
    heading: string | null;
    chars: number;
  }[];
  return { doc: view(row, now()), body, chunks };
}

/** The document's chunks, written fresh: the insert trigger indexes each with the document's current title. */
function writeChunks(db: Db, docId: number, body: string): void {
  db.prepare('DELETE FROM knowledge_chunks WHERE doc_id = ?').run(docId);
  const insert = db.prepare('INSERT INTO knowledge_chunks (doc_id, seq, heading, body) VALUES (?, ?, ?, ?)');
  chunkText(body).forEach((c, i) => insert.run(docId, i + 1, c.heading, c.body));
}

function totals(db: Db): { docs: number; chars: number } {
  return db.prepare('SELECT count(*) AS docs, coalesce(sum(length(body)), 0) AS chars FROM knowledge_docs').get() as { docs: number; chars: number };
}

/** The text as stored, whoever writes it (the routes' schema already did this; the seed has not). */
const stored = (input: DocWrite): DocWrite => ({ ...input, title: cleanText(input.title).trim(), body: cleanText(input.body) });

/** Adds a document and indexes it; 'full' past 200 documents or 2 000 000 characters in all. */
export function createDoc(db: Db, input: DocWrite, createdBy: number | null): KnowledgeDoc | 'full' {
  const d = stored(input);
  return db
    .transaction((): KnowledgeDoc | 'full' => {
      const t = totals(db);
      if (t.docs >= KNOWLEDGE_DOCS_MAX || t.chars + d.body.length > KNOWLEDGE_CHARS_MAX) return 'full';
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            `INSERT INTO knowledge_docs (title, source, source_name, body, body_sha, status, enabled, review_every_days, reviewed_at, read_at, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'synced', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(d.title, d.source, d.source_name, d.body, sha(d.body), d.enabled ? 1 : 0, d.review_every_days, at, at, createdBy, at, at).lastInsertRowid,
      );
      writeChunks(db, id, d.body);
      return view(docRow(db, id)!, now());
    })
    .immediate();
}

const FIELDS = ['title', 'source', 'source_name', 'body', 'enabled', 'review_every_days'] as const;

/**
 * Saves a document. A title or body change re-chunks it and re-reads it (read_at); a change to the switch or the review
 * interval alone keeps its chunks. A save that changes something is a review: synced, reviewed now; one that changes
 * nothing writes nothing. `fields` names what changed.
 */
export function updateDoc(db: Db, id: number, input: DocWrite): { doc: KnowledgeDoc; fields: string[] } | 'not_found' | 'full' {
  const d = stored(input);
  return db
    .transaction((): { doc: KnowledgeDoc; fields: string[] } | 'not_found' | 'full' => {
      const old = db.prepare('SELECT title, source, source_name, body, enabled, review_every_days FROM knowledge_docs WHERE id = ?').get(id) as
        | (Omit<DocWrite, 'enabled'> & { enabled: number })
        | undefined;
      if (!old) return 'not_found';
      const was = { ...old, enabled: old.enabled === 1 };
      const fields = FIELDS.filter((f) => was[f] !== d[f]);
      // Nothing changed: nothing is written, and the review date stays where it was. Mark reviewed is the way to review.
      if (fields.length === 0) return { doc: view(docRow(db, id)!, now()), fields };
      if (d.body !== was.body && totals(db).chars - was.body.length + d.body.length > KNOWLEDGE_CHARS_MAX) return 'full';
      const reread = d.title !== was.title || d.body !== was.body;
      const at = nowIso();
      db.prepare(
        `UPDATE knowledge_docs SET title = ?, source = ?, source_name = ?, body = ?, body_sha = ?, status = 'synced', enabled = ?,
           review_every_days = ?, reviewed_at = ?, read_at = CASE WHEN ? THEN ? ELSE read_at END, updated_at = ?
         WHERE id = ?`,
      ).run(d.title, d.source, d.source_name, d.body, sha(d.body), d.enabled ? 1 : 0, d.review_every_days, at, reread ? 1 : 0, at, at, id);
      // After the update, so the insert trigger indexes the new title.
      if (reread) writeChunks(db, id, d.body);
      return { doc: view(docRow(db, id)!, now()), fields };
    })
    .immediate();
}

/** Mark reviewed: reviewed_at is now. Null when there is no such document. */
export function markReviewed(db: Db, id: number): KnowledgeDoc | null {
  const at = nowIso();
  const changed = db.prepare('UPDATE knowledge_docs SET reviewed_at = ?, updated_at = ? WHERE id = ?').run(at, at, id).changes;
  if (changed === 0) return null;
  return view(docRow(db, id)!, now());
}

/** A document's source, or null when there is none: the routes refuse to edit or delete a 'website' one (FD-67). */
export function docSource(db: Db, id: number): KnowledgeSource | null {
  return (db.prepare('SELECT source FROM knowledge_docs WHERE id = ?').pluck().get(id) as KnowledgeSource | undefined) ?? null;
}

/** Deletes a document; its chunks and their index rows go with it (the cascade and the delete trigger). */
export function deleteDoc(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id).changes > 0;
}

export interface SearchHit {
  doc_id: number;
  title: string;
  heading: string | null;
  body: string;
  /** the body with U+0002 before and U+0003 after each hit */
  marked: string;
  out_of_date: boolean;
}

/**
 * The best passages for a question, from enabled documents only, best first (bm25: title 3, heading 2, body 1). At most
 * two passages come from one document while others match; when that leaves slots free, the best skipped passages fill
 * them, so a base with one matching document still answers a full limit. A question with no usable word answers none.
 * An out-of-date document still answers, flagged.
 */
export function searchKnowledge(db: Db, q: string, o: { limit?: number } = {}): SearchHit[] {
  const match = ftsQuery(q);
  if (match === null) return [];
  const limit = o.limit ?? SEARCH_LIMIT;
  // Every match, ranked and without its text: the pick needs only ids, and highlight() runs for the picked ones.
  const ranked = db
    .prepare(
      `SELECT c.id, c.doc_id
         FROM knowledge_fts
         JOIN knowledge_chunks c ON c.id = knowledge_fts.rowid
         JOIN knowledge_docs d ON d.id = c.doc_id
        WHERE knowledge_fts MATCH ? AND d.enabled = 1
        ORDER BY bm25(knowledge_fts, 3.0, 2.0, 1.0), c.id`,
    )
    .all(match) as { id: number; doc_id: number }[];
  const taken = new Map<number, number>();
  const picked = new Set<number>();
  for (const r of ranked) {
    if (picked.size === limit) break;
    const n = taken.get(r.doc_id) ?? 0;
    if (n >= PER_DOC_MAX) continue;
    taken.set(r.doc_id, n + 1);
    picked.add(r.id);
  }
  for (const r of ranked) {
    if (picked.size === limit) break;
    picked.add(r.id);
  }
  // The picked ids go in as JSON: better-sqlite3 binds a JS number as a float, which FTS5's rowid test does not match.
  const rows = db
    .prepare(
      `SELECT c.id, c.doc_id, d.title, c.heading, c.body, highlight(knowledge_fts, 2, char(2), char(3)) AS marked,
              d.reviewed_at, d.review_every_days
         FROM knowledge_fts
         JOIN knowledge_chunks c ON c.id = knowledge_fts.rowid
         JOIN knowledge_docs d ON d.id = c.doc_id
        WHERE knowledge_fts MATCH ? AND c.id IN (SELECT value FROM json_each(?))`,
    )
    .all(match, JSON.stringify([...picked])) as (Omit<SearchHit, 'out_of_date'> & { id: number; reviewed_at: string; review_every_days: number })[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const at = now();
  return ranked
    .filter((r) => picked.has(r.id))
    .map((r) => {
      const { id: _id, reviewed_at, review_every_days, ...hit } = byId.get(r.id)!;
      return { ...hit, out_of_date: isOutOfDate(reviewed_at, review_every_days, at) };
    });
}

/** FD-42's SETUP_PARTS line: what reaches the model from each document. The review date stays out: it moves with the clock. */
export function knowledgePart(db: Db): unknown {
  const rows = db.prepare('SELECT id, enabled, title, body_sha FROM knowledge_docs ORDER BY id').all() as { id: number; enabled: number; title: string; body_sha: string }[];
  return rows.map((r) => [r.id, r.enabled === 1, r.title, r.body_sha]);
}
