// The patient labels of the list and record (spec §6.8): pure rules over a patient's mirrored facts, and the same rules
// as SQL WHERE fragments over `crm_patients p` (named parameter :today) for the list's filters and counts.
// labels-sql.test.ts holds the two equal; a change to one is a change to both.

import { PRACTICE_TIME_ZONE, type CrmBalanceRow, type CrmPatientRow, type PatientLabel } from '../contracts.js';
import { addDays, localParts, type LocalDate } from '../lib/time.js';

/** Every label, in the order a patient's labels are listed. */
export const PATIENT_LABELS: readonly PatientLabel[] = [
  'recall-due',
  'recall-30',
  'recall-90',
  'ar-30',
  'ar-60',
  'ar-90',
  'treatment-open',
  'eligibility-exception',
  'prior-auth-ahcccs',
  'prior-auth-va',
  'new-patient',
  'dormant',
];

/**
 * The labels a patient carries while an item of an exception check is open for them (PM consult 34), by check key:
 * eligibility (exceptions/eligibility.ts), prior_auth_ahcccs (ahcccs.ts) and va_authorization (va.ts), either stage.
 */
export const EXCEPTION_LABEL_CHECK = {
  'eligibility-exception': 'eligibility',
  'prior-auth-ahcccs': 'prior_auth_ahcccs',
  'prior-auth-va': 'va_authorization',
} as const satisfies Partial<Record<PatientLabel, string>>;
type ExceptionLabel = keyof typeof EXCEPTION_LABEL_CHECK;
const EXCEPTION_LABELS = Object.keys(EXCEPTION_LABEL_CHECK) as ExceptionLabel[];

/** Recall shows this many days before it is due. */
const RECALL_AHEAD_DAYS = 30;
const NEW_PATIENT_DAYS = 90;
const DORMANT_DAYS = 540;

export interface PatientFacts {
  patient: CrmPatientRow;
  balance: CrmBalanceRow | null;
  /** the next prophy or perio maintenance visit from today, not cancelled or no-show */
  nextHygieneDate: LocalDate | null;
  /** the next visit of any type from today, not cancelled or no-show */
  nextVisitDate: LocalDate | null;
  /** the newest completed visit in the mirror, whose history reaches back 1,100 days only */
  lastCompletedDate: LocalDate | null;
  /** the check keys of the patient's open exception items (exceptionLabels.ts); left out, none */
  openChecks?: readonly string[];
}

const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (both practice dates); negative when `to` is earlier. */
export function daysBetween(from: LocalDate, to: LocalDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The practice date a Dentrix timestamp falls on. */
function practiceDate(iso: string): LocalDate {
  return localParts(new Date(iso), PRACTICE_TIME_ZONE).date;
}

/** Days past the recall due date, or null when no recall label applies (none set, not due yet, or hygiene booked). */
function recallOverdue(f: PatientFacts, today: LocalDate): number | null {
  const due = f.patient.recall_due;
  if (due === null || due > addDays(today, RECALL_AHEAD_DAYS) || f.nextHygieneDate !== null) return null;
  return daysBetween(due, today);
}

/**
 * The patient's last completed visit: the later of Dentrix's own `last_visit` and the mirror's newest, since Dentrix
 * remembers visits older than the mirror keeps. Null for a patient never seen.
 */
function lastSeen(f: PatientFacts): LocalDate | null {
  const dentrix = f.patient.last_visit;
  if (dentrix === null) return f.lastCompletedDate;
  return f.lastCompletedDate !== null && f.lastCompletedDate > dentrix ? f.lastCompletedDate : dentrix;
}

export function patientLabels(f: PatientFacts, today: LocalDate): PatientLabel[] {
  const found = new Set<PatientLabel>();
  const overdue = recallOverdue(f, today);
  if (overdue !== null) {
    found.add('recall-due');
    if (overdue >= 30 && overdue <= 89) found.add('recall-30');
    if (overdue >= 90) found.add('recall-90');
  }
  if (f.balance) {
    if (f.balance.d31_60 > 0) found.add('ar-30');
    if (f.balance.d61_90 > 0) found.add('ar-60');
    if (f.balance.d90_plus > 0) found.add('ar-90');
  }
  if (f.patient.open_treatment_count > 0) found.add('treatment-open');
  for (const label of EXCEPTION_LABELS) if (f.openChecks?.includes(EXCEPTION_LABEL_CHECK[label])) found.add(label);
  const seen = lastSeen(f);
  if (daysBetween(practiceDate(f.patient.pms_created_at), today) <= NEW_PATIENT_DAYS || seen === null) found.add('new-patient');
  // A patient never seen is new, never dormant.
  if (f.patient.status === 'active' && seen !== null && daysBetween(seen, today) > DORMANT_DAYS && f.nextVisitDate === null) found.add('dormant');
  return PATIENT_LABELS.filter((l) => found.has(l));
}

// ------------------------------------------------------------------------------------------------ SQL twins

/**
 * SQLite date() modifier from UTC to the practice's wall clock. America/Phoenix keeps one offset all year (no daylight
 * saving), so one fixed modifier is exact; it is worked out from PRACTICE_TIME_ZONE rather than typed in.
 */
const PRACTICE_OFFSET = (() => {
  const at = new Date('2026-01-15T12:00:00Z');
  const wall = localParts(at, PRACTICE_TIME_ZONE);
  const minutes = Math.round((Date.parse(`${wall.date}T${wall.time}:00Z`) - at.getTime()) / 60_000);
  return `${minutes >= 0 ? '+' : ''}${minutes} minutes`;
})();

const LIVE_VISIT = "a.patient_id = p.id AND a.date >= :today AND a.status NOT IN ('cancelled', 'no_show')";
const HYGIENE_BOOKED = `EXISTS (SELECT 1 FROM crm_appointments a WHERE ${LIVE_VISIT} AND a.type IN ('prophy', 'perio_maint'))`;
const VISIT_BOOKED = `EXISTS (SELECT 1 FROM crm_appointments a WHERE ${LIVE_VISIT})`;
const RECALL_DUE = `(p.recall_due IS NOT NULL AND p.recall_due <= date(:today, '+${RECALL_AHEAD_DAYS} days') AND NOT ${HYGIENE_BOOKED})`;
const OVERDUE_DAYS = 'CAST(julianday(:today) - julianday(p.recall_due) AS INTEGER)';
const owed = (column: string) => `EXISTS (SELECT 1 FROM crm_balances b WHERE b.patient_id = p.id AND b.${column} > 0)`;
const COMPLETED_SINCE = (days: number) =>
  `EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.status = 'completed' AND a.date >= date(:today, '-${days} days'))`;
const EVER_COMPLETED = "EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.status = 'completed')";
/** Seen by Dentrix's last visit or a completed visit in the mirror: lastSeen() is not null. */
const EVER_SEEN = `(p.last_visit IS NOT NULL OR ${EVER_COMPLETED})`;

/**
 * An item of the check is open for the patient: exceptions/live.ts' rule (an operations conversation not resolved) over the
 * patient's own rows. A row with no conversation joins nothing.
 */
const openItem = (key: string) =>
  `EXISTS (SELECT 1 FROM exception_checks e JOIN conversations c ON c.id = e.conversation_id
     WHERE e.patient_id = p.id AND e.check_key = '${key}' AND c.kind = 'operations' AND c.status != 'resolved')`;

export const LABEL_SQL: Record<PatientLabel, string> = {
  'recall-due': RECALL_DUE,
  'recall-30': `(${RECALL_DUE} AND ${OVERDUE_DAYS} BETWEEN 30 AND 89)`,
  'recall-90': `(${RECALL_DUE} AND ${OVERDUE_DAYS} >= 90)`,
  'ar-30': owed('d31_60'),
  'ar-60': owed('d61_90'),
  'ar-90': owed('d90_plus'),
  'treatment-open': '(p.open_treatment_count > 0)',
  'eligibility-exception': openItem(EXCEPTION_LABEL_CHECK['eligibility-exception']),
  'prior-auth-ahcccs': openItem(EXCEPTION_LABEL_CHECK['prior-auth-ahcccs']),
  'prior-auth-va': openItem(EXCEPTION_LABEL_CHECK['prior-auth-va']),
  'new-patient': `(date(p.pms_created_at, '${PRACTICE_OFFSET}') >= date(:today, '-${NEW_PATIENT_DAYS} days') OR NOT ${EVER_SEEN})`,
  // lastSeen() older than DORMANT_DAYS: both dates, where present, are older.
  dormant: `(p.status = 'active' AND ${EVER_SEEN} AND (p.last_visit IS NULL OR p.last_visit < date(:today, '-${DORMANT_DAYS} days')) AND NOT ${COMPLETED_SINCE(DORMANT_DAYS)} AND NOT ${VISIT_BOOKED})`,
};
