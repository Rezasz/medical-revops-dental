// The content library's core (FD-75): the row, its view, the one conditional move between statuses, and whether a
// featured patient's photo consent is on file. `store.ts` and `consent.ts` re-export what the contract names there.
//
// Why a module of its own: FD-57's `exceptions/approvals.ts` imports the approval kind (`approval.ts`), and the store
// and the consent check open approval items through `approvals.ts`. The kind needs the move and the consent read, so
// they live here, in a module that never reaches `approvals.ts`, and no import cycle forms.

import { recordAudit, type AuditInput } from '../audit/index.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { foldText } from '../assistant/guardrails/fold.js';
import { getConversation } from '../conversations/core.js';
import { PRACTICE_TIME_ZONE, type ContentErrorCode, type ContentHitView, type ContentItem, type ContentSource, type ContentStatus, type SocialPostView } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { clearException, getCheck } from '../exceptions/store.js';
import type { Actor } from '../exceptions/types.js';
import { REVIEW_PLATFORM_NAMES, type ReviewPlatform } from '../integrations/contracts/reviews.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { contentHits } from './check.js';

export type ContentFailure = ContentErrorCode | 'not_found' | 'invalid_request' | 'forbidden';

/** A refusal the routes answer as `{ error: code }` (with `hits`, or the invalid `fields`). Its message is the code. */
export class ContentError extends Error {
  override name = 'ContentError';
  constructor(
    readonly code: ContentFailure,
    readonly status: number,
    readonly hits: ContentHitView[] = [],
    readonly fields: string[] = [],
    /** a fixed sentence the error body carries; never a name or the text */
    sentence?: string,
  ) {
    super(sentence ?? code);
  }
}

export interface ContentRow {
  id: number;
  type: ContentItem['type'];
  title: string;
  body: string;
  visual: string | null;
  channels: string;
  tags: string;
  status: ContentStatus;
  source: ContentSource;
  source_ref: string | null;
  ai: number;
  featured_patient_id: string | null;
  consent_state: 'on_file' | 'needed' | 'requested' | null;
  consent_requested_at: string | null;
  consent_checked_at: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  review_note: string | null;
  version: number;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

export function getRow(db: Db, id: number): ContentRow | null {
  return (db.prepare('SELECT * FROM content_items WHERE id = ?').get(id) as ContentRow | undefined) ?? null;
}

export function getRowOrThrow(db: Db, id: number): ContentRow {
  const row = getRow(db, id);
  if (!row) throw new ContentError('not_found', 404);
  return row;
}

// ───────────── the moves ─────────────

/**
 * Every move between statuses (spec §6.9 Content, the contract's table). An edit sends `in_review`, `approved` and
 * `scheduled` back to `drafting` by its own write (store.ts `updateItem`), not through here.
 */
const MOVES: Readonly<Record<ContentStatus, readonly ContentStatus[]>> = {
  drafting: ['in_review', 'needs_consent'],
  needs_consent: ['in_review'],
  in_review: ['approved', 'drafting'],
  // drafting: a hit found at publish time (FD-77, PM decision 4)
  approved: ['scheduled', 'published', 'needs_consent', 'drafting'],
  scheduled: ['approved', 'published', 'needs_consent', 'drafting'],
  published: [],
};
export const canMove = (from: ContentStatus, to: ContentStatus): boolean => MOVES[from].includes(to);

/** The columns a move may also write; the names come from this list, never from a caller's string. */
const PATCH_COLUMNS = ['scheduled_for', 'published_at', 'review_note', 'consent_state', 'consent_requested_at', 'consent_checked_at'] as const;
export type MovePatch = Partial<Record<(typeof PATCH_COLUMNS)[number], string | null>>;

export const staffIdOf = (actor: Actor): number | null => (actor.kind === 'staff' ? actor.id : null);

/**
 * One conditional UPDATE from one of `from` to `to`, raising `version`. `version` is the one the caller checked (null:
 * whatever is there now). Throws ContentError not_found, stale (the row moved since it was read, or since the caller's
 * version) or bad_status (a status not in `from`, or a move the table does not have).
 */
export function moveAt(db: Db, id: number, version: number | null, from: readonly ContentStatus[], to: ContentStatus, patch: MovePatch, actor: Actor): ContentRow {
  const cur = getRowOrThrow(db, id);
  if (version !== null && cur.version !== version) throw new ContentError('stale', 409);
  if (!from.includes(cur.status) || !canMove(cur.status, to)) throw new ContentError('bad_status', 409);
  const columns = PATCH_COLUMNS.filter((c) => patch[c] !== undefined);
  const set = columns.map((c) => `, ${c} = ?`).join('');
  const changed = db
    .prepare(`UPDATE content_items SET status = ?, version = version + 1, updated_at = ?, updated_by = ?${set} WHERE id = ? AND status = ? AND version = ?`)
    .run(to, nowIso(), staffIdOf(actor), ...columns.map((c) => patch[c] ?? null), id, cur.status, cur.version).changes;
  if (changed !== 1) throw new ContentError('stale', 409);
  return getRowOrThrow(db, id);
}

// ───────────── the approval item ─────────────

export const APPROVAL_CHECK = 'content_approval';
export const approvalRef = (id: number): string => `content:${id}`;

/** The open Content approval item of an item, as its conversation id. */
export function openApprovalId(db: Db, id: number): number | null {
  const row = getCheck(db, APPROVAL_CHECK, approvalRef(id));
  const item = row?.conversation_id == null ? null : getConversation(db, row.conversation_id);
  return item && item.status !== 'resolved' ? item.id : null;
}

/** Closes the item's open approval item with an outcome (approved, declined, edited); nothing when none is open. */
export function closeApproval(db: Db, id: number, outcome: string, actor: Actor): void {
  const row = getCheck(db, APPROVAL_CHECK, approvalRef(id));
  if (row && openApprovalId(db, id) !== null) clearException(db, row, outcome, actor);
}

// ───────────── the view ─────────────

const SOURCE_LABELS: Readonly<Record<ContentSource, string>> = {
  manual: 'Written by the team',
  generated: 'Generated',
  review: 'From a 5★ review',
  blog: 'From the blog',
  tip: 'Weekly tip',
  closure: 'Closure notice',
  consent_reel: 'Consent reel',
  top_ad: 'From a top ad',
};

function sourceLabel(db: Db, row: ContentRow): string {
  if (row.source === 'review' && row.source_ref !== null) {
    const platform = db.prepare('SELECT platform FROM reviews WHERE id = ?').pluck().get(Number(row.source_ref)) as ReviewPlatform | undefined;
    const name = platform === undefined ? undefined : REVIEW_PLATFORM_NAMES[platform];
    if (name) return `From a 5★ ${name} review`;
  }
  return SOURCE_LABELS[row.source] ?? 'Written by the team';
}

/** The featured patient's first and last name from FD-18's mirror; empty when the patient is not in it. */
export function patientNames(db: Db, patientId: string | null): string[] {
  if (patientId === null) return [];
  const p = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined;
  return p ? [p.first_name, p.last_name] : [];
}

/** The text the check reads: the title, the body and the picture's description. */
export const checkedText = (r: { title: string; body: string; visual: string | null }): string => [r.title, r.body, r.visual ?? ''].join('\n');

/** The content check over a text, with the assistant's name and the featured patient's names read now. */
export function hitsFor(db: Db, text: string, featuredPatientId: string | null): ContentHitView[] {
  return contentHits(text, { humanName: humanFirstName(getAssistantSettings(db)), patientNames: patientNames(db, featuredPatientId) });
}

export const rowHits = (db: Db, row: ContentRow): ContentHitView[] => hitsFor(db, checkedText(row), row.featured_patient_id);

/** What FD-77 published to the social accounts, by SQL over its tables: this module imports nothing from social/. */
function postsOf(db: Db, id: number): SocialPostView[] {
  return db
    .prepare(
      `SELECT p.account_id, a.network, p.state, p.url, p.error_code FROM social_posts p JOIN social_accounts a ON a.id = p.account_id
       WHERE p.item_id = ? ORDER BY a.network, p.account_id`,
    )
    .all(id) as SocialPostView[];
}

export function toItem(db: Db, row: ContentRow): ContentItem {
  const names = patientNames(db, row.featured_patient_id);
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    visual: row.visual,
    channels: parseJson(row.channels, []),
    tags: parseJson(row.tags, []),
    status: row.status,
    source: row.source,
    source_ref: row.source_ref,
    source_label: sourceLabel(db, row),
    ai: row.ai === 1,
    featured:
      row.featured_patient_id === null
        ? null
        : {
            patient_id: row.featured_patient_id,
            name: names.join(' '),
            consent: row.consent_state ?? 'needed',
            requested_at: row.consent_requested_at,
            checked_at: row.consent_checked_at,
          },
    scheduled_for: row.scheduled_for,
    published_at: row.published_at,
    review_note: row.review_note,
    hits: rowHits(db, row),
    version: row.version,
    updated_at: row.updated_at,
    approval_id: openApprovalId(db, row.id),
    posts: postsOf(db, row.id),
  };
}

export function getItem(db: Db, id: number): ContentItem | null {
  const row = getRow(db, id);
  return row ? toItem(db, row) : null;
}

// ───────────── consent ─────────────

export const CONSENT_TITLE_SETTING = 'content.consent_title';
const DEFAULT_CONSENT_TITLE = 'Photo and marketing consent';

function consentTitle(db: Db): string {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CONSENT_TITLE_SETTING) as string | undefined;
  const value = parseJson<unknown>(raw, null);
  return typeof value === 'string' && value.trim() !== '' ? value : DEFAULT_CONSENT_TITLE;
}

/** The practice day 24 months before today: a consent dated on or after it is current. */
function consentSince(): string {
  const today = localParts(clockNow(), PRACTICE_TIME_ZONE).date;
  return `${String(Number(today.slice(0, 4)) - 2).padStart(4, '0')}${today.slice(4)}`;
}

/**
 * Whether the patient has a signed photo consent in Dentrix: a `consent` document from FD-9's `list_documents` whose
 * folded title is the folded `content.consent_title` setting and whose `created_on` is within the last 24 months of
 * practice time. No `pms` connector, or one that does not answer, is `unknown`, which every caller treats as not on file.
 */
export async function consentOnFile(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, patientId: string, signal: AbortSignal): Promise<'on_file' | 'needed' | 'unknown'> {
  const client = deps.connectors.forRole('pms');
  if (!client) return 'unknown';
  let documents;
  try {
    const res = await client.call('list_documents', { patient_id: patientId }, signal);
    if (!res.ok) {
      deps.log.warn({ code: res.code }, 'content consent read failed');
      return 'unknown';
    }
    documents = res.value.documents;
  } catch (err) {
    deps.log.warn({ err_class: err instanceof Error ? err.name : 'unknown' }, 'content consent read threw');
    return 'unknown';
  }
  const wanted = foldText(consentTitle(deps.db));
  const since = consentSince();
  return documents.some((d) => d.kind === 'consent' && foldText(d.title) === wanted && d.created_on >= since) ? 'on_file' : 'needed';
}

// ───────────── audit ─────────────

export const auditActor = (a: Actor): AuditInput['actor'] =>
  a.kind === 'staff' ? { kind: 'staff', id: a.id } : a.kind === 'break_glass' ? { kind: 'break_glass', id: null } : { kind: 'system', id: null };

export function audit(db: Db, actor: Actor, action: AuditInput['action'], id: number, detail: Record<string, string | number>): void {
  recordAudit(db, { actor: auditActor(actor), action, target: { kind: 'content', id }, detail });
}

/** Active staff members' first and last names, and each word of a provider's name: the names the quote may not hold. */
const NOT_NAMES = new Set(['dr', 'dds', 'dmd', 'rdh', 'md', 'rda', 'pa', 'np', 'phd', 'ms', 'mr', 'mrs', 'jr', 'sr']);
export function staffNamesOf(db: Db): string[] {
  const people = db.prepare('SELECT first_name, last_name FROM agents WHERE active = 1').all() as { first_name: string; last_name: string }[];
  const providers = db.prepare('SELECT name FROM crm_providers').pluck().all() as string[];
  const words = providers.flatMap((n) => n.split(/[\s,.]+/)).filter((w) => w !== '' && !NOT_NAMES.has(w.toLowerCase()));
  return [...people.flatMap((p) => [p.first_name, p.last_name]), ...words];
}
