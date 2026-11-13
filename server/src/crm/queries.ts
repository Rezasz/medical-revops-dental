// The patients API's reads of the CRM mirror (FD-19): search with the list's filters and counts, the record's practice
// view, visit history, plans and the patient's conversations. Read-only: the mirror is written by crm/store.ts alone.
// Search text and names never leave this module except in the rows asked for; the cursors carry ids only.

import type {
  CrmBalanceRow,
  CrmPatientRow,
  CrmPlanRow,
  IsoTime,
  PatientConversationItem,
  PatientFilter,
  PatientListItem,
  PatientNextVisit,
  PatientRecall,
  PatientRecord,
  VisitItem,
} from '../contracts.js';
import { PATIENT_FILTERS } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppointmentType } from '../integrations/contracts/pms.js';
import type { LocalDate } from '../lib/time.js';
import { openCheckKeys } from './exceptionLabels.js';
import { daysBetween, LABEL_SQL, patientLabels, type PatientFacts } from './labels.js';
import { getCrmPatient } from './read.js';

/** A cursor this module did not hand out, or whose row is gone: the caller starts over. */
export class InvalidCursorError extends Error {
  override name = 'InvalidCursorError';
  constructor() {
    super('invalid cursor');
  }
}

export interface PatientPage {
  patients: PatientListItem[];
  next_cursor: string | null;
  counts: Record<PatientFilter, number>;
}

export const LIST_LIMIT = { min: 1, max: 100, default: 50 } as const;
export const VISITS_LIMIT = { min: 1, max: 50, default: 20 } as const;
const UPCOMING_MAX = 20;
const CONVERSATIONS_MAX = 50;

export const FILTER_SQL: Record<PatientFilter, string> = {
  all: '1 = 1',
  recall_due: LABEL_SQL['recall-due'],
  overdue_90: LABEL_SQL['recall-90'],
  balance_30: LABEL_SQL['ar-30'],
  balance_60: LABEL_SQL['ar-60'],
  balance_90: LABEL_SQL['ar-90'],
  open_treatment: LABEL_SQL['treatment-open'],
  new: LABEL_SQL['new-patient'],
  ahcccs_va: "p.insurance_plan_type IN ('ahcccs', 'va')",
  dormant: LABEL_SQL.dormant,
};

// ------------------------------------------------------------------------------------------------ search

/** Lower-cased with accents removed, as crm_patients.search is written (crm/store.ts searchText). */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// The list sorts by folded names, so Ávila sits with the A's; SQLite has no accent folding of its own.
const folding = new WeakSet<Db>();
function ensureFold(db: Db): void {
  if (folding.has(db)) return;
  db.function('crm_fold', { deterministic: true }, (value: unknown) => (typeof value === 'string' ? fold(value) : value));
  folding.add(db);
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const PHONE_LIKE = /^[\d\s()+.-]+$/;
const digitsOf = (s: string): string => s.replace(/\D/g, '');

/**
 * Every token must appear in `search`; a token of 4 or more digits (punctuation aside) also matches the phone's
 * digits. A query that is a whole phone number, however it is written, is one token. `search` holds a phone as digits
 * only, so a phone-like token such as `(602)` is matched by its digits.
 */
function searchClause(q: string | undefined): { sql: string; params: Record<string, string> } {
  const text = fold(q ?? '').trim();
  if (!text) return { sql: '1 = 1', params: {} };
  const tokens = PHONE_LIKE.test(text) && digitsOf(text).length >= 4 ? [digitsOf(text)] : text.split(/\s+/);
  const parts: string[] = [];
  const params: Record<string, string> = {};
  tokens.forEach((token, i) => {
    const needle = PHONE_LIKE.test(token) && digitsOf(token) ? digitsOf(token) : token;
    params[`s${i}`] = `%${likeEscape(needle)}%`;
    let part = `p.search LIKE :s${i} ESCAPE '\\'`;
    const digits = digitsOf(token);
    if (PHONE_LIKE.test(token) && digits.length >= 4) {
      params[`d${i}`] = `%${digits}%`;
      part += ` OR replace(COALESCE(p.phone, ''), '+', '') LIKE :d${i}`;
    }
    parts.push(`(${part})`);
  });
  return { sql: parts.join(' AND '), params };
}

// ------------------------------------------------------------------------------------------------ cursors

// Opaque to the client, and only an id inside: never a name, which would land in URLs and browser history.
const encodeCursor = (kind: 'p' | 'v', id: string): string => Buffer.from(`${kind}1:${id}`, 'utf8').toString('base64url');

function decodeCursor(kind: 'p' | 'v', cursor: string): string {
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  const prefix = `${kind}1:`;
  if (!text.startsWith(prefix) || text.length === prefix.length || encodeCursor(kind, text.slice(prefix.length)) !== cursor) throw new InvalidCursorError();
  return text.slice(prefix.length);
}

// ------------------------------------------------------------------------------------------------ the list

/** Each filter's total for the query, in one pass. */
function countsFor(db: Db, search: { sql: string; params: Record<string, string> }, today: LocalDate): Record<PatientFilter, number> {
  const columns = PATIENT_FILTERS.map((f, i) => `COALESCE(SUM(CASE WHEN ${FILTER_SQL[f]} THEN 1 ELSE 0 END), 0) AS c${i}`).join(', ');
  const row = db.prepare(`SELECT ${columns} FROM crm_patients p WHERE ${search.sql}`).get({ ...search.params, today }) as Record<string, number>;
  return Object.fromEntries(PATIENT_FILTERS.map((f, i) => [f, row[`c${i}`] ?? 0])) as Record<PatientFilter, number>;
}

/** Ordered by last name, first name (folded), then id. The cursor is the last row's id: new rows never shift a page. */
export function listPatients(db: Db, q: { q?: string; filter?: PatientFilter; cursor?: string; limit?: number }, today: LocalDate): PatientPage {
  ensureFold(db);
  const filter = q.filter ?? 'all';
  const limit = q.limit ?? LIST_LIMIT.default;
  const search = searchClause(q.q);
  const params: Record<string, string | number> = { ...search.params, today, limit: limit + 1 };
  let after = '';
  if (q.cursor !== undefined) {
    const anchor = getCrmPatient(db, decodeCursor('p', q.cursor));
    if (!anchor) throw new InvalidCursorError();
    after = 'AND (crm_fold(p.last_name), crm_fold(p.first_name), p.id) > (:after_last, :after_first, :after_id)';
    Object.assign(params, { after_last: fold(anchor.last_name), after_first: fold(anchor.first_name), after_id: anchor.id });
  }
  const ids = db
    .prepare(
      `SELECT p.id FROM crm_patients p WHERE (${search.sql}) AND (${FILTER_SQL[filter]}) ${after}
       ORDER BY crm_fold(p.last_name), crm_fold(p.first_name), p.id LIMIT :limit`,
    )
    .pluck()
    .all(params) as string[];
  const more = ids.length > limit;
  const page = more ? ids.slice(0, limit) : ids;
  const patients = page.flatMap((id) => {
    const p = getCrmPatient(db, id);
    return p ? [listItemOf(db, p, today)] : [];
  });
  return { patients, next_cursor: more && page.length ? encodeCursor('p', page[page.length - 1]!) : null, counts: countsFor(db, search, today) };
}

// ------------------------------------------------------------------------------------------------ one patient

const LIVE_FROM = "patient_id = ? AND date >= ? AND status NOT IN ('cancelled', 'no_show')";

function balanceOf(db: Db, patientId: string): CrmBalanceRow | null {
  const row = db
    .prepare('SELECT patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at FROM crm_balances WHERE patient_id = ?')
    .get(patientId) as CrmBalanceRow | undefined;
  return row ?? null;
}

export function nextVisitOf(db: Db, patientId: string, today: LocalDate): PatientNextVisit | null {
  const row = db.prepare(`SELECT date, start, type FROM crm_appointments WHERE ${LIVE_FROM} ORDER BY date, start, id LIMIT 1`).get(patientId, today) as
    | { date: string; start: string; type: AppointmentType }
    | undefined;
  return row ?? null;
}

export interface PatientView {
  facts: PatientFacts;
  nextVisit: PatientNextVisit | null;
}

/** What the label rules and the practice view read, from the mirror. */
export function patientView(db: Db, patient: CrmPatientRow, today: LocalDate): PatientView {
  const nextVisit = nextVisitOf(db, patient.id, today);
  const nextHygieneDate = db
    .prepare(`SELECT MIN(date) FROM crm_appointments WHERE ${LIVE_FROM} AND type IN ('prophy', 'perio_maint')`)
    .pluck()
    .get(patient.id, today) as string | null;
  const lastCompletedDate = db.prepare("SELECT MAX(date) FROM crm_appointments WHERE patient_id = ? AND status = 'completed'").pluck().get(patient.id) as string | null;
  return {
    facts: {
      patient,
      balance: balanceOf(db, patient.id),
      nextHygieneDate,
      nextVisitDate: nextVisit?.date ?? null,
      lastCompletedDate,
      openChecks: openCheckKeys(db, patient.id),
    },
    nextVisit,
  };
}

function recallOf(f: PatientFacts, today: LocalDate): PatientRecall | null {
  const { recall_type: type, recall_due: due } = f.patient;
  if (type === null || due === null) return null;
  return { type, due, overdue_days: Math.max(0, daysBetween(due, today)), booked: f.nextHygieneDate };
}

export function listItemOf(db: Db, p: CrmPatientRow, today: LocalDate): PatientListItem {
  const view = patientView(db, p, today);
  return {
    id: p.id,
    first_name: p.first_name,
    last_name: p.last_name,
    phone: p.phone,
    email: p.email,
    labels: patientLabels(view.facts, today),
    next_visit: view.nextVisit,
    recall: recallOf(view.facts, today),
  };
}

/** The latest inbound or outbound message on any of the patient's conversations (FD-14 keeps both times per thread). */
export function lastContactAt(db: Db, patientId: string): IsoTime | null {
  return db
    .prepare(
      `SELECT MAX(at) FROM (
         SELECT last_inbound_at AS at FROM conversations WHERE kind = 'patient' AND patient_id = ?
         UNION ALL SELECT last_outbound_at FROM conversations WHERE kind = 'patient' AND patient_id = ?)`,
    )
    .pluck()
    .get(patientId, patientId) as IsoTime | null;
}

/** The record without its sync stamp, which the route adds; null when the mirror has no such patient. */
export function patientRecordOf(db: Db, id: string, today: LocalDate): Omit<PatientRecord, 'sync'> & { synced_at: IsoTime } | null {
  const p = getCrmPatient(db, id);
  if (!p) return null;
  const view = patientView(db, p, today);
  const b = view.facts.balance;
  return {
    patient: {
      id: p.id,
      first_name: p.first_name,
      last_name: p.last_name,
      date_of_birth: p.date_of_birth,
      phone: p.phone,
      email: p.email,
      preferred_channel: p.preferred_channel,
      preferred_language: p.preferred_language,
      contact_prefs: { sms: p.contact_sms, email: p.contact_email, phone: p.contact_phone },
      insurance:
        p.insurance_carrier !== null && p.insurance_plan_type !== null
          ? { carrier: p.insurance_carrier, plan_type: p.insurance_plan_type, member_id_last4: p.insurance_member_last4 ?? '' }
          : null,
      medical_alert: p.medical_alert,
      status: p.status,
    },
    practice: {
      next_visit: view.nextVisit,
      recall: recallOf(view.facts, today),
      labels: patientLabels(view.facts, today),
      open_treatment: { count: p.open_treatment_count, cents: p.open_treatment_cents },
      balance: b ? { total_cents: b.total_cents, d0_30: b.d0_30, d31_60: b.d31_60, d61_90: b.d61_90, d90_plus: b.d90_plus } : null,
      last_contact_at: lastContactAt(db, p.id),
    },
    synced_at: p.synced_at,
  };
}

// ------------------------------------------------------------------------------------------------ sections

interface VisitRecord extends Omit<VisitItem, 'procedures'> {
  procedures: string;
}

const VISIT_COLUMNS = `a.id, a.date, a.start, COALESCE(pr.name, '') AS provider_name, a.type, a.procedures, a.status
  FROM crm_appointments a LEFT JOIN crm_providers pr ON pr.id = a.provider_id`;
const visitOf = (r: VisitRecord): VisitItem => ({ ...r, procedures: parseJson<string[]>(r.procedures, []) });

/**
 * Visits before today newest first, `limit` a page with `next_before` set when more remain; on the first page only,
 * the visits from today on that are not cancelled or no-show, ascending.
 */
export function listVisits(
  db: Db,
  patientId: string,
  today: LocalDate,
  q: { before?: string; limit?: number },
): { upcoming: VisitItem[]; visits: VisitItem[]; next_before: string | null } {
  const limit = q.limit ?? VISITS_LIMIT.default;
  let older = '';
  const params: Record<string, string | number> = { patient: patientId, today, limit: limit + 1 };
  if (q.before !== undefined) {
    const anchor = db.prepare('SELECT date, start, id FROM crm_appointments WHERE id = ? AND patient_id = ?').get(decodeCursor('v', q.before), patientId) as
      | { date: string; start: string; id: string }
      | undefined;
    if (!anchor) throw new InvalidCursorError();
    older = 'AND (a.date, a.start, a.id) < (:b_date, :b_start, :b_id)';
    Object.assign(params, { b_date: anchor.date, b_start: anchor.start, b_id: anchor.id });
  }
  const rows = db
    .prepare(`SELECT ${VISIT_COLUMNS} WHERE a.patient_id = :patient AND a.date < :today ${older} ORDER BY a.date DESC, a.start DESC, a.id DESC LIMIT :limit`)
    .all(params) as VisitRecord[];
  const more = rows.length > limit;
  const visits = (more ? rows.slice(0, limit) : rows).map(visitOf);
  const upcoming =
    q.before === undefined
      ? (db
          .prepare(
            `SELECT ${VISIT_COLUMNS} WHERE a.patient_id = ? AND a.date >= ? AND a.status NOT IN ('cancelled', 'no_show')
             ORDER BY a.date, a.start, a.id LIMIT ${UPCOMING_MAX}`,
          )
          .all(patientId, today) as VisitRecord[]).map(visitOf)
      : [];
  return { upcoming, visits, next_before: more && visits.length ? encodeCursor('v', visits[visits.length - 1]!.id) : null };
}

/** Every plan of the patient, open or closed, newest first. */
export function listPlans(db: Db, patientId: string): CrmPlanRow[] {
  const rows = db
    .prepare('SELECT id, patient_id, created_on, status, items, synced_at FROM crm_treatment_plans WHERE patient_id = ? ORDER BY created_on DESC, id DESC')
    .all(patientId) as (Omit<CrmPlanRow, 'items'> & { items: string })[];
  return rows.map((r) => ({ ...r, items: parseJson<CrmPlanRow['items']>(r.items, []) }));
}

/** The patient's own threads (FD-14's patient_id), latest activity first. */
export function listPatientConversations(db: Db, patientId: string): PatientConversationItem[] {
  return db
    .prepare(
      `SELECT id, channel, status, created_at, last_activity_at FROM conversations WHERE kind = 'patient' AND patient_id = ?
       ORDER BY last_activity_at DESC, id DESC LIMIT ${CONVERSATIONS_MAX}`,
    )
    .all(patientId) as PatientConversationItem[];
}
