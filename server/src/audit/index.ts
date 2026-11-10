// The audit log (spec §6.4, §6.12): who did what to which record, written by the server when it happens.
// A security record, so it holds ids, keys and codes only, and is stamped with real time, never demo time.

import {
  AUDIT_ACTIONS,
  type AuditAction,
  type AuditActorKind,
  type AuditDetail,
  type AuditEntryView,
  type AuditPage,
  type SessionUser,
} from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { realNowMs } from '../lib/clock.js';

/** What a detail string, a target kind and a target id may look like: an id, key or code, never free text. */
export const AUDIT_ID_PATTERN = /^[A-Za-z0-9_.:,-]{1,64}$/;

export interface AuditInput {
  actor: { kind: AuditActorKind; id?: number | null };
  action: AuditAction;
  target?: { kind: string; id: string | number } | null;
  detail?: AuditDetail;
}

/** A detail, target or action the audit log refuses. The message names the key, never the value. */
export class AuditDetailError extends Error {
  override name = 'AuditDetailError';
}

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && Object.hasOwn(AUDIT_ACTIONS, value);
}

/** Seven or more digits in a row read as a phone number, never an id or key (`pat_00042`, `staff:12` pass). */
const DIGIT_RUN = /\d{7,}/;

// Strings only: numbers are row ids from the database, and a size rule would one day refuse real ones.
function idString(value: string): boolean {
  return AUDIT_ID_PATTERN.test(value) && !DIGIT_RUN.test(value);
}

function idLike(value: string | number): boolean {
  return typeof value === 'number' ? Number.isSafeInteger(value) : typeof value === 'string' && idString(value);
}

function checkValue(value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && idString(value);
}

/** Writes one entry. Throws AuditDetailError and writes nothing when the entry carries anything but ids and keys. */
export function recordAudit(db: Db, entry: AuditInput): void {
  if (!isAuditAction(entry.action)) throw new AuditDetailError('unknown audit action');
  const allowed: readonly string[] = AUDIT_ACTIONS[entry.action];
  const detail = entry.detail ?? {};
  for (const [key, value] of Object.entries(detail)) {
    if (!allowed.includes(key)) throw new AuditDetailError(`audit detail key not allowed for ${entry.action}: ${key}`);
    if (!checkValue(value)) throw new AuditDetailError(`audit detail value is not id-like: ${key}`);
  }
  const target = entry.target ?? null;
  if (target && (!idLike(target.kind) || !idLike(target.id))) throw new AuditDetailError('audit target is not id-like');
  const actorId = entry.actor.id ?? null;
  if (actorId !== null && !Number.isSafeInteger(actorId)) throw new AuditDetailError('audit actor id is not an integer');

  db.prepare(
    `INSERT INTO audit_log (at, actor_kind, actor_id, action, target_kind, target_id, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    // Real time: a demo-time jump must never move when something happened.
    new Date(realNowMs()).toISOString(),
    entry.actor.kind,
    actorId,
    entry.action,
    target ? target.kind : null,
    target ? String(target.id) : null,
    JSON.stringify(detail),
  );
}

/** The admin is break-glass until FD-6 gives staff their own admin sign-in; an agent is staff; nobody is anonymous. */
export function auditActorOf(user: SessionUser | null): AuditInput['actor'] {
  if (!user) return { kind: 'anonymous', id: null };
  if (user.role === 'admin') return { kind: 'break_glass', id: null };
  return { kind: 'staff', id: user.agent_id };
}

const ACTOR_NAMES: Partial<Record<AuditActorKind, string>> = {
  break_glass: 'Owner (break-glass)',
  system: 'System',
  assistant: 'Assistant',
};

interface AuditRow {
  id: number;
  at: string;
  actor_kind: AuditActorKind;
  actor_id: number | null;
  action: AuditAction;
  target_kind: string | null;
  target_id: string | null;
  detail: string;
  staff_name: string | null;
}

/** Newest first, `limit` entries older than the `before` id; next_before is set when there are more. */
export function listAudit(
  db: Db,
  q: { action?: AuditAction; actorId?: number; targetKind?: string; targetId?: string; before?: number; limit: number },
): AuditPage {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.action !== undefined) {
    where.push('l.action = ?');
    params.push(q.action);
  }
  if (q.actorId !== undefined) {
    where.push('l.actor_id = ?');
    params.push(q.actorId);
  }
  if (q.targetKind !== undefined) {
    where.push('l.target_kind = ?');
    params.push(q.targetKind);
  }
  if (q.targetId !== undefined) {
    where.push('l.target_id = ?');
    params.push(q.targetId);
  }
  if (q.before !== undefined) {
    where.push('l.id < ?');
    params.push(q.before);
  }
  // One extra row tells whether an older page exists.
  const rows = db
    .prepare(
      `SELECT l.id, l.at, l.actor_kind, l.actor_id, l.action, l.target_kind, l.target_id, l.detail,
              a.first_name || ' ' || a.last_name AS staff_name
       FROM audit_log l LEFT JOIN agents a ON l.actor_kind = 'staff' AND a.id = l.actor_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY l.id DESC LIMIT ?`,
    )
    .all(...params, q.limit + 1) as AuditRow[];
  const more = rows.length > q.limit;
  const page = more ? rows.slice(0, q.limit) : rows;
  const entries: AuditEntryView[] = page.map((r) => ({
    id: r.id,
    at: r.at,
    actor_kind: r.actor_kind,
    actor_id: r.actor_id,
    // Staff names may be shown to admins; the log itself stores only the id.
    actor_name: r.actor_kind === 'staff' ? r.staff_name : (ACTOR_NAMES[r.actor_kind] ?? null),
    action: r.action,
    target_kind: r.target_kind,
    target_id: r.target_id,
    detail: parseJson<AuditDetail>(r.detail, {}),
  }));
  return { entries, next_before: more ? (page.at(-1)?.id ?? null) : null };
}
