import { z } from 'zod';
import { LocalDate, type PmsTool } from './pms.js';

/**
 * Eligibility (clearinghouse) role contract shared by the mock clearinghouse and the app's eligibility connector
 * (FD-54). Every tool has FD-9's `PmsTool` shape; every output is an object (the mocks' MCP frame returns
 * `structuredContent` for plain objects only).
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
/** A CDT procedure code, e.g. D1110. */
export const CdtCode = z.string().regex(/^D\d{4}$/);

export const EligibilityPlanType = z.enum(['ppo', 'hmo', 'ahcccs', 'va']);
export type EligibilityPlanType = z.infer<typeof EligibilityPlanType>;

export const SupportedPayer = z.object({ id: z.string(), name: z.string(), plan_types: z.array(EligibilityPlanType) });
export type SupportedPayer = z.infer<typeof SupportedPayer>;

export const EligibilityStatus = z.enum(['active', 'inactive', 'payer_unavailable']);
export type EligibilityStatus = z.infer<typeof EligibilityStatus>;

export const BenefitPlan = z.object({
  annual_max_cents: z.number().int().nonnegative(),
  remaining_cents: z.number().int().nonnegative(),
  deductible_cents: z.number().int().nonnegative(),
  deductible_met_cents: z.number().int().nonnegative(),
});
export type BenefitPlan = z.infer<typeof BenefitPlan>;

export const CoverageLine = z.object({ category: z.enum(['preventive', 'basic', 'major']), percent: z.number().int().min(0).max(100) });
export type CoverageLine = z.infer<typeof CoverageLine>;

/**
 * `used` may exceed `allowed`. Every window ends on the date of service. A `calendar_year` line counts from 1 January and
 * reopens on the next 1 January; a `3_years` line is rolling, [date of service - 3 years + 1 day, date of service], and
 * reopens three years after the (used - allowed + 1)-th oldest counted service. `next_eligible_on` is null while a visit
 * is left.
 */
export const FrequencyLine = z.object({
  code: CdtCode,
  label: z.string(),
  per: z.enum(['calendar_year', '3_years']),
  allowed: z.number().int().positive(),
  used: z.number().int().nonnegative(),
  next_eligible_on: LocalDate.nullable(),
});
export type FrequencyLine = z.infer<typeof FrequencyLine>;

export const EligibilityResult = z.object({
  status: EligibilityStatus,
  checked_at: IsoTimestamp,
  payer: z.string().nullable(),
  subscriber_on_file: z.boolean(),
  plan: BenefitPlan.nullable(),
  coverage: z.array(CoverageLine),
  frequencies: z.array(FrequencyLine),
  messages: z.array(z.string()),
});
export type EligibilityResult = z.infer<typeof EligibilityResult>;

export const ELIGIBILITY_TOOLS = {
  list_supported_payers: tool(
    'read',
    'The payers the clearinghouse can check, with the plan types each one carries.',
    z.strictObject({}),
    z.object({ payers: z.array(SupportedPayer) }),
  ),
  check_eligibility: tool(
    'read',
    "A patient's dental benefits on a date of service: status, subscriber on file, remaining maximum, deductible, coverage percentages and frequency limits with what the chart already used.",
    z.strictObject({ patient_id: Id, date_of_service: LocalDate, procedures: z.array(CdtCode).max(50).optional() }),
    EligibilityResult,
  ),
};

export type EligibilityToolName = keyof typeof ELIGIBILITY_TOOLS;
export type EligibilityToolInput<N extends EligibilityToolName> = z.input<(typeof ELIGIBILITY_TOOLS)[N]['input']>;
export type EligibilityToolOutput<N extends EligibilityToolName> = z.infer<(typeof ELIGIBILITY_TOOLS)[N]['output']>;
