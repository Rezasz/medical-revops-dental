// The Content approval queue's kind (FD-75 on FD-57, spec §7 pattern 3, §6.12): Approve moves an item in review to
// approved, as the person who clicked. FD-57's approve route is open to any signed-in user, so the kind itself refuses
// anyone who is not a named staff member, and re-checks the content and the featured patient's consent before the move.
// Imports never reach `exceptions/approvals.ts` (it imports this file): core.ts holds what the kind needs.

import type { ApprovalKind } from '../exceptions/approvals.js';
import type { Actor } from '../exceptions/types.js';
import type { AppDeps } from '../deps.js';
import type { ContentItem } from '../contracts.js';
import type { Db } from '../db/core.js';
import { audit, closeApproval, consentOnFile, ContentError, getRow, getRowOrThrow, moveAt, rowHits, toItem } from './core.js';

export const SIGN_IN_TO_APPROVE = 'Sign in as yourself to approve content.';
const MAX_NOTE = 200;

/**
 * Approve: a named staff member only (403 forbidden), an item in review (409 bad_status), the version the approver saw
 * (409 stale; null from the queue, whose item shows the text it opened with), no hits (400 content_unsafe), and a
 * featured patient's consent on file (409 consent_missing). One conditional UPDATE moves it. From Content the approval
 * item is closed here; from the queue FD-57's runner closes it.
 */
export async function approveContent(
  deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>,
  id: number,
  version: number | null,
  actor: Actor,
  signal: AbortSignal,
  opts: { closeItem: boolean },
): Promise<ContentItem> {
  if (actor.kind !== 'staff') throw new ContentError('forbidden', 403);
  const { db } = deps;
  const row = getRowOrThrow(db, id);
  // The version the approver saw, checked before the status: approving text they never saw is stale, whatever moved.
  if (version !== null && row.version !== version) throw new ContentError('stale', 409);
  if (row.status !== 'in_review') throw new ContentError('bad_status', 409);
  const hits = rowHits(db, row);
  if (hits.length > 0) throw new ContentError('content_unsafe', 400, hits);
  if (row.featured_patient_id !== null) {
    const consent = await consentOnFile(deps, row.featured_patient_id, signal);
    audit(db, actor, 'content.consent_check', id, { item: id, patient: row.featured_patient_id, result: consent });
    if (consent !== 'on_file') throw new ContentError('consent_missing', 409);
  }
  const moved = db
    .transaction(() => {
      const m = moveAt(db, id, row.version, ['in_review'], 'approved', { review_note: null }, actor);
      if (opts.closeItem) closeApproval(db, id, 'approved', actor);
      audit(db, actor, 'content.approve', id, { item: id });
      return m;
    })
    .immediate();
  deps.log.info({ item: id }, 'content approved');
  return toItem(db, moved);
}

/** Decline: back to drafting with an optional note of up to 200 characters. Never audited with the note. */
export function declineContent(db: Db, id: number, note: string | null, actor: Actor, opts: { closeItem: boolean }): ContentItem {
  const trimmed = note === null ? null : note.trim().slice(0, MAX_NOTE) || null;
  return db
    .transaction(() => {
      const moved = moveAt(db, id, null, ['in_review'], 'drafting', { review_note: trimmed }, actor);
      if (opts.closeItem) closeApproval(db, id, 'declined', actor);
      audit(db, actor, 'content.decline', id, { item: id });
      return toItem(db, moved);
    })
    .immediate();
}

// Fixed sentences: the card shows them and the row keeps them, so none carries a name or the text.
const MESSAGES: Partial<Record<ContentError['code'], string>> = {
  forbidden: SIGN_IN_TO_APPROVE,
  not_found: 'This content is no longer here.',
  bad_status: 'This content is no longer waiting for approval.',
  stale: 'This content changed while it was being approved. Open it again.',
  content_unsafe: 'The content breaks a content rule. Edit it on Content before approving.',
  consent_missing: "The featured patient's photo consent is not on file. Check consent on Content.",
};

export const contentApproval: ApprovalKind = {
  kind: 'content',
  workflow_key: 'content_approval',
  label: 'Content',
  approve_label: 'Approve',
  due: { business_days: 1 },
  async approve(deps, ref, actor, signal) {
    // approveContent refuses anyone but a named staff member (forbidden), mapped to SIGN_IN_TO_APPROVE below.
    try {
      await approveContent(deps, Number(ref), null, actor, signal, { closeItem: false });
      return { ok: true, outcome: 'approved' };
    } catch (err) {
      if (err instanceof ContentError) return { ok: false, message: MESSAGES[err.code] ?? "The content wasn't approved." };
      throw err;
    }
  },
  async decline(deps, ref, why, actor) {
    const row = getRow(deps.db, Number(ref));
    if (row && row.status === 'in_review') declineContent(deps.db, row.id, why, actor, { closeItem: false });
  },
};
