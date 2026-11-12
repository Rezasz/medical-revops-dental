// The patients API (spec §6.8): search and the list's filter chips, the record panel, visit history, treatment plans
// and the patient's conversations, read from FD-18's CRM mirror. Edits go to Dentrix through the pms connector and come
// back by refresh; nothing here edits the mirror. Every record view is audited. The screens are FD-20 and FD-21.

import type { AppointmentType } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { Channel } from './conversations.js';
import type { CrmPatientRow, CrmPlanRow } from './crm.js';

export type PatientLabel =
  | 'recall-due'
  | 'recall-30'
  | 'recall-90'
  | 'ar-30'
  | 'ar-60'
  | 'ar-90'
  | 'treatment-open'
  | 'eligibility-exception'
  | 'prior-auth-ahcccs'
  | 'prior-auth-va'
  | 'new-patient'
  | 'dormant';

export const PATIENT_FILTERS = [
  'all',
  'recall_due',
  'overdue_90',
  'balance_30',
  'balance_60',
  'balance_90',
  'open_treatment',
  'new',
  'ahcccs_va',
  'dormant',
] as const;
export type PatientFilter = (typeof PATIENT_FILTERS)[number];

export interface PatientNextVisit {
  date: LocalDate;
  start: LocalTime;
  type: AppointmentType;
}

export interface PatientRecall {
  type: 'prophy' | 'perio_maint';
  due: LocalDate;
  /** days past due; 0 while it is not yet due */
  overdue_days: number;
  /** the next hygiene visit (prophy or perio maintenance) from today, not cancelled or no-show */
  booked: LocalDate | null;
}

export interface PatientListItem {
  id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  labels: PatientLabel[];
  next_visit: PatientNextVisit | null;
  recall: PatientRecall | null;
}

export interface PatientRecord {
  patient: {
    id: string;
    first_name: string;
    last_name: string;
    date_of_birth: LocalDate;
    phone: string | null;
    email: string | null;
    preferred_channel: CrmPatientRow['preferred_channel'];
    preferred_language: CrmPatientRow['preferred_language'];
    contact_prefs: { sms: boolean; email: boolean; phone: boolean };
    insurance: { carrier: string; plan_type: 'ppo' | 'hmo' | 'ahcccs' | 'va'; member_id_last4: string } | null;
    medical_alert: boolean;
    status: 'active' | 'inactive';
  };
  practice: {
    next_visit: PatientListItem['next_visit'];
    recall: PatientListItem['recall'];
    labels: PatientLabel[];
    open_treatment: { count: number; cents: number };
    balance: { total_cents: number; d0_30: number; d31_60: number; d61_90: number; d90_plus: number } | null;
    /** the latest inbound or outbound message on any of the patient's conversations */
    last_contact_at: IsoTime | null;
  };
  /** fresh: the refresh on opening succeeded, or the mirror is under 5 minutes old */
  sync: { synced_at: IsoTime; fresh: boolean };
}

export interface VisitItem {
  id: string;
  date: LocalDate;
  start: LocalTime;
  provider_name: string;
  type: AppointmentType;
  procedures: string[];
  status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
}

export interface PatientConversationItem {
  id: number;
  channel: Channel;
  status: 'open' | 'snoozed' | 'resolved';
  created_at: IsoTime;
  last_activity_at: IsoTime;
}

export interface PatientEdit {
  phone?: string | null;
  email?: string | null;
  preferred_channel?: CrmPatientRow['preferred_channel'];
  preferred_language?: CrmPatientRow['preferred_language'];
  contact_prefs?: Partial<{ sms: boolean; email: boolean; phone: boolean }>;
}

export interface NewPatient {
  first_name: string;
  last_name: string;
  date_of_birth: LocalDate;
  phone?: string;
  email?: string;
  preferred_channel?: CrmPatientRow['preferred_channel'];
  preferred_language?: CrmPatientRow['preferred_language'];
}

export interface PatientsApi {
  /** cursor: opaque, from next_cursor; limit 1-100, default 50 */
  'GET /api/patients': {
    query: { q?: string; filter?: PatientFilter; cursor?: string; limit?: number };
    res: { patients: PatientListItem[]; next_cursor: string | null; counts: Record<PatientFilter, number> };
  };
  'GET /api/patients/:id': { params: { id: string }; res: PatientRecord };
  /** before: opaque, from next_before; limit 1-50, default 20 */
  'GET /api/patients/:id/visits': {
    params: { id: string };
    query: { before?: string; limit?: number };
    res: { upcoming: VisitItem[]; visits: VisitItem[]; next_before: string | null };
  };
  'GET /api/patients/:id/plans': { params: { id: string }; res: { plans: CrmPlanRow[] } };
  'GET /api/patients/:id/conversations': { params: { id: string }; res: { conversations: PatientConversationItem[] } };
  /** names and date of birth answer 400 dentrix_only; send an Idempotency-Key header to make a retry safe */
  'PATCH /api/patients/:id': { params: { id: string }; body: PatientEdit; res: PatientRecord };
  'POST /api/patients': { body: NewPatient; res: { patient: PatientRecord; created: boolean } };
}

export const PATIENTS_ROUTES = [
  'GET /api/patients',
  'GET /api/patients/:id',
  'GET /api/patients/:id/visits',
  'GET /api/patients/:id/plans',
  'GET /api/patients/:id/conversations',
  'PATCH /api/patients/:id',
  'POST /api/patients',
] as const satisfies readonly (keyof PatientsApi)[];
