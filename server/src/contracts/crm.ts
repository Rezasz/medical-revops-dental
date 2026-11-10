// The mini CRM (spec §6.8, §6.4): a local mirror of Dentrix's patients, visits, treatment plans, balances and
// providers, kept by the sync (FD-18). Admins see the sync's state and can ask for a run; the patient API is FD-19's.

import type { IsoTime } from './common.js';

export type CrmLocalDate = string; // YYYY-MM-DD
export type CrmLocalTime = string; // HH:MM

export interface CrmPatientRow {
  id: string;
  first_name: string;
  last_name: string;
  date_of_birth: CrmLocalDate;
  /** E.164 */
  phone: string | null;
  email: string | null;
  household_id: string | null;
  preferred_channel: 'sms' | 'email' | 'phone' | 'whatsapp';
  preferred_language: 'en' | 'es' | 'fa';
  contact_sms: boolean;
  contact_email: boolean;
  contact_phone: boolean;
  insurance_carrier: string | null;
  insurance_plan_type: 'ppo' | 'hmo' | 'ahcccs' | 'va' | null;
  insurance_member_last4: string | null;
  recall_type: 'prophy' | 'perio_maint' | null;
  recall_due: CrmLocalDate | null;
  last_visit: CrmLocalDate | null;
  medical_alert: boolean;
  status: 'active' | 'inactive';
  pms_created_at: IsoTime;
  pms_updated_at: IsoTime;
  /** proposed items in open treatment plans */
  open_treatment_count: number;
  open_treatment_cents: number;
  synced_at: IsoTime;
}

export interface CrmAppointmentRow {
  id: string;
  patient_id: string;
  provider_id: string;
  date: CrmLocalDate;
  start: CrmLocalTime;
  end: CrmLocalTime;
  type: string;
  /** CDT codes */
  procedures: string[];
  status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
  booked_by: 'staff' | 'assistant' | 'online';
  pms_updated_at: IsoTime;
  synced_at: IsoTime;
}

export interface CrmTreatmentItem {
  id: string;
  cdt_code: string;
  description: string;
  tooth: string | null;
  priority: 'A' | 'B' | 'C';
  fee_cents: number;
  status: 'proposed' | 'scheduled' | 'completed' | 'declined';
}

export interface CrmPlanRow {
  id: string;
  patient_id: string;
  created_on: CrmLocalDate;
  status: 'open' | 'closed';
  items: CrmTreatmentItem[];
  synced_at: IsoTime;
}

export interface CrmBalanceRow {
  patient_id: string;
  as_of: CrmLocalDate;
  total_cents: number;
  d0_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  synced_at: IsoTime;
}

export interface CrmProviderRow {
  id: string;
  name: string;
  kind: 'dentist' | 'hygienist';
  synced_at: IsoTime;
}

export type SyncKind = 'full' | 'incremental' | 'patient';

export interface SyncCounts {
  patients: number;
  appointments: number;
  plans: number;
  balances: number;
  removed: number;
}

/** One run's outcome. error_class is a code (no_pms, busy, unavailable, timeout, bad_output, …), never a message. */
export interface SyncResult {
  kind: SyncKind;
  ok: boolean;
  error_class: string | null;
  counts: SyncCounts;
  last_seq: number | null;
}

export interface SyncStatus {
  /** the Dentrix change-log position the mirror has applied; null before the first full sync */
  last_seq: number | null;
  full_synced_at: IsoTime | null;
  last_run_at: IsoTime | null;
  last_run_kind: 'full' | 'incremental' | null;
  last_ok_at: IsoTime | null;
  /** the last run's error code; null when it succeeded */
  last_error_class: string | null;
  last_counts: SyncCounts | null;
  /** a run (full, incremental or one patient) holds the lock now */
  running: boolean;
}

/** GET /api/crm/sync: the stored status, and whether a pms connector is set now (read live, never stored). */
export interface SyncStatusResponse extends SyncStatus {
  pms_connected: boolean;
}

export interface CrmApi {
  'GET /api/crm/sync': { res: SyncStatusResponse };
  'POST /api/crm/sync': { body: { kind: 'full' | 'incremental' }; res: { started: true; kind: 'full' | 'incremental' } };
}

export const CRM_ROUTES = [
  'GET /api/crm/sync',
  'POST /api/crm/sync',
] as const satisfies readonly (keyof CrmApi)[];
