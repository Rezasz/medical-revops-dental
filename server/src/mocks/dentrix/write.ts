import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  PMS_TOOLS,
  type Appointment,
  type IncompleteNote,
  type Patient,
  type PatientDocument,
  type PatientNote,
  type PmsToolName,
  type RecordsRequest,
  type ScheduleBlock,
  type WaitlistEntry,
} from '../../integrations/contracts/pms.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext } from '../app.js';
import { MockToolError, type MockTool } from '../mcp.js';
import { fold } from './insurance.js';
import { createPaymentLink } from './pay.js';
import { minutes, practiceNow, requirePatient, requireProvider, tombstoneId } from './read.js';

// The write half of the PMS contract. The mock enforces what Dentrix itself would (the time sits inside one of the
// provider's blocks, nothing overlaps, the patient exists and is active, the time is not past) and nothing more:
// which visit type may use which block, emergency holds and slot sizes are the app's rules.
//
// Every write runs in one store transaction, so a refused call leaves nothing behind (not even an id from the
// counters). Errors carry a fixed phrase, never an id's owner or any patient detail.

type WriteToolName = {
  [N in PmsToolName]: (typeof PMS_TOOLS)[N]['kind'] extends 'write' ? N : never;
}[PmsToolName];
type Args<N extends PmsToolName> = z.output<(typeof PMS_TOOLS)[N]['input']>;
type Answer<N extends PmsToolName> = z.input<(typeof PMS_TOOLS)[N]['output']>;
type Handler<N extends PmsToolName> = (args: Args<N>, ctx: MockContext) => Answer<N>;

// ------------------------------------------------------------------------------------------------ helpers

/**
 * The next id of a kind: `<prefix>00001`, `<prefix>00002`… from a counter in the store (so it survives a restart and is
 * cleared with a reset). The prefixes differ from the generated ids' (`appt_0001`), so the two never meet.
 */
function nextId(ctx: MockContext, prefix: string): string {
  const n = (ctx.store.get<{ n: number }>('counter', prefix)?.n ?? 0) + 1;
  ctx.store.put('counter', prefix, { n });
  return `${prefix}${String(n).padStart(5, '0')}`;
}

function requireActivePatient(ctx: MockContext, id: string): Patient {
  const patient = requirePatient(ctx, id);
  if (patient.status !== 'active') throw new MockToolError('conflict', 'patient is inactive');
  return patient;
}

interface Slot {
  provider_id: string;
  operatory_id: string;
  date: string;
  start: string;
  end: string;
}

/**
 * A visit's time under Dentrix's own rules. `ignoring` is the visit being moved, which may overlap its old self.
 * Malformed or past times are `invalid_args`; a time Dentrix has no room for is `conflict`.
 */
function checkSlot(ctx: MockContext, slot: Slot, ignoring?: string): void {
  if (minutes(slot.end) <= minutes(slot.start)) throw new MockToolError('invalid_args', 'end must be after start');
  const here = practiceNow(ctx);
  if (slot.date < here.date || (slot.date === here.date && minutes(slot.start) < here.minute)) throw new MockToolError('invalid_args', 'the time has passed');
  requireProvider(ctx, slot.provider_id);
  if (ctx.store.get('operatory', slot.operatory_id) === null) throw new MockToolError('not_found', 'operatory not found');

  // One block of the provider, wholly: two touching blocks do not join, and lunch is a block of its own kind.
  const inside = ctx.store
    .list<ScheduleBlock>('block')
    .some(
      (b) =>
        b.provider_id === slot.provider_id &&
        b.date === slot.date &&
        b.kind !== 'lunch' &&
        minutes(b.start) <= minutes(slot.start) &&
        minutes(slot.end) <= minutes(b.end),
    );
  if (!inside) throw new MockToolError('conflict', 'the time is not inside one of the provider\'s blocks');

  // A visit takes its provider and its room, whoever else is in them.
  const clash = ctx.store
    .list<Appointment>('appointment')
    .some(
      (a) =>
        a.date === slot.date &&
        a.status !== 'cancelled' &&
        a.id !== ignoring &&
        (a.provider_id === slot.provider_id || a.operatory_id === slot.operatory_id) &&
        minutes(a.start) < minutes(slot.end) &&
        minutes(a.end) > minutes(slot.start),
    );
  if (clash) throw new MockToolError('conflict', 'the time overlaps another visit');
}

function requireAppointment(ctx: MockContext, id: string): Appointment {
  const found = ctx.store.get<Appointment>('appointment', id);
  if (!found) throw new MockToolError('not_found', 'appointment not found');
  return found;
}

/**
 * Removes a record and logs the delete. The change log keeps only a delete's kind and id, so the patient the record
 * belonged to is left in a tombstone for `list_changes` to read. Call it inside a store transaction.
 */
export function removeWithTombstone(ctx: MockContext, kind: string, id: string, patientId: string): void {
  ctx.store.put('tombstone', tombstoneId(kind, id), { patient_id: patientId });
  ctx.store.remove(kind, id);
}

/** Rewrites a patient with its `updated_at` moved on, as every patient write does. */
function savePatient(ctx: MockContext, patient: Patient): Patient {
  const saved: Patient = { ...patient, updated_at: nowIso() };
  ctx.store.put('patient', saved.id, saved);
  return saved;
}

// ------------------------------------------------------------------------------------------------ handlers

const handlers: { [N in WriteToolName]: Handler<N> } = {
  book_appointment(args, ctx) {
    requireActivePatient(ctx, args.patient_id);
    checkSlot(ctx, args);
    const at = nowIso();
    const appointment: Appointment = {
      id: nextId(ctx, 'appt_n'),
      patient_id: args.patient_id,
      provider_id: args.provider_id,
      operatory_id: args.operatory_id,
      date: args.date,
      start: args.start,
      end: args.end,
      type: args.type,
      procedures: args.procedures ?? [],
      status: 'scheduled',
      booked_by: args.booked_by,
      note: args.note ?? null,
      created_at: at,
      updated_at: at,
    };
    ctx.store.put('appointment', appointment.id, appointment);
    return { appointment };
  },

  reschedule_appointment(args, ctx) {
    const current = requireAppointment(ctx, args.appointment_id);
    if (current.status !== 'scheduled' && current.status !== 'confirmed') throw new MockToolError('conflict', 'the visit cannot be moved');
    requireActivePatient(ctx, current.patient_id);
    const slot: Slot = {
      provider_id: args.provider_id ?? current.provider_id,
      operatory_id: args.operatory_id ?? current.operatory_id,
      date: args.date,
      start: args.start,
      end: args.end,
    };
    checkSlot(ctx, slot, current.id);
    const moved: Appointment = { ...current, ...slot, status: 'scheduled', updated_at: nowIso() };
    ctx.store.put('appointment', moved.id, moved);
    return { appointment: moved };
  },

  confirm_appointment(args, ctx) {
    const current = requireAppointment(ctx, args.appointment_id);
    if (current.status === 'confirmed') return { appointment: current };
    if (current.status !== 'scheduled') throw new MockToolError('conflict', 'the visit cannot be confirmed');
    const confirmed: Appointment = { ...current, status: 'confirmed', updated_at: nowIso() };
    ctx.store.put('appointment', confirmed.id, confirmed);
    return { appointment: confirmed };
  },

  cancel_appointment(args, ctx) {
    const current = requireAppointment(ctx, args.appointment_id);
    if (current.status === 'cancelled') return { appointment: current };
    if (current.status !== 'scheduled' && current.status !== 'confirmed') throw new MockToolError('conflict', 'the visit cannot be cancelled');
    // The contract's Appointment has no field for the reason, so only the note is kept.
    const cancelled: Appointment = { ...current, status: 'cancelled', note: args.note ?? current.note, updated_at: nowIso() };
    ctx.store.put('appointment', cancelled.id, cancelled);
    return { appointment: cancelled };
  },

  add_to_waitlist(args, ctx) {
    requireActivePatient(ctx, args.patient_id);
    requireProvider(ctx, args.provider_id);
    if (args.preferred_from !== undefined && args.preferred_to !== undefined && minutes(args.preferred_to) <= minutes(args.preferred_from)) {
      throw new MockToolError('invalid_args', 'preferred_to must be after preferred_from');
    }
    const entry: WaitlistEntry = {
      id: nextId(ctx, 'wl_n'),
      patient_id: args.patient_id,
      appointment_type: args.appointment_type,
      provider_id: args.provider_id ?? null,
      preferred_days: args.preferred_days ?? [],
      preferred_from: args.preferred_from ?? null,
      preferred_to: args.preferred_to ?? null,
      emergency: args.emergency ?? false,
      created_at: nowIso(),
      note: args.note ?? null,
    };
    ctx.store.put('waitlist', entry.id, entry);
    return { entry };
  },

  remove_from_waitlist(args, ctx) {
    const entry = ctx.store.get<WaitlistEntry>('waitlist', args.entry_id);
    if (!entry) throw new MockToolError('not_found', 'waitlist entry not found');
    removeWithTombstone(ctx, 'waitlist', entry.id, entry.patient_id);
    return { removed: true };
  },

  register_new_patient(args, ctx) {
    const [first, last] = [fold(args.first_name), fold(args.last_name)];
    const existing = ctx.store
      .list<Patient>('patient')
      .find((p) => fold(p.first_name) === first && fold(p.last_name) === last && p.date_of_birth === args.date_of_birth);
    if (existing) return { patient: existing, created: false };
    if (args.date_of_birth > ctx.today()) throw new MockToolError('invalid_args', 'date_of_birth is in the future');

    const phone = args.phone ?? null;
    const email = args.email ?? null;
    const at = nowIso();
    const patient: Patient = {
      id: nextId(ctx, 'pat_n'),
      first_name: args.first_name,
      last_name: args.last_name,
      date_of_birth: args.date_of_birth,
      phone,
      email,
      household_id: null,
      preferred_channel: args.preferred_channel ?? (phone !== null ? 'sms' : email !== null ? 'email' : 'phone'),
      preferred_language: args.preferred_language ?? 'en',
      // A channel is open when there is an address on it; the patient opts out later.
      contact_prefs: { sms: phone !== null, email: email !== null, phone: phone !== null },
      insurance: args.insurance ?? null,
      recall_type: null,
      recall_due: null,
      last_visit: null,
      medical_alert: false,
      status: 'active',
      created_at: at,
      updated_at: at,
    };
    ctx.store.put('patient', patient.id, patient);
    return { patient, created: true };
  },

  update_patient(args, ctx) {
    const patient = requirePatient(ctx, args.patient_id);
    const changes = Object.fromEntries(Object.entries(args.changes).filter(([, v]) => v !== undefined));
    if (Object.keys(changes).length === 0) throw new MockToolError('invalid_args', 'changes must name a field');
    return { patient: savePatient(ctx, { ...patient, ...changes }) };
  },

  set_contact_preference(args, ctx) {
    const patient = requirePatient(ctx, args.patient_id);
    return { patient: savePatient(ctx, { ...patient, contact_prefs: { ...patient.contact_prefs, [args.channel]: args.allowed } }) };
  },

  add_patient_note(args, ctx) {
    requirePatient(ctx, args.patient_id);
    const note: PatientNote = {
      id: nextId(ctx, 'pn_n'),
      patient_id: args.patient_id,
      created_at: nowIso(),
      author: args.author,
      category: args.category,
      text: args.text,
    };
    ctx.store.put('patient_note', note.id, note);
    return { note };
  },

  create_records_request(args, ctx) {
    requirePatient(ctx, args.patient_id);
    if (args.document_ids !== 'all') {
      for (const id of args.document_ids) {
        // Another patient's document is as good as unknown: a request never reaches across charts.
        if (ctx.store.get<PatientDocument>('document', id)?.patient_id !== args.patient_id) throw new MockToolError('not_found', 'document not found');
      }
    }
    // The contract's RecordsRequest has no field for the note, so it is accepted and not kept.
    const request: RecordsRequest = {
      id: nextId(ctx, 'rr_n'),
      patient_id: args.patient_id,
      recipient: args.recipient,
      document_ids: args.document_ids,
      status: 'pending',
      created_at: nowIso(),
    };
    ctx.store.put('records_request', request.id, request);
    return { request };
  },

  // Dentrix Pay (demo): a link to the pay page. The idempotency key gives a retry of the same step its link back.
  create_payment_link: (args, ctx) => ({ link: createPaymentLink(ctx, args.patient_id) }),
};

// ------------------------------------------------------------------------------------------------ idempotency

/** Object keys in sorted order at every level, so equal arguments always print the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const body = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${body.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

interface Remembered {
  /**
   * A hash of the tool name and arguments, so a replay with other arguments is caught without keeping a second copy of
   * them. The first answer is kept whole in `result`, and an answer can carry a note's text.
   */
  fingerprint: string;
  result: unknown;
}

function toMockTool<N extends WriteToolName>(name: N): MockTool {
  const def = PMS_TOOLS[name];
  const run = handlers[name] as Handler<N>;
  return {
    name,
    description: def.description,
    input: def.input,
    handler(raw, ctx) {
      const parsed = def.input.parse(raw) as Args<N> & { idempotency_key: string };
      const { idempotency_key: key, ...rest } = parsed;
      const fingerprint = createHash('sha256').update(`${name}\n${canonical(rest)}`).digest('hex');
      const seen = ctx.store.get<Remembered>('idempotency', key);
      if (seen) {
        if (seen.fingerprint !== fingerprint) throw new MockToolError('conflict', 'idempotency_key was used for another call');
        return seen.result; // the first answer, whatever has happened since; nothing is written
      }
      // All or nothing: a refusal rolls back the write, the counters and the key.
      return ctx.store.transaction(() => {
        // The answer is held to the contract's own output schema, so the mock cannot drift from what the app parses.
        const result = def.output.parse(run(parsed, ctx));
        ctx.store.put<Remembered>('idempotency', key, { fingerprint, result });
        return result;
      });
    },
  };
}

/**
 * Staff signing a clinical note in Dentrix (the simulator's Sign button; the app never does this): the note leaves
 * `list_incomplete_notes` and `list_changes` reports the delete with its patient. An unknown or already signed note is
 * `not_found` and changes nothing.
 */
export function signIncompleteNote(ctx: MockContext, id: string): void {
  ctx.store.transaction(() => {
    const note = ctx.store.get<IncompleteNote>('incomplete_note', id);
    if (!note) throw new MockToolError('not_found', 'note not found');
    removeWithTombstone(ctx, 'incomplete_note', id, note.patient_id);
  });
}

export const WRITE_TOOLS: readonly MockTool[] = (Object.keys(handlers) as WriteToolName[]).map((name) => toMockTool(name));
