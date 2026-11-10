import { z } from 'zod';
import { LocalDate, type PmsTool } from './pms.js';

/**
 * Payer-portal role contract (AHCCCS prior authorization, the VA's two-stage community-care authorization), shared by
 * the mock portals and the app's connector (FD-55). Every tool has FD-9's `PmsTool` shape.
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
const CdtCode = z.string().regex(/^D\d{4}$/);
const Procedures = z.array(CdtCode).min(1).max(50);

export const PortalPayer = z.enum(['ahcccs', 'va']);
export type PortalPayer = z.infer<typeof PortalPayer>;

/** `narrative` is required by the portal but travels as the submission's own text, not as a chart document. */
export const AuthorizationDocumentKind = z.enum(['xray', 'perio_chart', 'treatment_plan', 'narrative']);
export type AuthorizationDocumentKind = z.infer<typeof AuthorizationDocumentKind>;

/** The kinds a submission may attach from the patient's chart. */
export const AttachedDocumentKind = z.enum(['xray', 'perio_chart', 'treatment_plan']);
export type AttachedDocumentKind = z.infer<typeof AttachedDocumentKind>;

export const AuthorizationRequirement = z.object({
  code: CdtCode,
  needs_authorization: z.boolean(),
  documents: z.array(AuthorizationDocumentKind),
});
export type AuthorizationRequirement = z.infer<typeof AuthorizationRequirement>;

export const AuthorizationStatus = z.enum(['submitted', 'in_review', 'approved', 'denied', 'more_info']);
export type AuthorizationStatus = z.infer<typeof AuthorizationStatus>;

export const VaAuthorization = z.object({
  id: z.string(),
  status: z.enum(['pending', 'approved', 'expired']),
  approved_codes: z.array(CdtCode),
  visits_allowed: z.number().int().nonnegative(),
  visits_used: z.number().int().nonnegative(),
  valid_from: LocalDate,
  valid_until: LocalDate,
});
export type VaAuthorization = z.infer<typeof VaAuthorization>;

export const PAYER_PORTAL_TOOLS = {
  get_authorization_requirements: tool(
    'read',
    'Which of the procedures need prior authorization at the payer, and the documents each one needs with it.',
    z.strictObject({ payer: PortalPayer, procedures: Procedures }),
    z.object({ requirements: z.array(AuthorizationRequirement) }),
  ),
  submit_authorization: tool(
    'write',
    'Submit an AHCCCS prior-authorization request with the required chart documents and a narrative.',
    z.strictObject({
      patient_id: Id,
      payer: z.literal('ahcccs'),
      procedures: Procedures,
      documents: z.array(z.strictObject({ kind: AttachedDocumentKind, document_id: Id })).max(20),
      narrative: z.string().min(20).max(2000),
    }),
    z.object({ authorization_id: z.string(), status: z.literal('submitted') }),
  ),
  get_authorization_status: tool(
    'read',
    'Where an AHCCCS authorization request stands: submitted, in review, or decided.',
    z.strictObject({ authorization_id: Id }),
    z.object({
      status: AuthorizationStatus,
      updated_at: IsoTimestamp,
      decided_at: IsoTimestamp.nullable(),
      valid_until: LocalDate.nullable(),
      note: z.string().nullable(),
    }),
  ),
  get_va_authorization: tool(
    'read',
    "A patient's VA community-care authorization (stage 1), or null when the patient has none.",
    z.strictObject({ patient_id: Id }),
    z.object({ authorization: VaAuthorization.nullable() }),
  ),
  submit_va_treatment_record: tool(
    'write',
    'Send the treatment record for a visit under an approved VA authorization (stage 2); it counts one visit.',
    z.strictObject({ authorization_id: Id, appointment_id: Id, procedures: Procedures, notes_document_id: Id }),
    z.object({ record_id: z.string(), status: z.literal('received') }),
  ),
};

export type PayerPortalToolName = keyof typeof PAYER_PORTAL_TOOLS;
export type PayerPortalToolInput<N extends PayerPortalToolName> = z.input<(typeof PAYER_PORTAL_TOOLS)[N]['input']>;
export type PayerPortalToolOutput<N extends PayerPortalToolName> = z.infer<(typeof PAYER_PORTAL_TOOLS)[N]['output']>;
