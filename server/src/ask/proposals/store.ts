// The assistant's proposals (plan FD-60), as stored: one row a proposal, from `pending` to one end. Every proposal and
// every decision writes exactly one audit row, in the same write, with ids, kinds and codes only. Expiry is real time
// (`expires_ms`); the rest of the row's times are the practice clock's, as the pattern-3 counts read them.
//
// Kept to the database, the audit log, the contracts and lib: `check.ts`, which the exception engine's check list
// imports, reads this file, and anything that led back to that list would be a load-order cycle (FD-51's F1).

import { recordAudit, type AuditInput } from '../../audit/index.js';
import { PROPOSAL_TTL_MS, PROPOSALS_PAGE, PROPOSALS_PENDING_MAX, type ProposalKind, type ProposalPreview, type ProposalState, type ProposalView, type SessionUser } from '../../contracts.js';
import { parseJson, type Db } from '../../db/core.js';
import { now as clockNow, realNowMs } from '../../lib/clock.js';
import { argsHash, canonicalArgs } from './token.js';

export interface ProposalRow {
  id: number;
  user_key: string;
  kind: ProposalKind;
  /** canonical JSON */
  args: string;
  args_hash: string;
  /** JSON */
  preview: string;
  state: ProposalState;
  outcome: string | null;
  error: string | null;
  /** real ms */
  expires_ms: number;
  created_at: string;
  decided_at: string | null;
}

/** The person a proposal belongs to: `staff:<id>`, or `owner`. */
export const userKeyOf = (user: SessionUser): string => (user.kind === 'staff' ? `staff:${user.staff_id}` : 'owner');

const actorOf = (user: SessionUser): AuditInput['actor'] => (user.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass', id: null });
const SYSTEM: AuditInput['actor'] = { kind: 'system', id: null };

function decided(db: Db, row: Pick<ProposalRow, 'id' | 'kind'>, actor: AuditInput['actor'], decision: 'approve' | 'decline' | 'expire', outcome: string): void {
  recordAudit(db, { actor, action: 'assistant.decide', target: { kind: 'proposal', id: row.id }, detail: { kind: row.kind, proposal: row.id, decision, outcome } });
}

export function getProposal(db: Db, id: number): ProposalRow | null {
  return (db.prepare('SELECT * FROM assistant_proposals WHERE id = ?').get(id) as ProposalRow | undefined) ?? null;
}

/** pending → expired, once, audited as the system's `expire`; false when the row was not pending. Joins the caller's write. */
export function expireRow(db: Db, row: Pick<ProposalRow, 'id' | 'kind'>): boolean {
  return db.transaction((): boolean => {
    const changed = db.prepare("UPDATE assistant_proposals SET state = 'expired', decided_at = ? WHERE id = ? AND state = 'pending'").run(clockNow().toISOString(), row.id).changes;
    if (changed === 1) decided(db, row, SYSTEM, 'expire', 'expired');
    return changed === 1;
  })();
}

/**
 * A pending proposal and its `assistant.propose` row, in one write. It runs only within 10 minutes of real time. A person
 * keeps at most 20 pending: the oldest beyond that are expired, each audited.
 */
export function insertProposal(db: Db, user: SessionUser, kind: ProposalKind, args: unknown, preview: ProposalPreview): ProposalRow {
  const userKey = userKeyOf(user);
  return db
    .transaction((): ProposalRow => {
      const info = db
        .prepare(
          `INSERT INTO assistant_proposals (user_key, kind, args, args_hash, preview, state, expires_ms, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(userKey, kind, canonicalArgs(args), argsHash(args), JSON.stringify(preview), realNowMs() + PROPOSAL_TTL_MS, clockNow().toISOString());
      const id = Number(info.lastInsertRowid);
      recordAudit(db, { actor: actorOf(user), action: 'assistant.propose', target: { kind: 'proposal', id }, detail: { kind, proposal: id } });
      const over = db
        .prepare("SELECT id, kind FROM assistant_proposals WHERE user_key = ? AND state = 'pending' ORDER BY id DESC LIMIT -1 OFFSET ?")
        .all(userKey, PROPOSALS_PENDING_MAX) as Pick<ProposalRow, 'id' | 'kind'>[];
      for (const old of over.reverse()) expireRow(db, old);
      return getProposal(db, id) as ProposalRow;
    })
    .immediate();
}

/** The one step that lets a proposal run: pending → running, for one caller only. A crashed `running` row stays so. */
export function claimProposal(db: Db, id: number): boolean {
  return db.prepare("UPDATE assistant_proposals SET state = 'running' WHERE id = ? AND state = 'pending'").run(id).changes === 1;
}

/** running → done or failed, with the approver's `decide` row, in one write. */
export function settleProposal(db: Db, row: ProposalRow, user: SessionUser, result: { ok: true; outcome: string } | { ok: false; code: string }): ProposalRow {
  return db
    .transaction((): ProposalRow => {
      const at = clockNow().toISOString();
      if (result.ok) db.prepare("UPDATE assistant_proposals SET state = 'done', outcome = ?, decided_at = ? WHERE id = ? AND state = 'running'").run(result.outcome, at, row.id);
      else db.prepare("UPDATE assistant_proposals SET state = 'failed', error = ?, decided_at = ? WHERE id = ? AND state = 'running'").run(result.code, at, row.id);
      decided(db, row, actorOf(user), 'approve', result.ok ? 'done' : result.code);
      return getProposal(db, row.id) as ProposalRow;
    })
    .immediate();
}

/** pending → declined, with the decliner's `decide` row; false when it was not pending. */
export function declineRow(db: Db, row: ProposalRow, user: SessionUser): boolean {
  return db
    .transaction((): boolean => {
      const changed = db.prepare("UPDATE assistant_proposals SET state = 'declined', decided_at = ? WHERE id = ? AND state = 'pending'").run(clockNow().toISOString(), row.id).changes;
      if (changed === 1) decided(db, row, actorOf(user), 'decline', 'declined');
      return changed === 1;
    })
    .immediate();
}

/** Every pending proposal whose real-time expiry has come, expired and audited one by one. The count expired. */
export function expireProposals(db: Db, realMs: number): number {
  return db
    .transaction((): number => {
      const due = db.prepare("SELECT id, kind FROM assistant_proposals WHERE state = 'pending' AND expires_ms <= ? ORDER BY id").all(realMs) as Pick<ProposalRow, 'id' | 'kind'>[];
      return due.filter((row) => expireRow(db, row)).length;
    })
    .immediate();
}

function makerName(db: Db, userKey: string): string | null {
  if (userKey === 'owner') return 'Owner';
  const id = /^staff:(\d+)$/.exec(userKey)?.[1];
  const a = id ? (db.prepare('SELECT first_name, last_name FROM agents WHERE id = ?').get(Number(id)) as { first_name: string; last_name: string } | undefined) : undefined;
  return a ? `${a.first_name} ${a.last_name}`.trim() : null;
}

const EMPTY: ProposalPreview = { eyebrow: '', title: '', rows: [], message: null, confirm_label: '', recipients: 0 };

/** The proposal as the card and the list read it. `token` is handed only to its maker, in the ask's answer. */
export function proposalView(db: Db, row: ProposalRow, token: string | null): ProposalView {
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    preview: parseJson<ProposalPreview>(row.preview, EMPTY),
    token: row.state === 'pending' ? token : null,
    expires_at: new Date(row.expires_ms).toISOString(),
    outcome: row.outcome,
    error: row.error,
    created_at: row.created_at,
    by: makerName(db, row.user_key),
  };
}

/** Newest first, 50 a page older than `before`: everyone's for an admin, else the asker's own. Never a token. */
export function listProposals(db: Db, user: SessionUser, all: boolean, before: number | null): { proposals: ProposalView[]; next: string | null } {
  const rows = db
    .prepare(
      `SELECT * FROM assistant_proposals WHERE (@all = 1 OR user_key = @me) AND (@before IS NULL OR id < @before) ORDER BY id DESC LIMIT @limit`,
    )
    .all({ all: all ? 1 : 0, me: userKeyOf(user), before, limit: PROPOSALS_PAGE + 1 }) as ProposalRow[];
  const page = rows.slice(0, PROPOSALS_PAGE);
  return { proposals: page.map((r) => proposalView(db, r, null)), next: rows.length > PROPOSALS_PAGE ? String(page[page.length - 1]?.id) : null };
}
