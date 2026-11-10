import { z } from 'zod';
import {
  PMS_CHANGE_KINDS,
  PMS_TOOLS,
  type Appointment,
  type Balance,
  type IncompleteNote,
  type Operatory,
  type Patient,
  type PatientDocument,
  type PatientNote,
  type PmsToolName,
  type Practice,
  type Provider,
  type ScheduleBlock,
  type TreatmentPlan,
  type WaitlistEntry,
} from '../../integrations/contracts/pms.js';
import { now } from '../../lib/clock.js';
import { localParts } from '../../lib/time.js';
import type { MockContext } from '../app.js';
import { MockToolError, type MockTool } from '../mcp.js';
import { checkParticipation, fold } from './insurance.js';

// The read half of the PMS contract, served from the mocks store (kinds: practice, provider, operatory, block,
// patient, appointment, treatment_plan, balance [keyed by patient id], waitlist, document, incomplete_note; the write
// half adds patient_note, records_request, tombstone and idempotency). Errors carry a fixed phrase, never an id's
// owner or any patient detail.

type ReadToolName = {
  [N in PmsToolName]: (typeof PMS_TOOLS)[N]['kind'] extends 'read' ? N : never;
}[PmsToolName];
type Args<N extends PmsToolName> = z.output<(typeof PMS_TOOLS)[N]['input']>;
type Answer<N extends PmsToolName> = z.input<(typeof PMS_TOOLS)[N]['output']>;
type Handler<N extends PmsToolName> = (args: Args<N>, ctx: MockContext) => Answer<N>;

const cmp =(a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);
export const minutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clock = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Date and start, then id: the ids of generated history (`apt_h…`) do not sort with the window's (`appt_…`). */
const byTime = (a: Appointment, b: Appointment): number => cmp(a.date, b.date) || cmp(a.start, b.start) || cmp(a.id, b.id);

/**
 * Where a write leaves the patient of a record it is about to remove: the change log keeps the kind and id of a
 * delete, but the body is gone, so `list_changes` reads the owner from here.
 */
export const tombstoneId = (kind: string, id: string): string => `${kind}:${id}`;

export function requirePatient(ctx: MockContext, id: string): Patient {
  const patient = ctx.store.get<Patient>('patient', id);
  if (!patient) throw new MockToolError('not_found', 'patient not found');
  return patient;
}

export function requireProvider(ctx: MockContext, id: string | undefined): void {
  if (id !== undefined && ctx.store.get<Provider>('provider', id) === null) throw new MockToolError('not_found', 'provider not found');
}

// ------------------------------------------------------------------------------------------------ cursors

const Cursor = z.strictObject({ t: z.number().int(), i: z.string() });

const encodeCursor = (t: number, i: string): string => Buffer.from(JSON.stringify({ t, i })).toString('base64url');

function decodeCursor(text: string): { t: number; i: string } {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // not JSON: falls through to the same refusal
  }
  throw new MockToolError('invalid_args', 'cursor is not valid');
}

// ------------------------------------------------------------------------------------------------ free time

/** The practice's current minute of the day, rounded up so a slot never starts before now. */
export function practiceNow(ctx: MockContext): { date: string; minute: number } {
  const at = now();
  const parts = localParts(at, ctx.env.MOCKS_TIME_ZONE);
  const partial = at.getUTCSeconds() > 0 || at.getUTCMilliseconds() > 0;
  return { date: parts.date, minute: minutes(parts.time) + (partial ? 1 : 0) };
}

/** What is left of [start, end) after taking out the busy ranges. */
function gaps(start: number, end: number, busy: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  let at = start;
  for (const [from, to] of [...busy].sort((a, b) => a[0] - b[0])) {
    if (at >= end) break;
    if (from > at) out.push([at, Math.min(from, end)]);
    at = Math.max(at, to);
  }
  if (at < end) out.push([at, end]);
  return out;
}

// ------------------------------------------------------------------------------------------------ documents

const DOCUMENT_BODY: Record<PatientDocument['kind'], string> = {
  xray: 'Radiographs taken at the visit are stored with this record. No findings are summarised here.',
  perio_chart: 'Periodontal probing depths and bleeding points recorded at the visit.',
  consent: 'Consent form signed at the front desk and scanned into the chart.',
  treatment_plan: 'Printed summary of the proposed treatment, with fees and priorities.',
  insurance_card: 'Scan of the insurance card, front and back, as the patient last presented it.',
  referral_letter: 'Letter sent to another provider for care outside this practice.',
};

// ------------------------------------------------------------------------------------------------ handlers

const handlers: { [N in ReadToolName]: Handler<N> } = {
  get_practice(_args, ctx) {
    const practice = ctx.store.get<Practice>('practice', 'practice');
    if (!practice) throw new MockToolError('unavailable', 'the practice has not been seeded');
    return { practice };
  },

  find_patient(args, ctx) {
    const first = args.first_name === undefined ? null : fold(args.first_name);
    const last = args.last_name === undefined ? null : fold(args.last_name);
    const email = args.email === undefined ? null : fold(args.email);
    const matches = ctx.store
      .list<Patient>('patient')
      .filter(
        (p) =>
          (args.phone === undefined || p.phone === args.phone) &&
          (email === null || (p.email !== null && fold(p.email) === email)) &&
          (first === null || fold(p.first_name) === first) &&
          (last === null || fold(p.last_name) === last) &&
          (args.date_of_birth === undefined || p.date_of_birth === args.date_of_birth),
      )
      .slice(0, 10);
    return { matches };
  },

  get_patient: (args, ctx) => ({ patient: requirePatient(ctx, args.patient_id) }),

  get_patient_overview(args, ctx) {
    const patient = requirePatient(ctx, args.patient_id);
    const today = ctx.today();
    const visits = ctx.store.list<Appointment>('appointment').filter((a) => a.patient_id === patient.id);
    return {
      patient,
      upcoming: visits.filter((a) => a.date >= today && a.status !== 'cancelled').sort(byTime).slice(0, 10),
      recent: visits.filter((a) => a.date < today).sort((a, b) => byTime(b, a)).slice(0, 20),
      open_plans: ctx.store.list<TreatmentPlan>('treatment_plan').filter((p) => p.patient_id === patient.id && p.status === 'open'),
      balance: ctx.store.get<Balance>('balance', patient.id),
      waitlist: ctx.store.list<WaitlistEntry>('waitlist').filter((w) => w.patient_id === patient.id),
      documents_count: ctx.store.list<PatientDocument>('document').filter((d) => d.patient_id === patient.id).length,
    };
  },

  list_patients(args, ctx) {
    const since = args.updated_since === undefined ? null : Date.parse(args.updated_since);
    const after = args.cursor === undefined ? null : decodeCursor(args.cursor);
    const rows = ctx.store
      .list<Patient>('patient')
      .map((patient) => ({ patient, t: Date.parse(patient.updated_at) }))
      .filter((r) => (since === null || r.t >= since) && (after === null || r.t > after.t || (r.t === after.t && r.patient.id > after.i)))
      .sort((a, b) => a.t - b.t || cmp(a.patient.id, b.patient.id));
    const page = rows.slice(0, args.limit);
    const last = page[page.length - 1];
    // A cursor only when something is left: a page that ends exactly at the end has none.
    return { patients: page.map((r) => r.patient), next_cursor: rows.length > page.length && last ? encodeCursor(last.t, last.patient.id) : null };
  },

  list_appointments(args, ctx) {
    requireProvider(ctx, args.provider_id);
    if (args.patient_id !== undefined) requirePatient(ctx, args.patient_id);
    const appointments = ctx.store
      .list<Appointment>('appointment')
      .filter(
        (a) =>
          a.date >= args.from &&
          a.date <= args.to &&
          (args.provider_id === undefined || a.provider_id === args.provider_id) &&
          (args.patient_id === undefined || a.patient_id === args.patient_id) &&
          (args.statuses === undefined || args.statuses.includes(a.status)),
      )
      .sort(byTime);
    return { appointments };
  },

  list_schedule_blocks(args, ctx) {
    requireProvider(ctx, args.provider_id);
    const blocks = ctx.store
      .list<ScheduleBlock>('block')
      .filter((b) => b.date >= args.from && b.date <= args.to && (args.provider_id === undefined || b.provider_id === args.provider_id))
      .sort((a, b) => cmp(a.date, b.date) || cmp(a.start, b.start) || cmp(a.provider_id, b.provider_id) || cmp(a.id, b.id));
    return { blocks };
  },

  get_availability(args, ctx) {
    requireProvider(ctx, args.provider_id);
    const here = practiceNow(ctx);
    const live = new Map<string, Appointment[]>();
    for (const a of ctx.store.list<Appointment>('appointment')) {
      if (a.status === 'cancelled' || a.date < args.from || a.date > args.to) continue;
      live.set(a.date, [...(live.get(a.date) ?? []), a]);
    }
    const free = [];
    for (const block of ctx.store.list<ScheduleBlock>('block')) {
      if (block.kind === 'lunch' || block.date < args.from || block.date > args.to || block.date < here.date) continue;
      if (args.provider_id !== undefined && block.provider_id !== args.provider_id) continue;
      if (args.block_kinds !== undefined && !args.block_kinds.includes(block.kind)) continue;
      // A visit takes its provider and its room; time that has passed is as good as taken.
      const busy: [number, number][] = (live.get(block.date) ?? [])
        .filter((a) => a.provider_id === block.provider_id || a.operatory_id === block.operatory_id)
        .map((a) => [minutes(a.start), minutes(a.end)]);
      if (block.date === here.date) busy.push([0, here.minute]);
      for (const [from, to] of gaps(minutes(block.start), minutes(block.end), busy)) {
        if (to - from < args.min_minutes) continue;
        free.push({
          provider_id: block.provider_id,
          operatory_id: block.operatory_id,
          block_id: block.id,
          block_kind: block.kind,
          hold_until: block.hold_until,
          date: block.date,
          start: clock(from),
          end: clock(to),
        });
      }
    }
    free.sort((a, b) => cmp(a.date, b.date) || cmp(a.start, b.start) || cmp(a.provider_id, b.provider_id) || cmp(a.block_id, b.block_id));
    return { free };
  },

  list_treatment_plans(args, ctx) {
    if (args.patient_id !== undefined) requirePatient(ctx, args.patient_id);
    return {
      plans: ctx.store
        .list<TreatmentPlan>('treatment_plan')
        .filter((p) => (args.patient_id === undefined || p.patient_id === args.patient_id) && (args.status === undefined || p.status === args.status)),
    };
  },

  list_balances: (args, ctx) => ({
    balances: ctx.store.list<Balance>('balance').filter((b) => args.min_total_cents === undefined || b.total_cents >= args.min_total_cents),
  }),

  list_providers: (_args, ctx) => ({ providers: ctx.store.list<Provider>('provider') }),

  list_operatories: (_args, ctx) => ({ operatories: ctx.store.list<Operatory>('operatory') }),

  list_waitlist(args, ctx) {
    requireProvider(ctx, args.provider_id);
    const entries = ctx.store
      .list<WaitlistEntry>('waitlist')
      .filter(
        (w) =>
          (args.provider_id === undefined || w.provider_id === args.provider_id) &&
          (args.appointment_type === undefined || w.appointment_type === args.appointment_type),
      )
      .sort((a, b) => cmp(a.created_at, b.created_at) || cmp(a.id, b.id));
    return { entries };
  },

  list_documents(args, ctx) {
    requirePatient(ctx, args.patient_id);
    return { documents: ctx.store.list<PatientDocument>('document').filter((d) => d.patient_id === args.patient_id) };
  },

  get_document(args, ctx) {
    const document = ctx.store.get<PatientDocument>('document', args.document_id);
    if (!document) throw new MockToolError('not_found', 'document not found');
    return { document, text: `${document.title}. ${DOCUMENT_BODY[document.kind]} Fictional demo record, filed ${document.created_on}.` };
  },

  list_incomplete_notes(args, ctx) {
    requireProvider(ctx, args.provider_id);
    const notes = ctx.store
      .list<IncompleteNote>('incomplete_note')
      .filter((n) => (args.provider_id === undefined || n.provider_id === args.provider_id) && (args.before === undefined || n.date < args.before))
      .sort((a, b) => cmp(a.date, b.date) || cmp(a.id, b.id));
    return { notes };
  },

  check_insurance_participation: (args) => checkParticipation(args.carrier, args.plan_type),

  list_patient_notes(args, ctx) {
    requirePatient(ctx, args.patient_id);
    // Newest first. Ids are numbered in the order the notes were written, so they settle notes made in one minute.
    const notes = ctx.store
      .list<PatientNote>('patient_note')
      .filter((n) => n.patient_id === args.patient_id)
      .sort((a, b) => cmp(b.created_at, a.created_at) || cmp(b.id, a.id));
    return { notes };
  },

  list_changes(args, ctx) {
    const log = ctx.store.changesSince(0);
    const kinds = new Set<string>(args.kinds ?? PMS_CHANGE_KINDS);
    const listed = [];
    for (const c of log) {
      if (c.seq <= args.since || !kinds.has(c.kind)) continue;
      listed.push(c);
      if (listed.length === args.limit) break;
    }
    return {
      // The log also holds the practice-level kinds (providers, blocks…) the contract does not list.
      changes: listed.map((c) => ({ seq: c.seq, kind: c.kind as (typeof PMS_CHANGE_KINDS)[number], id: c.id, op: c.op, at: c.at, patient_id: ownerOf(ctx, c) })),
      last_seq: log[log.length - 1]?.seq ?? 0,
    };
  },

  get_appointments(args, ctx) {
    const appointments: Appointment[] = [];
    const missing: string[] = [];
    for (const id of new Set(args.ids)) {
      const found = ctx.store.get<Appointment>('appointment', id);
      if (found) appointments.push(found);
      else missing.push(id);
    }
    return { appointments, missing };
  },
};

/**
 * The patient a change belongs to. A removed record's body is gone from the store, so only a patient or a balance
 * (keyed by patient id), or a record whose remover left a tombstone, can still name its patient then. That holds for
 * the record's earlier creates and updates as well as for its delete.
 */
function ownerOf(ctx: MockContext, change: { kind: string; id: string; op: string }): string | null {
  if (change.kind === 'patient' || change.kind === 'balance') return change.id;
  const stored = ctx.store.get<{ patient_id?: string }>(change.kind, change.id);
  if (stored) return stored.patient_id ?? null;
  return ctx.store.get<{ patient_id: string }>('tombstone', tombstoneId(change.kind, change.id))?.patient_id ?? null;
}

function toMockTool<N extends ReadToolName>(name: N): MockTool {
  const def = PMS_TOOLS[name];
  const run = handlers[name] as Handler<N>;
  return {
    name,
    description: def.description,
    input: def.input,
    // The answer is held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

export const READ_TOOLS: readonly MockTool[] = (Object.keys(handlers) as ReadToolName[]).map((name) => toMockTool(name));
