// The content library's store (FD-75, spec §6.9 Content): items, their edits and their moves. Every move is one
// conditional UPDATE on status and version (core.ts `moveAt`). Send for approval opens FD-57's Content approval item;
// no job, automation or model call ever approves, schedules or publishes. Logs carry ids, statuses and codes only.

import { z } from 'zod';
import {
  CONTENT_CHANNELS,
  CONTENT_CHANNELS_BY_TYPE,
  CONTENT_STATUSES,
  CONTENT_TYPES,
  SEO_TAGS,
  type ContentInput,
  type ContentItem,
  type ContentSource,
  type ContentStatus,
  type ContentType,
  type IsoTime,
  type SeoTag,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { ApprovalError, requestApproval } from '../exceptions/approvals.js';
import type { Actor } from '../exceptions/types.js';
import { nowIso, now as clockNow } from '../lib/clock.js';
import {
  APPROVAL_CHECK,
  audit,
  closeApproval,
  consentOnFile,
  ContentError,
  getRowOrThrow,
  moveAt,
  rowHits,
  staffIdOf,
  toItem,
  type ContentRow,
  type MovePatch,
} from './core.js';

export { ContentError, getItem } from './core.js';

export const MAX_ITEMS = 2000;
const MAX_BODY: Readonly<Record<ContentType, number>> = { social_post: 2200, video_script: 20_000, blog_article: 20_000, ad_creative: 1000, email_newsletter: 20_000 };
const TYPE_LABELS: Readonly<Record<ContentType, string>> = {
  social_post: 'Social post',
  video_script: 'Video script',
  blog_article: 'Blog article',
  ad_creative: 'Ad creative',
  email_newsletter: 'Email',
};

const input = z
  .strictObject({
    type: z.enum(CONTENT_TYPES),
    title: z.string().trim().min(1).max(120),
    body: z.string().max(20_000).refine((v) => v.trim() !== ''),
    visual: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .transform((v) => (v === '' ? null : v)),
    channels: z.array(z.enum(CONTENT_CHANNELS)).min(1).max(6),
    tags: z.array(z.enum(SEO_TAGS)).max(4),
    featured_patient_id: z.string().min(1).max(64).nullable(),
    version: z.number().int().positive().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.body.length > MAX_BODY[v.type]) ctx.addIssue({ code: 'custom', path: ['body'], message: 'too long for the type' });
    if (new Set(v.channels).size !== v.channels.length || v.channels.some((c) => !CONTENT_CHANNELS_BY_TYPE[v.type].includes(c))) {
      ctx.addIssue({ code: 'custom', path: ['channels'], message: 'not for the type' });
    }
    if (new Set(v.tags).size !== v.tags.length) ctx.addIssue({ code: 'custom', path: ['tags'], message: 'repeated' });
  });
export type ValidInput = z.output<typeof input>;

/** The input checked against the limits: 400 invalid_request naming the fields, never their values. */
export function validInput(raw: unknown): ValidInput {
  const parsed = input.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ContentError('invalid_request', 400, [], [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))]);
}

function requireKnownPatient(db: Db, patientId: string | null): void {
  if (patientId !== null && db.prepare('SELECT 1 FROM crm_patients WHERE id = ?').get(patientId) === undefined) throw new ContentError('unknown_patient', 400);
}

// ───────────── create, edit, delete ─────────────

/**
 * A new item in `drafting` (New item, Generate, an FD-76 automation; FD-76 then calls submitItem). At most 2000 items
 * (409 content_full). An AI draft is audited as generated, anything else as created.
 */
export function createItem(db: Db, raw: ContentInput & { source: ContentSource; source_ref: string | null; ai: boolean }, actor: Actor): ContentItem {
  const { source, source_ref, ai, ...rest } = raw;
  const v = validInput(rest);
  requireKnownPatient(db, v.featured_patient_id);
  return db
    .transaction(() => {
      if ((db.prepare('SELECT COUNT(*) FROM content_items').pluck().get() as number) >= MAX_ITEMS) throw new ContentError('content_full', 409);
      const at = nowIso();
      const id = Number(
        db
          .prepare(
            `INSERT INTO content_items (type, title, body, visual, channels, tags, status, source, source_ref, ai, featured_patient_id, consent_state,
               created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'drafting', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            v.type,
            v.title,
            v.body,
            v.visual,
            JSON.stringify(v.channels),
            JSON.stringify(v.tags),
            source,
            source_ref,
            ai ? 1 : 0,
            v.featured_patient_id,
            v.featured_patient_id === null ? null : 'needed',
            staffIdOf(actor),
            staffIdOf(actor),
            at,
            at,
          ).lastInsertRowid,
      );
      audit(db, actor, ai ? 'content.generate' : 'content.create', id, { item: id, type: v.type });
      return toItem(db, getRowOrThrow(db, id));
    })
    .immediate();
}

/** Where an edit leaves an item: back to drafting from review, approved or scheduled; as it was otherwise. */
const EDIT_SENDS_BACK: readonly ContentStatus[] = ['in_review', 'approved', 'scheduled'];

/**
 * An edit. A published item is read-only (409 bad_status); a `version` that is not the item's is 409 stale. An edit in
 * review, approved or scheduled sends the item back to drafting and declines its approval item as `edited`. A new
 * featured patient starts with consent needed.
 */
export function updateItem(db: Db, id: number, raw: ContentInput, actor: Actor): ContentItem {
  const v = validInput(raw);
  requireKnownPatient(db, v.featured_patient_id);
  return db
    .transaction(() => {
      const cur = getRowOrThrow(db, id);
      if (cur.status === 'published') throw new ContentError('bad_status', 409);
      if (v.version !== undefined && v.version !== cur.version) throw new ContentError('stale', 409);
      const status: ContentStatus = EDIT_SENDS_BACK.includes(cur.status) ? 'drafting' : cur.status;
      const samePatient = v.featured_patient_id === cur.featured_patient_id;
      const changed = db
        .prepare(
          `UPDATE content_items SET type = ?, title = ?, body = ?, visual = ?, channels = ?, tags = ?, featured_patient_id = ?, consent_state = ?,
             consent_requested_at = ?, consent_checked_at = ?, status = ?, scheduled_for = ?, version = version + 1, updated_by = ?, updated_at = ?
           WHERE id = ? AND status = ? AND version = ?`,
        )
        .run(
          v.type,
          v.title,
          v.body,
          v.visual,
          JSON.stringify(v.channels),
          JSON.stringify(v.tags),
          v.featured_patient_id,
          samePatient ? cur.consent_state : v.featured_patient_id === null ? null : 'needed',
          samePatient ? cur.consent_requested_at : null,
          samePatient ? cur.consent_checked_at : null,
          status,
          status === 'drafting' ? null : cur.scheduled_for,
          staffIdOf(actor),
          nowIso(),
          id,
          cur.status,
          cur.version,
        ).changes;
      if (changed !== 1) throw new ContentError('stale', 409);
      if (cur.status === 'in_review') closeApproval(db, id, 'edited', actor);
      audit(db, actor, 'content.update', id, { item: id });
      return toItem(db, getRowOrThrow(db, id));
    })
    .immediate();
}

const DELETABLE: readonly ContentStatus[] = ['drafting', 'needs_consent'];

/**
 * Delete works only in drafting or needs consent (409 bad_status otherwise), and never on an item that holds a
 * published or posting social post (409 posted): its row is how staff find the post to take down.
 */
export function deleteItem(db: Db, id: number, actor: Actor): void {
  db.transaction(() => {
    const cur = getRowOrThrow(db, id);
    if (!DELETABLE.includes(cur.status)) throw new ContentError('bad_status', 409);
    // A posting row may already be public: a call in flight, or a crash after the network took it.
    if (db.prepare("SELECT 1 FROM social_posts WHERE item_id = ? AND state IN ('published', 'posting') LIMIT 1").get(id)) throw new ContentError('posted', 409);
    if (db.prepare('DELETE FROM content_items WHERE id = ? AND status = ? AND version = ?').run(id, cur.status, cur.version).changes !== 1) throw new ContentError('stale', 409);
    audit(db, actor, 'content.delete', id, { item: id });
  }).immediate();
}

// ───────────── moves ─────────────

/**
 * The contract's move: one conditional UPDATE from one of `from` to `to`, raising `version`; ContentError stale when
 * the item moved since it was read, bad_status for a status not in `from` or a move the table does not have.
 */
export function transition(
  db: Db,
  id: number,
  from: readonly ContentStatus[],
  to: ContentStatus,
  patch: Partial<{ scheduled_for: IsoTime | null; published_at: IsoTime; review_note: string | null }>,
  actor: Actor,
): ContentItem {
  return toItem(db, moveAt(db, id, null, from, to, patch, actor));
}

/**
 * Moves the item into review and opens its Content approval item, in one transaction. The approval item's title is
 * fixed and its preview is the practice's own copy: no patient name reaches it (submit refuses a `patient_name` hit).
 * No Content approval workflow on this install: the item is in review all the same, approvable on Content.
 */
export function toReview(deps: Pick<AppDeps, 'db' | 'log'>, row: ContentRow, from: 'drafting' | 'needs_consent', patch: MovePatch, actor: Actor): ContentRow {
  const { db } = deps;
  return db
    .transaction(() => {
      const moved = moveAt(db, row.id, row.version, [from], 'in_review', { review_note: null, ...patch }, actor);
      try {
        requestApproval(
          db,
          'content',
          {
            ref: String(row.id),
            title: `${TYPE_LABELS[row.type]} to approve`,
            patient_id: null,
            preview: [
              { label: 'Title', value: moved.title },
              { label: 'Text', value: moved.body },
            ],
          },
          actor,
        );
      } catch (err) {
        if (!(err instanceof ApprovalError)) throw err;
        deps.log.warn({ item: row.id, err_class: err.name, code: err.code, check: APPROVAL_CHECK }, 'content approval not opened');
      }
      return moved;
    })
    .immediate();
}

/**
 * Send for approval: refused while the check has hits (400 content_unsafe, no override). No featured patient, or a
 * consent on file, goes to review with an approval item; otherwise the item waits in needs consent. The text checked is
 * the text moved: a version that changed during the consent read is 409 stale.
 */
export async function submitItem(deps: AppDeps, id: number, actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  const { db } = deps;
  const row = getRowOrThrow(db, id);
  if (row.status !== 'drafting') throw new ContentError('bad_status', 409);
  const hits = rowHits(db, row);
  if (hits.length > 0) throw new ContentError('content_unsafe', 400, hits);
  let moved: ContentRow;
  if (row.featured_patient_id === null) {
    moved = toReview(deps, row, 'drafting', {}, actor);
  } else {
    const consent = await consentOnFile(deps, row.featured_patient_id, signal);
    const checked = { consent_checked_at: nowIso() };
    moved =
      consent === 'on_file'
        ? toReview(deps, row, 'drafting', { ...checked, consent_state: 'on_file' }, actor)
        : moveAt(db, id, row.version, ['drafting'], 'needs_consent', { ...checked, consent_state: row.consent_state === 'requested' ? 'requested' : 'needed' }, actor);
    audit(db, actor, 'content.consent_check', id, { item: id, patient: row.featured_patient_id, result: consent });
  }
  audit(db, actor, 'content.submit', id, { item: id, status: moved.status });
  deps.log.info({ item: id, status: moved.status }, 'content submitted');
  return toItem(db, moved);
}

/**
 * A featured patient's consent, read again before the practice speaks (schedule, publish): on file goes on; gone sends
 * an approved or scheduled item back to needs consent; either way not on file is 409 consent_missing.
 */
async function requireConsent(deps: AppDeps, row: ContentRow, actor: Actor, signal: AbortSignal): Promise<void> {
  if (row.featured_patient_id === null) return;
  const consent = await consentOnFile(deps, row.featured_patient_id, signal);
  audit(deps.db, actor, 'content.consent_check', row.id, { item: row.id, patient: row.featured_patient_id, result: consent });
  if (consent === 'on_file') return;
  // Only a consent read as gone moves the item; a Dentrix that did not answer refuses without moving anything.
  if (consent === 'needed') consentGone(deps.db, row, actor);
  throw new ContentError('consent_missing', 409);
}

/** A consent that disappeared: an approved or scheduled item goes back to needs consent, unscheduled. */
export function consentGone(db: Db, row: ContentRow, actor: Actor): ContentRow {
  return moveAt(db, row.id, row.version, ['approved', 'scheduled'], 'needs_consent', { consent_state: 'needed', consent_checked_at: nowIso(), scheduled_for: null }, actor);
}

/** Schedule (approved → scheduled, a future time) or, with null, unschedule (scheduled → approved). */
export async function scheduleItem(deps: AppDeps, id: number, at: IsoTime | null, actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  const { db } = deps;
  const row = getRowOrThrow(db, id);
  if (at === null) {
    const moved = moveAt(db, id, row.version, ['scheduled'], 'approved', { scheduled_for: null }, actor);
    audit(db, actor, 'content.unschedule', id, { item: id });
    return toItem(db, moved);
  }
  if (Date.parse(at) <= clockNow().getTime()) throw new ContentError('invalid_request', 400, [], ['at']);
  if (row.status !== 'approved') throw new ContentError('bad_status', 409);
  await requireConsent(deps, row, actor, signal);
  const moved = moveAt(db, id, row.version, ['approved'], 'scheduled', { scheduled_for: new Date(at).toISOString() }, actor);
  audit(db, actor, 'content.schedule', id, { item: id });
  return toItem(db, moved);
}

/** Mark published: staff copied the approved text to where it belongs (FD-77's publishers do the networks). */
export async function markPublished(deps: AppDeps, id: number, actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  const { db } = deps;
  const row = getRowOrThrow(db, id);
  if (row.status !== 'approved' && row.status !== 'scheduled') throw new ContentError('bad_status', 409);
  await requireConsent(deps, row, actor, signal);
  const moved = moveAt(db, id, row.version, ['approved', 'scheduled'], 'published', { published_at: nowIso() }, actor);
  audit(db, actor, 'content.mark_published', id, { item: id });
  return toItem(db, moved);
}

// ───────────── lists ─────────────

const tagFilter = (tags: readonly SeoTag[]): { sql: string; args: string[] } => ({
  sql: `EXISTS (SELECT 1 FROM json_each(content_items.tags) WHERE value IN (${tags.map(() => '?').join(', ')}))`,
  args: [...tags],
});

/** Items by status, tag and scheduled time (FD-76's calendar reads it): oldest scheduled first, then by id. */
export function listItems(db: Db, q: { status?: ContentStatus[]; tags?: SeoTag[]; from?: IsoTime; to?: IsoTime }): ContentItem[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (q.status && q.status.length > 0) {
    where.push(`status IN (${q.status.map(() => '?').join(', ')})`);
    args.push(...q.status);
  }
  if (q.tags && q.tags.length > 0) {
    const t = tagFilter(q.tags);
    where.push(t.sql);
    args.push(...t.args);
  }
  if (q.from !== undefined) {
    where.push('scheduled_for >= ?');
    args.push(q.from);
  }
  if (q.to !== undefined) {
    where.push('scheduled_for < ?');
    args.push(q.to);
  }
  const rows = db
    .prepare(`SELECT * FROM content_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY scheduled_for IS NULL, scheduled_for, id`)
    .all(...args) as ContentRow[];
  return rows.map((r) => toItem(db, r));
}

export interface PageQuery {
  type: ContentType | null;
  status: ContentStatus[];
  tag: SeoTag | null;
  after: { updated_at: string; id: number } | null;
  limit: number;
}

/** The library's page, newest edit first, and the counts per status under the same type and tag. */
export function pageItems(db: Db, q: PageQuery): { items: ContentItem[]; next: { updated_at: string; id: number } | null; counts: Record<ContentStatus, number> } {
  const base: string[] = [];
  const baseArgs: (string | number)[] = [];
  if (q.type !== null) {
    base.push('type = ?');
    baseArgs.push(q.type);
  }
  if (q.tag !== null) {
    const t = tagFilter([q.tag]);
    base.push(t.sql);
    baseArgs.push(...t.args);
  }
  const where = [...base];
  const args = [...baseArgs];
  if (q.status.length > 0) {
    where.push(`status IN (${q.status.map(() => '?').join(', ')})`);
    args.push(...q.status);
  }
  if (q.after !== null) {
    where.push('(updated_at < ? OR (updated_at = ? AND id < ?))');
    args.push(q.after.updated_at, q.after.updated_at, q.after.id);
  }
  const rows = db
    .prepare(`SELECT * FROM content_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id DESC LIMIT ?`)
    .all(...args, q.limit + 1) as ContentRow[];
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  const counts = Object.fromEntries(CONTENT_STATUSES.map((s) => [s, 0])) as Record<ContentStatus, number>;
  const grouped = db
    .prepare(`SELECT status, COUNT(*) AS n FROM content_items ${base.length ? `WHERE ${base.join(' AND ')}` : ''} GROUP BY status`)
    .all(...baseArgs) as { status: ContentStatus; n: number }[];
  for (const g of grouped) counts[g.status] = g.n;
  return { items: page.map((r) => toItem(db, r)), next: rows.length > q.limit && last ? { updated_at: last.updated_at, id: last.id } : null, counts };
}

