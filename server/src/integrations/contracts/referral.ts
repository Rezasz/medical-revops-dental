import { z } from 'zod';
import { LocalDate, type PmsTool } from './pms.js';

/**
 * Referral-network role contract (find a specialist, send a referral, follow it), shared by the mock network and the
 * app's connector (FD-56). Every tool has FD-9's `PmsTool` shape.
 */

function tool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

const Id = z.string().min(1).max(64);
const IsoTimestamp = z.iso.datetime();

export const SPECIALTIES = ['endodontics', 'oral_surgery', 'periodontics', 'orthodontics', 'pediatric', 'prosthodontics'] as const;
export const Specialty = z.enum(SPECIALTIES);
export type Specialty = z.infer<typeof Specialty>;

export const ReferralPlanType = z.enum(['ppo', 'hmo', 'ahcccs', 'va']);
export type ReferralPlanType = z.infer<typeof ReferralPlanType>;

export const ReferralUrgency = z.enum(['routine', 'urgent']);
export type ReferralUrgency = z.infer<typeof ReferralUrgency>;

export const Specialist = z.object({
  id: z.string(),
  name: z.string(),
  practice: z.string(),
  specialty: Specialty,
  accepts: z.array(ReferralPlanType),
  next_available: LocalDate,
  phone: z.string().regex(/^\+1(602|480|623|520)55501\d{2}$/),
  distance_miles: z.number().nonnegative(),
});
export type Specialist = z.infer<typeof Specialist>;

export const ReferralStatus = z.enum(['sent', 'received', 'scheduled', 'completed', 'declined']);
export type ReferralStatus = z.infer<typeof ReferralStatus>;

export const REFERRAL_TOOLS = {
  search_specialists: tool(
    'read',
    'Specialists near the practice for a specialty, optionally only those taking a plan type; urgent searches order by the earliest opening, others by distance.',
    z.strictObject({ specialty: Specialty, plan_type: ReferralPlanType.optional(), urgency: ReferralUrgency.optional() }),
    z.object({ specialists: z.array(Specialist) }),
  ),
  send_referral: tool(
    'write',
    "Send a patient's referral to a specialist with the reason and chart documents.",
    z.strictObject({
      patient_id: Id,
      specialist_id: Id,
      reason: z.string().min(10).max(1000),
      urgency: ReferralUrgency,
      document_ids: z.array(Id).max(20),
    }),
    z.object({ referral_id: z.string(), status: z.literal('sent') }),
  ),
  get_referral_status: tool(
    'read',
    'Where a referral stands: sent, received, scheduled with a date, completed or declined.',
    z.strictObject({ referral_id: Id }),
    z.object({ status: ReferralStatus, appointment_date: LocalDate.nullable(), updated_at: IsoTimestamp }),
  ),
};

export type ReferralToolName = keyof typeof REFERRAL_TOOLS;
export type ReferralToolInput<N extends ReferralToolName> = z.input<(typeof REFERRAL_TOOLS)[N]['input']>;
export type ReferralToolOutput<N extends ReferralToolName> = z.infer<(typeof REFERRAL_TOOLS)[N]['output']>;
