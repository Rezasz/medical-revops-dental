// What the inbox shows of an exception item (FD-54): the check's own checklist and facts, the actions open to it, and its
// reply-time promise. Names come from the mirror at read time and are never stored or logged.

import { whenLabel } from '../actions/slots.js';
import {
  type ConversationRow,
  type ExceptionActionInfo,
  type ExceptionSummary,
  type ExceptionView,
  type ItemPromise,
} from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { getPromiseTargets, promiseState } from '../conversations/promises.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { getPracticeProfile } from '../practice/profile.js';
import { EXCEPTION_ACTIONS } from './actions.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { reasonLabel } from './labels.js';
import { checkForItem } from './store.js';
import type { CheckRow, ExceptionActionDef, ExceptionCheck } from './types.js';

export interface Registry {
  checks: readonly ExceptionCheck[];
  actions: readonly ExceptionActionDef[];
}
export const REGISTRY: Registry = { checks: EXCEPTION_CHECKS, actions: EXCEPTION_ACTIONS };

export interface Found {
  item: ConversationRow;
  row: CheckRow;
  check: ExceptionCheck;
}

/** The exception behind a conversation id: an operations item of a check, with the row it belongs to. Null for anything else. */
export function findException(db: Db, id: number, reg: Registry = REGISTRY): Found | null {
  const item = getConversation(db, id);
  if (!item || item.kind !== 'operations' || !item.ops_type?.startsWith('exc_')) return null;
  const check = reg.checks.find((c) => c.ops_type === item.ops_type);
  const row = checkForItem(db, id);
  return check && row && row.check_key === check.key ? { item, row, check } : null;
}

const untilOf = (row: CheckRow): string | undefined => (Array.isArray(row.data.freq) ? (row.data.freq as { until?: string }[])[0]?.until : undefined);
const reasonOf = (row: CheckRow): string | null => (row.reason ? reasonLabel(row.reason, untilOf(row) ? { until: untilOf(row) as string } : {}) : null);

function promiseOf(db: Db, item: ConversationRow, now: Date): ItemPromise | null {
  if (item.status === 'resolved' || item.promise_due_at === null) return null;
  const teamKey = item.team_id === null ? null : ((db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(item.team_id) as string | undefined) ?? null);
  const p = promiseState({ ...item, team_key: teamKey }, now, getPracticeProfile(db), getPromiseTargets(db));
  return p.state === 'none' ? null : { due_at: item.promise_due_at, state: p.state, business_minutes_left: p.business_minutes_left };
}

const takesNoInput = (a: ExceptionActionDef): boolean => Object.keys(a.input.shape).length === 0 && a.fields === undefined;

function visitOf(db: Db, row: CheckRow): { appointment_id: string; label: string; start: string } | null {
  if (!row.appointment_id) return null;
  const a = db.prepare('SELECT date, start FROM crm_appointments WHERE id = ?').get(row.appointment_id) as { date: string; start: string } | undefined;
  return a ? { appointment_id: row.appointment_id, label: whenLabel(a), start: row.due_at ?? '' } : null;
}

const nameOf = (db: Db, patientId: string | null): string | null => {
  const p = patientId ? (db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(patientId) as { first_name: string; last_name: string } | undefined) : undefined;
  return p ? `${p.first_name} ${p.last_name}`.trim() : null;
};

/** The full view of one item. Actions are listed only while the item is open and the action's `when` holds. */
export async function exceptionView(deps: AppDeps, found: Found, now: Date, signal: AbortSignal, reg: Registry = REGISTRY): Promise<ExceptionView> {
  const { item, row, check } = found;
  const resolved = item.status === 'resolved';
  const checked = await check.view(deps, row, signal);
  const actions: ExceptionActionInfo[] = [];
  if (!resolved) {
    for (const a of reg.actions.filter((x) => x.checks.includes(check.key) && x.when(row))) {
      actions.push({ name: a.name, label: a.label, primary: a.primary, confirm: a.confirm, fields: (await a.fields?.(deps, row, signal)) ?? [] });
    }
  }
  return {
    conversation_id: item.id,
    check: check.key,
    check_label: check.label,
    ref: row.ref,
    state: row.state,
    state_label: checked.state_label,
    reason: reasonOf(row),
    patient_id: row.patient_id,
    patient_name: nameOf(deps.db, row.patient_id),
    visit: visitOf(deps.db, row),
    checklist: checked.checklist,
    facts: checked.facts,
    actions,
    promise: promiseOf(deps.db, item, now),
    last_checked_at: row.checked_at,
    resolved,
  };
}

const PAGE = 50;

/** Items newest first. `before` is the last id of the previous page; `next` is the cursor for the following one. */
export function listExceptions(
  db: Db,
  q: { check?: string; state: 'open' | 'resolved'; before?: number },
  now: Date,
  reg: Registry = REGISTRY,
): { items: ExceptionSummary[]; total: number; next: string | null } {
  const filter = q.check === undefined ? null : (reg.checks.find((c) => c.key === q.check) ?? null);
  if (q.check !== undefined && !filter) return { items: [], total: 0, next: null };
  const where = `c.kind = 'operations' AND c.ops_type LIKE 'exc!_%' ESCAPE '!' AND c.status ${q.state === 'open' ? '!=' : '='} 'resolved'${filter ? ' AND c.ops_type = @ops_type' : ''}`;
  const params = { ops_type: filter?.ops_type ?? null };
  const total = db.prepare(`SELECT COUNT(*) FROM conversations c WHERE ${where}`).pluck().get(filter ? params : {}) as number;
  const ids = db
    .prepare(`SELECT c.id FROM conversations c WHERE ${where}${q.before !== undefined ? ' AND c.id < @before' : ''} ORDER BY c.id DESC LIMIT @limit`)
    .pluck()
    .all({ ...(filter ? params : {}), ...(q.before !== undefined ? { before: q.before } : {}), limit: PAGE + 1 }) as number[];
  const items: ExceptionSummary[] = [];
  for (const id of ids.slice(0, PAGE)) {
    const found = findException(db, id, reg);
    if (!found) continue;
    const { item, row, check } = found;
    const a = q.state === 'open' ? reg.actions.find((x) => x.primary && x.checks.includes(check.key) && x.when(row) && takesNoInput(x)) : undefined;
    items.push({
      conversation_id: item.id,
      check: check.key,
      check_label: check.label,
      reason: reasonOf(row) ?? item.title ?? '',
      patient_name: nameOf(db, row.patient_id),
      visit_label: visitOf(db, row)?.label ?? null,
      promise: promiseOf(db, item, now),
      created_at: item.created_at,
      primary: a ? { name: a.name, label: a.label, primary: true, confirm: a.confirm } : null,
    });
  }
  return { items, total, next: ids.length > PAGE ? String(ids[PAGE - 1]) : null };
}
