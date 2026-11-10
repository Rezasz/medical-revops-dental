// Reads of the CRM mirror, for the patients API (FD-19), the action catalog (FD-29) and the assistant (FD-30). The
// mirror is written only by crm/store.ts.

import type { CrmAppointmentRow, CrmPatientRow, SyncCounts, SyncStatus } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { normalisePhone } from '../lib/phone.js';
import { crmLock } from './store.js';

interface PatientRecord extends Omit<CrmPatientRow, 'contact_sms' | 'contact_email' | 'contact_phone' | 'medical_alert'> {
  contact_sms: number;
  contact_email: number;
  contact_phone: number;
  medical_alert: number;
}

const PATIENT_COLUMNS = `id, first_name, last_name, date_of_birth, phone, email, household_id, preferred_channel, preferred_language,
  contact_sms, contact_email, contact_phone, insurance_carrier, insurance_plan_type, insurance_member_last4, recall_type,
  recall_due, last_visit, medical_alert, status, pms_created_at, pms_updated_at, open_treatment_count, open_treatment_cents,
  synced_at`;

function patientOf(r: PatientRecord): CrmPatientRow {
  return { ...r, contact_sms: r.contact_sms === 1, contact_email: r.contact_email === 1, contact_phone: r.contact_phone === 1, medical_alert: r.medical_alert === 1 };
}

export function getCrmPatient(db: Db, id: string): CrmPatientRow | null {
  const row = db.prepare(`SELECT ${PATIENT_COLUMNS} FROM crm_patients WHERE id = ?`).get(id) as PatientRecord | undefined;
  return row ? patientOf(row) : null;
}

/**
 * The patients an address belongs to. A phone channel matches the number however it is written; a household shares a
 * number, so every member comes back (by id). An email matches ignoring case.
 */
export function findCrmPatientsByAddress(db: Db, channel: 'sms' | 'whatsapp' | 'voice' | 'email', address: string): CrmPatientRow[] {
  if (channel === 'email') {
    const email = address.trim().toLowerCase();
    if (!email) return [];
    const rows = db.prepare(`SELECT ${PATIENT_COLUMNS} FROM crm_patients WHERE lower(email) = ? ORDER BY id`).all(email) as PatientRecord[];
    return rows.map(patientOf);
  }
  const phone = normalisePhone(address);
  if (!phone) return [];
  const rows = db.prepare(`SELECT ${PATIENT_COLUMNS} FROM crm_patients WHERE phone = ? ORDER BY id`).all(phone) as PatientRecord[];
  return rows.map(patientOf);
}

interface AppointmentRecord extends Omit<CrmAppointmentRow, 'procedures'> {
  procedures: string;
}

/** Newest first. */
export function listCrmAppointments(db: Db, patientId: string): CrmAppointmentRow[] {
  const rows = db
    .prepare(
      `SELECT id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at
       FROM crm_appointments WHERE patient_id = ? ORDER BY date DESC, start DESC, id DESC`,
    )
    .all(patientId) as AppointmentRecord[];
  return rows.map((r) => ({ ...r, procedures: parseJson<string[]>(r.procedures, []) }));
}

interface StateRecord {
  last_seq: number | null;
  full_synced_at: string | null;
  last_run_at: string | null;
  last_run_kind: 'full' | 'incremental' | null;
  last_ok_at: string | null;
  last_error_class: string | null;
  last_counts: string | null;
}

export function getSyncStatus(db: Db): SyncStatus {
  const row = db
    .prepare('SELECT last_seq, full_synced_at, last_run_at, last_run_kind, last_ok_at, last_error_class, last_counts FROM crm_sync_state WHERE id = 1')
    .get() as StateRecord | undefined;
  return {
    last_seq: row?.last_seq ?? null,
    full_synced_at: row?.full_synced_at ?? null,
    last_run_at: row?.last_run_at ?? null,
    last_run_kind: row?.last_run_kind ?? null,
    last_ok_at: row?.last_ok_at ?? null,
    last_error_class: row?.last_error_class ?? null,
    last_counts: parseJson<SyncCounts | null>(row?.last_counts, null),
    running: crmLock(db).held(),
  };
}
