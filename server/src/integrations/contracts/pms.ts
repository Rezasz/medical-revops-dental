import { z } from 'zod';

/**
 * Practice-management (PMS) entity contract shared by the mock Dentrix and the Dentrix connector.
 * FD-9 adds the tool schemas to this file; field names here are consumed by FD-9, 10, 17, 18 and 28.
 */

export const LocalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // An impossible date (month 13) must fail the check, not throw out of it: toISOString throws on an invalid Date.
  .refine((s) => {
    const at = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === s;
  }, 'not a calendar date');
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

// ---------------------------------------------------------------------------------------------------- tools

export interface PmsTool<I extends z.ZodObject, O extends z.ZodType> {
  kind: 'read' | 'write';
  input: I;
  output: O;
  description: string;
}

function pmsTool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

// Inputs are strict: a misspelt optional filter must be refused, not silently dropped. Every output is an object
// (the mocks' MCP frame returns `structuredContent` only for plain objects).
const Id = z.string().min(1).max(64);
const Text = z.string().trim().min(1).max(200);

const DAY_MS = 86_400_000;
/** `to` on or after `from`, at most `max` days later. */
const spanWithin = (max: number) => (v: { from: string; to: string }): boolean => {
  const days = (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / DAY_MS;
  return days >= 0 && days <= max;
};

export const PatientSummary = z.object({
  id: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  date_of_birth: LocalDate,
  phone: E164.nullable(),
  email: z.string().nullable(),
  household_id: z.string().nullable(),
});
export type PatientSummary = z.infer<typeof PatientSummary>;

/** One maximal stretch of free time inside one schedule block. `hold_until` is the block's own (emergency reserve). */
export const FreeInterval = z.object({
  provider_id: z.string(),
  operatory_id: z.string(),
  block_id: z.string(),
  block_kind: BlockKind,
  hold_until: LocalTime.nullable(),
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
});
export type FreeInterval = z.infer<typeof FreeInterval>;

export const PMS_CHANGE_KINDS = ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note'] as const;
export const PmsChangeKind = z.enum(PMS_CHANGE_KINDS);
export type PmsChangeKind = z.infer<typeof PmsChangeKind>;

/** `patient_id` is the patient the changed record belongs to; null when that is no longer known (a removed record). */
export const PmsChange = z.object({
  seq: z.number().int().nonnegative(),
  kind: PmsChangeKind,
  id: z.string(),
  op: z.enum(['create', 'update', 'delete']),
  at: IsoTimestamp,
  patient_id: z.string().nullable(),
});
export type PmsChange = z.infer<typeof PmsChange>;

const AppointmentStatus = Appointment.shape.status;

export const PMS_TOOLS = {
  get_practice: pmsTool('read', 'The practice: name, time zone, phone, email and address.', z.strictObject({}), z.object({ practice: Practice })),
  find_patient: pmsTool(
    'read',
    'Find patients by phone (E.164, exact), email, first name, last name or date of birth; at least one is required and every given field must match. Names and email ignore case and accents. A shared phone returns the whole household. At most 10 matches.',
    z
      .strictObject({ phone: E164.optional(), email: Text.optional(), first_name: Text.optional(), last_name: Text.optional(), date_of_birth: LocalDate.optional() })
      .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field is required'),
    z.object({ matches: z.array(PatientSummary).max(10) }),
  ),
  get_patient: pmsTool('read', 'One patient record by id.', z.strictObject({ patient_id: Id }), z.object({ patient: Patient })),
  get_patient_overview: pmsTool(
    'read',
    "One patient's chart at a glance: upcoming visits (not cancelled, from today, at most 10), recent visits (before today, newest first, at most 20), open treatment plans, balance, waitlist entries and the number of documents.",
    z.strictObject({ patient_id: Id }),
    z.object({
      patient: Patient,
      upcoming: z.array(Appointment).max(10),
      recent: z.array(Appointment).max(20),
      open_plans: z.array(TreatmentPlan),
      balance: Balance.nullable(),
      waitlist: z.array(WaitlistEntry),
      documents_count: z.number().int().nonnegative(),
    }),
  ),
  list_patients: pmsTool(
    'read',
    'Patients ordered by (updated_at, id), optionally only those updated at or after a time. Page with the opaque cursor from the previous answer; limit 1-200, default 100.',
    z.strictObject({ updated_since: IsoTimestamp.optional(), cursor: z.string().min(1).max(500).optional(), limit: z.number().int().min(1).max(200).default(100) }),
    z.object({ patients: z.array(Patient), next_cursor: z.string().nullable() }),
  ),
  list_appointments: pmsTool(
    'read',
    'Appointments from a date to a date (both inclusive, at most 62 days apart), ordered by date and start, optionally for one provider or patient or in some statuses.',
    z
      .strictObject({ from: LocalDate, to: LocalDate, provider_id: Id.optional(), patient_id: Id.optional(), statuses: z.array(AppointmentStatus).min(1).optional() })
      .refine(spanWithin(62), 'to must be on or after from, at most 62 days later'),
    z.object({ appointments: z.array(Appointment) }),
  ),
  list_schedule_blocks: pmsTool(
    'read',
    "The schedule's blocks from a date to a date (both inclusive, at most 31 days apart), optionally for one provider.",
    z.strictObject({ from: LocalDate, to: LocalDate, provider_id: Id.optional() }).refine(spanWithin(31), 'to must be on or after from, at most 31 days later'),
    z.object({ blocks: z.array(ScheduleBlock) }),
  ),
  get_availability: pmsTool(
    'read',
    "Free time inside schedule blocks from a date to a date (both inclusive, at most 14 days apart): maximal intervals that overlap no live appointment, lunch or time already past. Reports the block and its hold; which visit types may use a block is the caller's rule.",
    z
      .strictObject({
        from: LocalDate,
        to: LocalDate,
        provider_id: Id.optional(),
        block_kinds: z.array(BlockKind).min(1).optional(),
        min_minutes: z.number().int().min(1).max(600).default(15),
      })
      .refine(spanWithin(14), 'to must be on or after from, at most 14 days later'),
    z.object({ free: z.array(FreeInterval) }),
  ),
  list_treatment_plans: pmsTool(
    'read',
    'Treatment plans, optionally for one patient or in one status.',
    z.strictObject({ patient_id: Id.optional(), status: TreatmentPlan.shape.status.optional() }),
    z.object({ plans: z.array(TreatmentPlan) }),
  ),
  list_balances: pmsTool(
    'read',
    'Patient balances, optionally only those of at least a total in cents.',
    z.strictObject({ min_total_cents: z.number().int().nonnegative().optional() }),
    z.object({ balances: z.array(Balance) }),
  ),
  list_providers: pmsTool('read', 'The practice providers (dentists and hygienists).', z.strictObject({}), z.object({ providers: z.array(Provider) })),
  list_operatories: pmsTool('read', 'The practice operatories (treatment rooms).', z.strictObject({}), z.object({ operatories: z.array(Operatory) })),
  list_waitlist: pmsTool(
    'read',
    'Waitlist entries, optionally those naming one provider or wanting one appointment type.',
    z.strictObject({ provider_id: Id.optional(), appointment_type: AppointmentType.optional() }),
    z.object({ entries: z.array(WaitlistEntry) }),
  ),
  list_documents: pmsTool('read', "The documents on a patient's chart (titles and kinds, not bodies).", z.strictObject({ patient_id: Id }), z.object({ documents: z.array(PatientDocument) })),
  get_document: pmsTool('read', 'One document and its text.', z.strictObject({ document_id: Id }), z.object({ document: PatientDocument, text: z.string() })),
  list_incomplete_notes: pmsTool(
    'read',
    'Clinical notes still missing a signature or procedure note, optionally for one provider or dated before a day.',
    z.strictObject({ provider_id: Id.optional(), before: LocalDate.optional() }),
    z.object({ notes: z.array(IncompleteNote) }),
  ),
  check_insurance_participation: pmsTool(
    'read',
    'Whether the practice is in network with an insurance carrier (name matched ignoring case and accents; plan type narrows a carrier that is in network for some plans only).',
    z.strictObject({ carrier: Text, plan_type: Insurance.shape.plan_type.optional() }),
    z.object({ in_network: z.boolean(), carrier: z.string().nullable() }),
  ),
  list_changes: pmsTool(
    'read',
    'What changed in the practice system after a sequence number, oldest first (limit 1-500, default 200), with the head sequence at the time of the call. Page with since = the last returned seq until nothing comes back.',
    z.strictObject({ since: z.number().int().nonnegative(), kinds: z.array(PmsChangeKind).min(1).optional(), limit: z.number().int().min(1).max(500).default(200) }),
    z.object({ changes: z.array(PmsChange), last_seq: z.number().int().nonnegative() }),
  ),
  get_appointments: pmsTool(
    'read',
    'Appointments by id; ids that do not exist are listed in missing rather than failing the call.',
    z.strictObject({ ids: z.array(Id).min(1).max(100) }),
    z.object({ appointments: z.array(Appointment), missing: z.array(z.string()) }),
  ),
} as const;
export type PmsToolName = keyof typeof PMS_TOOLS;
export type PmsToolInput<N extends PmsToolName> = z.input<(typeof PMS_TOOLS)[N]['input']>;
export type PmsToolOutput<N extends PmsToolName> = z.infer<(typeof PMS_TOOLS)[N]['output']>;
