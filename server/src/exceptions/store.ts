// The exception store (FD-54): `exception_checks` rows and the operations items a failure raises. An item is raised
// once per open failure (FD-14 dedupes by ops_ref) and never again while it is open; after it is resolved the same
// failure raises a new one. Every write here joins the caller's transaction.

import type { ConversationRow, IsoTime } from '../contracts.js';
import { addEvent, getConversation, openOperationsItem, updateConversation } from '../conversations/core.js';
import { setExplicitPromise } from '../conversations/promises.js';
import { parseJson, type Db } from '../db/core.js';
import { nowIso, realNowMs } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { exceptionDue } from './due.js';
import type { Actor, CheckRow, ExceptionCheck, ItemSpec } from './types.js';

interface CheckRaw extends Omit<CheckRow, 'data'> {
  data: string;
}

const rowOf = (r: CheckRaw): CheckRow => ({ ...r, data: parseJson<Record<string, unknown>>(r.data, {}) });

/** IMMEDIATE takes the write lock before the first read, so a read-modify-write cannot interleave with another connection. */
const write = <T>(db: Db, fn: () => T): T => db.transaction(fn).immediate();

export const opsRef = (checkKey: string, ref: string): string => `exc:${checkKey}:${ref}`;

export function getCheck(db: Db, checkKey: string, ref: string): CheckRow | null {
  const r = db.prepare('SELECT * FROM exception_checks WHERE check_key = ? AND ref = ?').get(checkKey, ref) as CheckRaw | undefined;
  return r ? rowOf(r) : null;
}

export function getCheckById(db: Db, id: number): CheckRow | null {
  const r = db.prepare('SELECT * FROM exception_checks WHERE id = ?').get(id) as CheckRaw | undefined;
  return r ? rowOf(r) : null;
}

/**
 * The row an item belongs to: the row whose open or last item it is, else (an older, resolved item of the same failure)
 * the row its `ops_ref` names.
 */
export function checkForItem(db: Db, conversationId: number): CheckRow | null {
  const r = db.prepare('SELECT * FROM exception_checks WHERE conversation_id = ?').get(conversationId) as CheckRaw | undefined;
  if (r) return rowOf(r);
  const ref = db.prepare('SELECT ops_ref FROM conversations WHERE id = ?').pluck().get(conversationId) as string | null | undefined;
  const m = typeof ref === 'string' ? /^exc:([a-z0-9_]+):(.+)$/.exec(ref) : null;
  return m ? getCheck(db, m[1] as string, m[2] as string) : null;
}

export interface CheckWrite {
  check_key: string;
  ref: string;
  patient_id: string | null;
  appointment_id?: string | null;
  state: string;
  reason?: string | null;
  due_at?: IsoTime | null;
  checked_at?: IsoTime | null;
  next_check_at?: IsoTime | null;
  attempts?: number;
  data?: object;
}

/** Creates the row or updates it: a field left out keeps its value, null clears it. The lease is never touched. */
export function upsertCheck(db: Db, r: CheckWrite): CheckRow {
  return write(db, () => {
    const at = nowIso();
    const cur = getCheck(db, r.check_key, r.ref);
    const pick = <T>(given: T | undefined, kept: T | undefined, fallback: T): T => (given !== undefined ? given : (kept ?? fallback));
    if (!cur) {
      db.prepare(
        `INSERT INTO exception_checks (check_key, ref, patient_id, appointment_id, state, reason, due_at, checked_at, next_check_at, attempts, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(r.check_key, r.ref, r.patient_id, r.appointment_id ?? null, r.state, r.reason ?? null, r.due_at ?? null, r.checked_at ?? null, r.next_check_at ?? null, r.attempts ?? 0, JSON.stringify(r.data ?? {}), at, at);
    } else {
      db.prepare(
        `UPDATE exception_checks SET patient_id = ?, appointment_id = ?, state = ?, reason = ?, due_at = ?, checked_at = ?, next_check_at = ?, attempts = ?, data = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        r.patient_id,
        pick(r.appointment_id, cur.appointment_id, null),
        r.state,
        pick(r.reason, cur.reason, null),
        pick(r.due_at, cur.due_at, null),
        pick(r.checked_at, cur.checked_at, null),
        pick(r.next_check_at, cur.next_check_at, null),
        pick(r.attempts, cur.attempts, 0),
        JSON.stringify(r.data ?? cur.data),
        at,
        cur.id,
      );
    }
    return getCheck(db, r.check_key, r.ref) as CheckRow;
  });
}

/**
 * Opens the failure's item (title without a patient name), links the patient, writes the `exception` event and sets the
 * reply-time promise. An item already open for the failure is returned as it is and nothing else is written.
 */
export function raiseException(db: Db, check: ExceptionCheck, row: CheckRow, item: ItemSpec, actor: Actor, now: Date): ConversationRow {
  return write(db, () => {
    const opened = openOperationsItem(
      db,
      {
        ops_type: check.ops_type,
        ops_ref: opsRef(check.key, row.ref),
        title: item.title,
        payload: { check: check.key, ref: row.ref },
        team_key: item.team_key,
        ...(item.priority !== undefined ? { priority: item.priority } : {}),
      },
      actor,
    );
    const id = opened.conversation.id;
    if (row.conversation_id !== id) db.prepare('UPDATE exception_checks SET conversation_id = ?, updated_at = ? WHERE id = ?').run(id, nowIso(), row.id);
    if (!opened.created) return opened.conversation;
    if (row.patient_id !== null) updateConversation(db, id, { patient_id: row.patient_id, identity: 'unverified' }, actor);
    addEvent(db, id, 'exception', { check: check.key, outcome: 'raised', reason: row.reason }, actor, now.toISOString());
    const due = exceptionDue(now, item.visitStart, getPracticeProfile(db));
    setExplicitPromise(db, id, { kind: 'due', due_at: due.toISOString() }, actor);
    return getConversation(db, id) as ConversationRow;
  });
}

/** What a row's state becomes once its item is cleared with an outcome; an outcome a later check adds reads `cleared`. */
const CLEARED_STATE: Record<string, string> = {
  verified: 'verified',
  rechecked_ok: 'verified',
  self_pay: 'self_pay',
  visit_cancelled: 'cancelled',
  visit_passed: 'passed',
};

/** Resolves the row's open item (as `actor`), writes the `exception` outcome event, and sets the row's state. */
export function clearException(db: Db, row: CheckRow, outcome: string, actor: Actor): void {
  write(db, () => {
    const cur = getCheckById(db, row.id) ?? row;
    const item = cur.conversation_id === null ? null : getConversation(db, cur.conversation_id);
    if (item && item.status !== 'resolved') {
      addEvent(db, item.id, 'exception', { check: cur.check_key, outcome }, actor);
      updateConversation(db, item.id, { status: 'resolved' }, actor);
    }
    db.prepare('UPDATE exception_checks SET state = ?, updated_at = ? WHERE id = ?').run(Object.hasOwn(CLEARED_STATE, outcome) ? CLEARED_STATE[outcome] : 'cleared', nowIso(), cur.id);
  });
}

/**
 * Takes the row's lease for `leaseMs` of real time: one conditional UPDATE, so of two callers (two clicks, two processes)
 * exactly one gets true. Real time, never practice time: a demo jump must not free a lease early.
 */
export function claimAction(db: Db, rowId: number, leaseMs: number): boolean {
  const now = realNowMs();
  return db.prepare('UPDATE exception_checks SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until < ?)').run(now + leaseMs, rowId, now).changes === 1;
}

/** Frees the lease (an action that failed before writing anything, or finished), so the next click is not refused. */
export function releaseAction(db: Db, rowId: number): void {
  db.prepare('UPDATE exception_checks SET lease_until = NULL WHERE id = ?').run(rowId);
}

// ───────────── jobs ─────────────

export interface RunState {
  check_key: string;
  job: string;
  run_day: string | null;
  run_started_at: IsoTime | null;
  /** 0 while a nightly run is cut by the budget and waits for the next tick */
  run_done: number;
  last_run_at: IsoTime | null;
  last_ok_at: IsoTime | null;
  last_error_class: string | null;
  last_counts: string | null;
  cursor: number | null;
}

export function getRunState(db: Db, checkKey: string, job: string): RunState | null {
  return (db.prepare('SELECT * FROM exception_runs WHERE check_key = ? AND job = ?').get(checkKey, job) as RunState | undefined) ?? null;
}

/** Writes the fields given (a null clears one); the row is made on the first write. */
export function saveRunState(db: Db, checkKey: string, job: string, patch: Partial<Omit<RunState, 'check_key' | 'job'>>): void {
  write(db, () => {
    db.prepare('INSERT INTO exception_runs (check_key, job) VALUES (?, ?) ON CONFLICT (check_key, job) DO NOTHING').run(checkKey, job);
    const columns = Object.keys(patch) as (keyof typeof patch)[];
    if (columns.length === 0) return;
    // The column names come from RunState's own keys, never from a caller's string.
    db.prepare(`UPDATE exception_runs SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE check_key = ? AND job = ?`).run(...columns.map((c) => patch[c] ?? null), checkKey, job);
  });
}
