import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  PAYER_PORTAL_TOOLS,
  type AttachedDocumentKind,
  type AuthorizationDocumentKind,
  type AuthorizationRequirement,
  type PortalPayer,
  type VaAuthorization,
} from '../../integrations/contracts/payerPortal.js';
import type { Appointment, Patient, PatientDocument } from '../../integrations/contracts/pms.js';
import { nowIso, nowMs, now } from '../../lib/clock.js';
import { addDays, localParts } from '../../lib/time.js';
import type { MockContext, MockModule } from '../app.js';
import { addBusinessDays, addBusinessHours } from '../businessTime.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';

// The mock payer portals (spec 6.2, pattern 3): AHCCCS prior authorization and the VA's two-stage community-care
// authorization. Nothing here is scripted by call count: a request's stage is a function of the mock clock and a hash of
// (MOCKS_SEED, id), so a demo-time jump moves it forward. What it remembers lives in the mocks store (kinds
// `authorization`, `va_authorization`, `va_record`), which `/admin/reset` clears.

/** AHCCCS asks for authorization on crowns (D27xx), root canals (D33xx), dentures (D51xx to D52xx) and bridges (D62xx to D67xx). */
function ahcccsNeedsAuthorization(code: string): boolean {
  const n = Number(code.slice(1));
  return (n >= 2700 && n <= 2799) || (n >= 3300 && n <= 3399) || (n >= 5100 && n <= 5299) || (n >= 6200 && n <= 6799);
}

const AHCCCS_DOCUMENTS: readonly AuthorizationDocumentKind[] = ['xray', 'narrative'];

function requirementsFor(payer: PortalPayer, codes: readonly string[]): AuthorizationRequirement[] {
  // The VA covers care only through its own authorization (stage 1): nothing is submitted per procedure.
  return codes.map((code) =>
    payer === 'ahcccs' && ahcccsNeedsAuthorization(code)
      ? { code, needs_authorization: true, documents: [...AHCCCS_DOCUMENTS] }
      : { code, needs_authorization: false, documents: [] },
  );
}

/** A number in [0, 2^32) that depends on the seed, a purpose and an id only. */
function hash(ctx: MockContext, purpose: string, id: string): number {
  return createHash('sha256').update(`${ctx.env.MOCKS_SEED}:${purpose}:${id}`).digest().readUInt32BE(0);
}

const sequenceId = (ctx: MockContext, kind: string, prefix: string): string => `${prefix}_${String(ctx.store.list(kind).length + 1).padStart(4, '0')}`;
const tz = (ctx: MockContext): string => ctx.env.MOCKS_TIME_ZONE;

function requirePatient(ctx: MockContext, id: string): Patient {
  const patient = ctx.store.get<Patient>('patient', id);
  if (!patient) throw new MockToolError('not_found', 'patient not found');
  return patient;
}

/** A document on this patient's Dentrix chart; one that is someone else's is reported as missing. */
function requireChartDocument(ctx: MockContext, patientId: string, documentId: string): PatientDocument {
  const doc = ctx.store.get<PatientDocument>('document', documentId);
  if (!doc || doc.patient_id !== patientId) throw new MockToolError('not_found', 'document not found');
  return doc;
}

// ------------------------------------------------------------------------------------------------ AHCCCS

interface StoredAuthorization {
  id: string;
  patient_id: string;
  procedures: string[];
  documents: { kind: AttachedDocumentKind; document_id: string }[];
  narrative: string;
  submitted_at: string;
}

const DECISION_NOTES = {
  denied: 'The payer denied the request: it does not meet the plan criteria.',
  more_info: 'The payer needs more information: send a current x-ray and a clearer narrative.',
} as const;

function authorizationStatus(ctx: MockContext, auth: StoredAuthorization) {
  const submitted = new Date(auth.submitted_at);
  const reviewAt = addBusinessHours(submitted, 1, tz(ctx));
  const decideAt = addBusinessDays(submitted, 2, tz(ctx));
  const t = nowMs();
  if (t < reviewAt.getTime()) {
    return { status: 'submitted' as const, updated_at: auth.submitted_at, decided_at: null, valid_until: null, note: null };
  }
  if (t < decideAt.getTime()) {
    return { status: 'in_review' as const, updated_at: reviewAt.toISOString(), decided_at: null, valid_until: null, note: null };
  }
  // about 80% approved, 10% denied, 10% more information
  const n = hash(ctx, 'authorization', auth.id) % 100;
  const decided_at = decideAt.toISOString();
  if (n < 80) {
    return {
      status: 'approved' as const,
      updated_at: decided_at,
      decided_at,
      valid_until: addDays(localParts(decideAt, tz(ctx)).date, 180),
      note: null,
    };
  }
  const status = n < 90 ? ('denied' as const) : ('more_info' as const);
  return { status, updated_at: decided_at, decided_at, valid_until: null, note: DECISION_NOTES[status] };
}

// ------------------------------------------------------------------------------------------------ VA

interface StoredVaAuthorization {
  id: string;
  patient_id: string;
  /** What the VA decided when it was first asked about: 70% approved, 15% pending, 15% expired. */
  bucket: 'approved' | 'pending' | 'expired';
  first_seen: string;
  approved_codes: string[];
  visits_allowed: number;
  /** Visits the VA had already counted before the mocks saw this authorization. */
  visits_before: number;
}

interface StoredVaRecord {
  id: string;
  authorization_id: string;
  appointment_id: string;
  procedures: string[];
  notes_document_id: string;
  received_at: string;
}

const VA_BASE_CODES = ['D0120', 'D0140', 'D0150', 'D0210', 'D0274', 'D1110', 'D1120', 'D2391', 'D7140'];
const VA_EXTRA_CODES = ['D2740', 'D3330', 'D4910', 'D2950', 'D0330', 'D5110'];

function vaAuthorizationFor(ctx: MockContext, patient: Patient): StoredVaAuthorization {
  const id = `vaauth_${patient.id}`;
  const kept = ctx.store.get<StoredVaAuthorization>('va_authorization', id);
  if (kept) return kept;
  const n = hash(ctx, 'va-bucket', patient.id) % 100;
  const first = hash(ctx, 'va-extra-a', patient.id) % VA_EXTRA_CODES.length;
  const second = hash(ctx, 'va-extra-b', patient.id) % VA_EXTRA_CODES.length;
  const created: StoredVaAuthorization = {
    id,
    patient_id: patient.id,
    bucket: n < 70 ? 'approved' : n < 85 ? 'pending' : 'expired',
    first_seen: nowIso(),
    approved_codes: [...new Set([...VA_BASE_CODES, VA_EXTRA_CODES[first] as string, VA_EXTRA_CODES[second] as string])].sort(),
    visits_allowed: 2 + (hash(ctx, 'va-visits', patient.id) % 5),
    visits_before: hash(ctx, 'va-used', patient.id) % 2,
  };
  ctx.store.put('va_authorization', id, created);
  return created;
}

function vaView(ctx: MockContext, stored: StoredVaAuthorization): VaAuthorization {
  const zone = tz(ctx);
  const today = localParts(now(), zone).date;
  const seen = new Date(stored.first_seen);
  const seenDate = localParts(seen, zone).date;
  let validFrom: string;
  let validUntil: string;
  let status: VaAuthorization['status'];
  if (stored.bucket === 'expired') {
    validUntil = addDays(seenDate, -10);
    validFrom = addDays(validUntil, -180);
    status = 'expired';
  } else {
    // A pending one is approved three business days after it was first seen, and is then valid for 180 days.
    validFrom = stored.bucket === 'approved' ? addDays(seenDate, -30) : localParts(addBusinessDays(seen, 3, zone), zone).date;
    validUntil = addDays(validFrom, 180);
    const approvedAt = stored.bucket === 'approved' ? 0 : addBusinessDays(seen, 3, zone).getTime();
    status = nowMs() < approvedAt ? 'pending' : today > validUntil ? 'expired' : 'approved';
  }
  const records = ctx.store.list<StoredVaRecord>('va_record').filter((r) => r.authorization_id === stored.id).length;
  return {
    id: stored.id,
    status,
    approved_codes: stored.approved_codes,
    visits_allowed: stored.visits_allowed,
    visits_used: stored.visits_before + records,
    valid_from: validFrom,
    valid_until: validUntil,
  };
}

// ------------------------------------------------------------------------------------------------ tools

type Args<N extends keyof typeof PAYER_PORTAL_TOOLS> = z.output<(typeof PAYER_PORTAL_TOOLS)[N]['input']>;

const handlers = {
  get_authorization_requirements: (args: Args<'get_authorization_requirements'>) => ({
    requirements: requirementsFor(args.payer, args.procedures),
  }),

  submit_authorization(args: Args<'submit_authorization'>, ctx: MockContext) {
    const patient = requirePatient(ctx, args.patient_id);
    if (patient.insurance?.plan_type !== 'ahcccs') throw new MockToolError('invalid_args', 'the patient is not on an AHCCCS plan');
    const needed = new Set<AuthorizationDocumentKind>();
    for (const r of requirementsFor(args.payer, args.procedures)) for (const kind of r.documents) needed.add(kind);
    if (needed.size === 0) throw new MockToolError('invalid_args', 'none of the procedures needs an authorization');

    for (const attached of args.documents) {
      const found = requireChartDocument(ctx, args.patient_id, attached.document_id);
      if (found.kind !== attached.kind) throw new MockToolError('invalid_args', 'a document is not of the kind it was sent as');
    }
    // The narrative is the submission's own text (its length is checked with the input), so only chart documents can be missing.
    const sent = new Set(args.documents.map((d) => d.kind));
    const missing = [...needed].filter((kind) => kind !== 'narrative' && !sent.has(kind));
    if (missing.length > 0) throw new MockToolError('invalid_args', `missing required document: ${missing.join(', ')}`);

    const id = sequenceId(ctx, 'authorization', 'auth');
    const stored: StoredAuthorization = {
      id,
      patient_id: args.patient_id,
      procedures: args.procedures,
      documents: args.documents,
      narrative: args.narrative,
      submitted_at: nowIso(),
    };
    ctx.store.put('authorization', id, stored);
    return { authorization_id: id, status: 'submitted' as const };
  },

  get_authorization_status(args: Args<'get_authorization_status'>, ctx: MockContext) {
    const auth = ctx.store.get<StoredAuthorization>('authorization', args.authorization_id);
    if (!auth) throw new MockToolError('not_found', 'authorization not found');
    return authorizationStatus(ctx, auth);
  },

  get_va_authorization(args: Args<'get_va_authorization'>, ctx: MockContext) {
    const patient = requirePatient(ctx, args.patient_id);
    if (patient.insurance?.plan_type !== 'va') return { authorization: null };
    return { authorization: vaView(ctx, vaAuthorizationFor(ctx, patient)) };
  },

  submit_va_treatment_record(args: Args<'submit_va_treatment_record'>, ctx: MockContext) {
    const stored = ctx.store.get<StoredVaAuthorization>('va_authorization', args.authorization_id);
    if (!stored) throw new MockToolError('not_found', 'authorization not found');
    const visit = ctx.store.get<Appointment>('appointment', args.appointment_id);
    if (!visit || visit.patient_id !== stored.patient_id) throw new MockToolError('not_found', 'appointment not found');
    requireChartDocument(ctx, stored.patient_id, args.notes_document_id);

    // A visit's record sent twice is one record, not two visits.
    const again = ctx.store.list<StoredVaRecord>('va_record').find((r) => r.authorization_id === stored.id && r.appointment_id === args.appointment_id);
    if (again) return { record_id: again.id, status: 'received' as const };

    const view = vaView(ctx, stored);
    if (view.status !== 'approved') throw new MockToolError('conflict', `the authorization is ${view.status}`);
    if (visit.status !== 'completed') throw new MockToolError('conflict', 'the visit is not completed');
    if (visit.date < view.valid_from || visit.date > view.valid_until) throw new MockToolError('conflict', 'the visit is outside the authorization dates');
    if (!args.procedures.every((code) => view.approved_codes.includes(code))) {
      throw new MockToolError('conflict', 'a procedure is not covered by the authorization');
    }
    if (view.visits_used >= view.visits_allowed) throw new MockToolError('conflict', 'the authorization has no visits left');

    const id = sequenceId(ctx, 'va_record', 'varec');
    const record: StoredVaRecord = {
      id,
      authorization_id: stored.id,
      appointment_id: args.appointment_id,
      procedures: args.procedures,
      notes_document_id: args.notes_document_id,
      received_at: nowIso(),
    };
    ctx.store.put('va_record', id, record);
    return { record_id: id, status: 'received' as const };
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof PAYER_PORTAL_TOOLS>(name: N): MockTool {
  const def = PAYER_PORTAL_TOOLS[name];
  const run = handlers[name] as (args: Args<N>, ctx: MockContext) => unknown;
  return {
    name,
    description: def.description,
    input: def.input,
    // The answer is held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

const TOOLS: readonly MockTool[] = (Object.keys(handlers) as (keyof typeof handlers)[]).map((name) => toMockTool(name));

export const payerModule: MockModule = {
  name: 'payer_portal',
  register(app, ctx) {
    mountMcpServer(app, ctx, { path: '/mcp/payer-portal', name: 'payer_portal', token: ctx.token('payer_portal'), tools: TOOLS });
  },
};
