import { z } from 'zod';

/**
 * Practice-management (PMS) entity contract shared by the mock Dentrix and the Dentrix connector.
 * FD-9 adds the tool schemas to this file; field names here are consumed by FD-9, 10, 17, 18 and 28.
 */

export const LocalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, 'not a calendar date');
export type LocalDate = z.infer<typeof LocalDate>;

export const LocalTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export type LocalTime = z.infer<typeof LocalTime>;

const IsoTimestamp = z.iso.datetime();
const E164 = z.string().regex(/^\+[1-9]\d{6,14}$/);

export const BlockKind = z.enum(['major_production', 'restorative', 'emergency_reserve', 'hygiene', 'lunch']);
export type BlockKind = z.infer<typeof BlockKind>;

export const AppointmentType = z.enum([
  'prophy',
  'perio_maint',
  'new_patient_exam',
  'emergency',
  'crown_prep',
  'crown_seat',
  'implant_crown',
  'bridge',
  'denture',
  'filling',
  'root_canal',
  'extraction',
  'consult',
]);
export type AppointmentType = z.infer<typeof AppointmentType>;

export const Practice = z.object({
  name: z.string(),
  time_zone: z.string(),
  phone: E164,
  email: z.string(),
  address: z.object({ line1: z.string(), city: z.string(), state: z.string(), zip: z.string() }),
});
export type Practice = z.infer<typeof Practice>;

export const Provider = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['dentist', 'hygienist']),
  title: z.string(),
  color: z.string(),
});
export type Provider = z.infer<typeof Provider>;

export const Operatory = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['doctor', 'hygiene']),
});
export type Operatory = z.infer<typeof Operatory>;

/** `hold_until` is set only on `emergency_reserve` blocks: until then the block is kept for emergencies. */
export const ScheduleBlock = z.object({
  id: z.string(),
  provider_id: z.string(),
  operatory_id: z.string(),
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
  kind: BlockKind,
  hold_until: LocalTime.nullable(),
});
export type ScheduleBlock = z.infer<typeof ScheduleBlock>;

export const Insurance = z.object({
  carrier: z.string(),
  plan_type: z.enum(['ppo', 'hmo', 'ahcccs', 'va']),
  member_id_last4: z.string(),
});
export type Insurance = z.infer<typeof Insurance>;

export const Patient = z.object({
  id: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  date_of_birth: LocalDate,
  phone: E164.nullable(),
  email: z.string().nullable(),
  household_id: z.string().nullable(),
  preferred_channel: z.enum(['sms', 'email', 'phone', 'whatsapp']),
  preferred_language: z.enum(['en', 'es', 'fa']),
  contact_prefs: z.object({ sms: z.boolean(), email: z.boolean(), phone: z.boolean() }),
  insurance: Insurance.nullable(),
  recall_type: z.enum(['prophy', 'perio_maint']).nullable(),
  recall_due: LocalDate.nullable(),
  last_visit: LocalDate.nullable(),
  medical_alert: z.boolean(),
  status: z.enum(['active', 'inactive']),
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type Patient = z.infer<typeof Patient>;

export const Appointment = z.object({
  id: z.string(),
  patient_id: z.string(),
  provider_id: z.string(),
  operatory_id: z.string(),
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
  type: AppointmentType,
  procedures: z.array(z.string()),
  status: z.enum(['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show']),
  booked_by: z.enum(['staff', 'assistant', 'online']),
  note: z.string().nullable(),
  created_at: IsoTimestamp,
  updated_at: IsoTimestamp,
});
export type Appointment = z.infer<typeof Appointment>;

export const TreatmentItem = z.object({
  id: z.string(),
  cdt_code: z.string(),
  description: z.string(),
  tooth: z.string().nullable(),
  priority: z.enum(['A', 'B', 'C']),
  fee_cents: z.number().int().nonnegative(),
  status: z.enum(['proposed', 'scheduled', 'completed', 'declined']),
});
export type TreatmentItem = z.infer<typeof TreatmentItem>;

export const TreatmentPlan = z.object({
  id: z.string(),
  patient_id: z.string(),
  created_on: LocalDate,
  status: z.enum(['open', 'closed']),
  items: z.array(TreatmentItem),
});
export type TreatmentPlan = z.infer<typeof TreatmentPlan>;

export const Balance = z.object({
  patient_id: z.string(),
  as_of: LocalDate,
  total_cents: z.number().int().nonnegative(),
  aging: z.object({
    d0_30: z.number().int().nonnegative(),
    d31_60: z.number().int().nonnegative(),
    d61_90: z.number().int().nonnegative(),
    d90_plus: z.number().int().nonnegative(),
  }),
});
export type Balance = z.infer<typeof Balance>;

export const WaitlistEntry = z.object({
  id: z.string(),
  patient_id: z.string(),
  appointment_type: AppointmentType,
  provider_id: z.string().nullable(),
  preferred_days: z.array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri'])),
  preferred_from: LocalTime.nullable(),
  preferred_to: LocalTime.nullable(),
  emergency: z.boolean(),
  created_at: IsoTimestamp,
  note: z.string().nullable(),
});
export type WaitlistEntry = z.infer<typeof WaitlistEntry>;

export const PatientDocument = z.object({
  id: z.string(),
  patient_id: z.string(),
  kind: z.enum(['xray', 'perio_chart', 'consent', 'treatment_plan', 'insurance_card', 'referral_letter']),
  title: z.string(),
  created_on: LocalDate,
});
export type PatientDocument = z.infer<typeof PatientDocument>;

export const IncompleteNote = z.object({
  id: z.string(),
  appointment_id: z.string(),
  patient_id: z.string(),
  provider_id: z.string(),
  date: LocalDate,
  missing: z.enum(['signature', 'procedure_note']),
});
export type IncompleteNote = z.infer<typeof IncompleteNote>;

export const DentrixDataset = z.object({
  practice: Practice,
  providers: z.array(Provider),
  operatories: z.array(Operatory),
  blocks: z.array(ScheduleBlock),
  patients: z.array(Patient),
  appointments: z.array(Appointment),
  treatment_plans: z.array(TreatmentPlan),
  balances: z.array(Balance),
  waitlist: z.array(WaitlistEntry),
  documents: z.array(PatientDocument),
  incomplete_notes: z.array(IncompleteNote),
});
export type DentrixDataset = z.infer<typeof DentrixDataset>;
