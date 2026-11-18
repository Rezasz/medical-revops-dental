// Practice-system actions (spec §6.6): the app's wrappers around the `pms` connector's tools. Each works on the
// conversation's own linked patient (the model never passes a patient id), checks everything before it writes, and
// answers only what the model may see. Scheduling never takes a raw time: find_slots hands out signed slot ids, and
// book_slot / reschedule_visit verify the id, re-read Dentrix's free time and require isSlotAllowed before writing
// with an idempotency key derived from the id, then confirm the visit with get_appointments before saying "booked".

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { freeWithoutHolds } from '../booking/holds.js';
import type { ConnectorErrorCode, ConnectorResult, RoleClient } from '../connectors/client.js';
import { PRACTICE_TIME_ZONE, type ActionErrorCode, type ActionResult } from '../contracts.js';
import { addEvent, addNote, updateConversation } from '../conversations/core.js';
import { fold } from '../crm/queries.js';
import { getCrmPatient } from '../crm/read.js';
import { refreshPatient } from '../crm/sync.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { AppointmentType, LocalDate, LocalTime, type Appointment, type Provider } from '../integrations/contracts/pms.js';
import { realNowMs } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { findSlotsFor } from '../scheduling/service.js';
import { isSlotAllowed } from '../scheduling/slots.js';
import type { ActionContext, ActionDef } from './catalog.js';
import { ALLOW, eventsOnDay, phoneThreadIds, recordsConfirmed } from './identity.js';
import { overviewForModel } from './overview.js';
import { signSlot, SLOT_TTL_MS, slotKey, slotLabel, verifySlot, type SignedSlot } from './slots.js';
import { cancelReasonNote, fail, invalid, invalidSlotId, NOT_BOOKABLE, notOffered } from './texts.js';

type Pms = RoleClient<'pms'>;
// The answer's shape is each action's own; the catalog reads it as unknown.
const action = <I extends z.ZodObject>(def: ActionDef<I>): ActionDef<I> => def;

const Id = z.string().min(1).max(64);
const SlotId = z.string().min(1).max(1024);
const Name = z.string().trim().min(1).max(100);
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
/** FD-28's preference: soft, it ranks and never filters. */
const Prefer = z.strictObject({ days: z.array(z.enum(WEEKDAYS)).max(7).optional(), from: LocalTime.optional(), to: LocalTime.optional() });
/** find_slots looks at most this far: Dentrix's get_availability answers at most 14 days apart. */
export const MAX_SPAN_DAYS = 14;
const MAX_OFFERS = 3;
const LIVE: ReadonlySet<Appointment['status']> = new Set(['scheduled', 'confirmed']);
const ASSISTANT = { kind: 'assistant' } as const;

// ───────────── shared ─────────────

/** A connector's failure as the model reads it; no connector at all (`no_pms`) is unavailable. */
export function actionErrorOf(code: ConnectorErrorCode | 'no_pms'): ActionErrorCode {
  switch (code) {
    case 'not_found':
      return 'not_found';
    case 'invalid_args':
      return 'invalid';
    case 'conflict':
      return 'conflict';
    case 'not_allowed':
      return 'not_allowed';
    default:
      return 'unavailable';
  }
}

const failed = (code: ConnectorErrorCode | 'no_pms'): ActionResult<never> => fail(actionErrorOf(code));

/**
 * `slot:book:` or `slot:move:<appointment id>:`, then the first 32 hex of the id's SHA-256: one slot id books (or moves
 * that visit) once, however often a turn is retried. The operation is in the key, so a time a cancel freed can still
 * take a visit moved there by the same offered id.
 */
export function slotIdempotencyKey(slotId: string, op: 'book' | { move: string }): string {
  const hash = createHash('sha256').update(slotId).digest('hex').slice(0, 32);
  return op === 'book' ? `slot:book:${hash}` : `slot:move:${op.move}:${hash}`;
}

/** A key for a write that has no slot: the same request on the same practice day writes once. */
const keyOf = (kind: string, ...parts: (string | number | null | undefined)[]): string =>
  `${kind}:${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)}`;

type Ready = { pms: Pms; patientId: string };

/** The connector and the linked patient, or the answer to give without them. */
function ready(ctx: ActionContext): Ready | ActionResult<never> {
  const patientId = ctx.conversation.patient_id;
  if (patientId === null) return fail('identity_required');
  const pms = ctx.deps.connectors.forRole('pms');
  if (!pms) return failed('no_pms');
  return { pms, patientId };
}
const isReady = (r: Ready | ActionResult<never>): r is Ready => 'pms' in r;

/** The turn's language when the assistant's turn sets one, so one reply never mixes two; else the patient's preference. */
const langOf = (ctx: ActionContext, patientId: string | null): 'en' | 'es' =>
  ctx.lang ?? (patientId !== null && getCrmPatient(ctx.deps.db, patientId)?.preferred_language === 'es' ? 'es' : 'en');

const namesOf = (providers: Provider[]): Record<string, string> => Object.fromEntries(providers.map((p) => [p.id, p.name]));
const nameIn = (names: Record<string, string>, id: string): string => (Object.hasOwn(names, id) ? (names[id] ?? '') : '');
const today = (ctx: ActionContext): string => localParts(ctx.now, PRACTICE_TIME_ZONE).date;
const key = (ctx: ActionContext): Buffer => slotKey(parseSettingsKey(ctx.deps.env.SETTINGS_KEY));

/** After a write: the mirror (and FD-31's cancellation fill) sees it now, not at the next sync. */
async function refresh(ctx: ActionContext, patientId: string): Promise<void> {
  try {
    await refreshPatient(ctx.deps, patientId, ctx.signal, { force: true });
  } catch (err) {
    // noqa: BLE001 — the write already happened; a refresh that fails waits for the next sync. Class only.
    ctx.deps.log.warn({ action: 'refresh', err_class: err instanceof Error ? err.name : typeof err }, 'action refresh failed');
  }
}

/** The visit, when it is the linked patient's; another patient's visit and an unknown id read the same. */
async function ownVisit(ctx: ActionContext, r: Ready, appointmentId: string): Promise<{ visit: Appointment } | ActionResult<never>> {
  const found = await r.pms.call('get_appointments', { ids: [appointmentId] }, ctx.signal);
  if (!found.ok) return failed(found.code);
  const visit = found.value.appointments.find((a) => a.id === appointmentId);
  if (!visit || visit.patient_id !== r.patientId) return fail('not_found');
  return { visit };
}

async function providerList(ctx: ActionContext, pms: Pms): Promise<{ providers: Provider[] } | ActionResult<never>> {
  const listed = await pms.call('list_providers', {}, ctx.signal);
  return listed.ok ? { providers: listed.value.providers } : failed(listed.code);
}

/**
 * Whether the slot is still one findSlots could offer for the type: Dentrix's free time for that date and provider
 * read fresh, open online holds taken out (FD-69's F3), against the practice's rules, hours and clock now.
 */
async function stillAllowed(ctx: ActionContext, pms: Pms, s: SignedSlot, type: AppointmentType): Promise<{ allowed: boolean; providers: Provider[] } | ActionResult<never>> {
  const rules = getSchedulingRules(ctx.deps.db, ctx.deps.log);
  const rule = rules.types.find((t) => t.type === type);
  const [free, providers] = await Promise.all([
    freeWithoutHolds(ctx.deps, { from: s.date, to: s.date, provider_id: s.provider_id, min_minutes: rule?.minutes ?? 15 }, ctx.signal),
    pms.call('list_providers', {}, ctx.signal),
  ]);
  if (!free.ok) return failed(free.code);
  if (!providers.ok) return failed(providers.code);
  const allowed = isSlotAllowed(free.value.free, s, type, { rules, profile: getPracticeProfile(ctx.deps.db, ctx.deps.log), providers: providers.value.providers, now: ctx.now });
  return { allowed, providers: providers.value.providers };
}

/**
 * A write Dentrix refused with `conflict` is a taken time only when a fresh re-read says so (PM consult 48, item 3a).
 * Taken now, or the patient's own visit there (a retried turn): conflict, as before. Still free: the refusal was about
 * the patient (an inactive record), so not_allowed with NOT_BOOKABLE, and the model never says a time was taken.
 */
async function refusedWrite(ctx: ActionContext, r: Ready, s: SignedSlot, alreadyThere: (s: SignedSlot) => Promise<boolean | ActionResult<never>>): Promise<ActionResult<never>> {
  const check = await stillAllowed(ctx, r.pms, s, s.type);
  if (isResult(check)) return check;
  if (!check.allowed) return fail('conflict');
  const there = await alreadyThere(s);
  if (isResult(there)) return there;
  return there ? fail('conflict') : { ok: false, error: 'not_allowed', hint: NOT_BOOKABLE };
}

const at = (a: Pick<Appointment, 'date' | 'start' | 'end' | 'provider_id'>, s: SignedSlot): boolean =>
  a.date === s.date && a.start === s.start && a.end === s.end && a.provider_id === s.provider_id;

/** The patient's own live visit at the slot's time: what a retried booking finds, since its own visit holds the time. */
async function ownAt(ctx: ActionContext, r: Ready, s: SignedSlot): Promise<Appointment | null | ActionResult<never>> {
  const listed = await r.pms.call('list_appointments', { from: s.date, to: s.date, patient_id: r.patientId, statuses: ['scheduled', 'confirmed'] }, ctx.signal);
  if (!listed.ok) return failed(listed.code);
  return listed.value.appointments.find((a) => at(a, s)) ?? null;
}

/**
 * Dentrix answers a replayed key with its first answer whatever happened since, so a visit is reported booked only
 * when it is live, the patient's, and at the slot now.
 */
async function confirmedAt(ctx: ActionContext, r: Ready, appointmentId: string, s: SignedSlot): Promise<boolean | ActionResult<never>> {
  const found = await r.pms.call('get_appointments', { ids: [appointmentId] }, ctx.signal);
  if (!found.ok) return failed(found.code);
  const visit = found.value.appointments.find((a) => a.id === appointmentId);
  return visit !== undefined && visit.patient_id === r.patientId && LIVE.has(visit.status) && at(visit, s);
}

/** One `visit_booked` event per booked visit (a retried booking writes none), with ids and keys only. */
function visitBooked(ctx: ActionContext, appointmentId: string, rescheduled: boolean): void {
  const { db } = ctx.deps;
  db.transaction(() => {
    if (!rescheduled) {
      const seen = db
        .prepare(
          "SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked' AND json_extract(detail, '$.appointment_id') = ? AND json_extract(detail, '$.rescheduled') = 0",
        )
        .get(ctx.conversation.id, appointmentId);
      if (seen) return;
    }
    addEvent(db, ctx.conversation.id, 'visit_booked', { appointment_id: appointmentId, rescheduled, via: ctx.via }, ctx.actor);
  }).immediate();
}

const isResult = (v: unknown): v is ActionResult<never> => typeof v === 'object' && v !== null && 'ok' in v && (v as { ok: unknown }).ok === false;

// ───────────── the actions ─────────────

export const CHECK_INSURANCE_PARTICIPATION = action({
  name: 'check_insurance_participation',
  kind: 'read',
  description: 'Whether the practice is in network with an insurance carrier (and, if given, a plan type). Say only yes or no.',
  input: z.strictObject({ carrier: z.string().trim().min(1).max(200), plan_type: z.enum(['ppo', 'hmo', 'ahcccs', 'va']).optional() }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    const pms = ctx.deps.connectors.forRole('pms');
    if (!pms) return failed('no_pms');
    const answer = await pms.call('check_insurance_participation', input, ctx.signal);
    if (!answer.ok) return failed(answer.code);
    return { ok: true, value: { in_network: answer.value.in_network, plan_types: answer.value.plan_types } };
  },
});

export const FIND_SLOTS = action({
  name: 'find_slots',
  kind: 'read',
  description:
    'Up to three open times for a visit type, each with a label to read out and a slot_id to book with. Dates are YYYY-MM-DD, at most 14 days apart (default the next 14); prefer ranks by weekday and time; pass slot ids the patient declined in exclude_slot_ids.',
  input: z.strictObject({
    type: AppointmentType,
    from: LocalDate.optional(),
    to: LocalDate.optional(),
    prefer: Prefer.optional(),
    exclude_slot_ids: z.array(SlotId).max(30).optional(),
  }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    // D2 (PM consult 48): a verified patient the mirror holds inactive is a record Dentrix will not book, so no time is
    // offered. Any other tier may be a new patient, and is offered times as before.
    if (ctx.conversation.identity === 'verified' && ctx.conversation.patient_id !== null && getCrmPatient(ctx.deps.db, ctx.conversation.patient_id)?.status === 'inactive') {
      return { ok: false, error: 'not_allowed', hint: NOT_BOOKABLE };
    }
    const from = input.from ?? today(ctx);
    const to = input.to ?? addDays(from, MAX_SPAN_DAYS - 1);
    const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (span < 0 || span > MAX_SPAN_DAYS) {
      // FD-159: name the rule, or the model guesses another range and spends its last tool round on it.
      const refused = invalid(['from', 'to']);
      return refused.ok ? refused : { ...refused, hint: `${refused.hint} Pass to on or after from, at most ${MAX_SPAN_DAYS} days apart; search the next ${MAX_SPAN_DAYS} days in another call.` };
    }
    const pms = ctx.deps.connectors.forRole('pms');
    if (!pms) return failed('no_pms');
    const signing = key(ctx);
    const realNow = realNowMs();
    const exclude = (input.exclude_slot_ids ?? [])
      .map((id) => verifySlot(signing, id, ctx.conversation.id, realNow))
      .filter((s): s is SignedSlot => s !== null && s.type === input.type)
      .map((s) => ({ date: s.date, start: s.start }));
    const [found, providers] = await Promise.all([
      findSlotsFor(ctx.deps, { type: input.type, from, to, ...(input.prefer ? { prefer: input.prefer } : {}), exclude }, ctx.signal),
      providerList(ctx, pms),
    ]);
    if (!found.ok) return failed(found.code);
    if (isResult(providers)) return providers;
    const names = namesOf(providers.providers);
    const lang = langOf(ctx, ctx.conversation.patient_id);
    const options = found.slots.slice(0, MAX_OFFERS).map((s) => ({
      slot_id: signSlot(signing, {
        v: 1,
        conversation_id: ctx.conversation.id,
        type: input.type,
        date: s.date,
        start: s.start,
        end: s.end,
        provider_id: s.provider_id,
        operatory_id: s.operatory_id,
        block_id: s.block_id,
        expires_ms: realNow + SLOT_TTL_MS,
      }),
      label: slotLabel(s, nameIn(names, s.provider_id), lang),
    }));
    return { ok: true, value: { options } };
  },
});

/**
 * Takes the number's one registration of the practice day, on any phone channel, or answers false when it is gone.
 * Whether a name and date of birth are on file is itself an answer, so a number gets one a day; it is counted before
 * Dentrix is asked, in one transaction, so two at once are one. A dry run checks and takes nothing.
 */
function takeRegistration(ctx: ActionContext, phone: string): boolean {
  const { db } = ctx.deps;
  return db
    .transaction(() => {
      if (eventsOnDay(db, phoneThreadIds(db, phone), 'registration_check', today(ctx)).length > 0) return false;
      // No name or date of birth: the event only says the day's registration was used.
      if (!ctx.dryRun) addEvent(db, ctx.conversation.id, 'registration_check', {}, ASSISTANT);
      return true;
    })
    .immediate();
}

export const REGISTER_NEW_PATIENT = action({
  name: 'register_new_patient',
  kind: 'write',
  description: "Register a new patient with their first and last name, date of birth (YYYY-MM-DD) and, if they give one, email. This thread's phone number goes on the record.",
  input: z.strictObject({ first_name: Name, last_name: Name, date_of_birth: LocalDate, email: z.email().max(200).optional() }),
  allowed: ALLOW.phoneUnknown,
  async run(ctx, input) {
    const pms = ctx.deps.connectors.forRole('pms');
    if (!pms) return failed('no_pms');
    const phone = ctx.conversation.address;
    if (phone === null) return fail('not_allowed');
    if (!takeRegistration(ctx, phone)) return fail('not_allowed');
    // An existing record is never confirmed to the sender, and never written to or linked.
    const same = await pms.call('find_patient', { first_name: input.first_name, last_name: input.last_name, date_of_birth: input.date_of_birth }, ctx.signal);
    if (!same.ok) return failed(same.code);
    if (same.value.matches.length > 0) return fail('existing_record');
    if (ctx.dryRun) return { ok: true, value: { registered: true, dry_run: true } };

    const made = await pms.call(
      'register_new_patient',
      {
        first_name: input.first_name,
        last_name: input.last_name,
        date_of_birth: input.date_of_birth,
        phone,
        ...(input.email ? { email: input.email } : {}),
        idempotency_key: keyOf('register', fold(input.first_name), fold(input.last_name), input.date_of_birth, phone),
      },
      ctx.signal,
    );
    if (!made.ok) return failed(made.code);
    if (!made.value.created) return fail('existing_record');
    const patientId = made.value.patient.id;
    // Linked as the assistant, so identify's rules keep reading the link as its own.
    updateConversation(ctx.deps.db, ctx.conversation.id, { patient_id: patientId, identity: 'verified' }, ASSISTANT);
    await refresh(ctx, patientId);
    return { ok: true, value: { registered: true } };
  },
});

export const GET_PATIENT_OVERVIEW = action({
  name: 'get_patient_overview',
  kind: 'read',
  description: "The verified patient's chart at a glance: upcoming visits, last visit, recall, open treatment, insurance, preferences, and whether there is a balance or a medical alert.",
  input: z.strictObject({}),
  allowed: ALLOW.verified,
  async run(ctx) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const [overview, providers] = await Promise.all([r.pms.call('get_patient_overview', { patient_id: r.patientId }, ctx.signal), providerList(ctx, r.pms)]);
    if (!overview.ok) return failed(overview.code);
    if (isResult(providers)) return providers;
    const o = overview.value;
    return { ok: true, value: overviewForModel(o, { plans: o.open_plans, balance: o.balance, providerNames: namesOf(providers.providers), lang: langOf(ctx, r.patientId) }) };
  },
});

/** The verified slot, its re-check against the rules and Dentrix, and the label; or the answer to give instead. */
async function checkedSlot(
  ctx: ActionContext,
  r: Ready,
  slotId: string,
  /** the visit type the slot must have been found for: a reschedule's visit; null for a new booking */
  wantType: AppointmentType | null,
  alreadyThere: (s: SignedSlot) => Promise<boolean | ActionResult<never>>,
): Promise<{ s: SignedSlot; label: string; retry: boolean } | ActionResult<never>> {
  // FD-162: on an assistant turn only a time the patient read in the open offer, before anything else is checked. A
  // dry run and a draft's proposal are held to it too: both run here with the turn's offer.
  if (ctx.offered !== undefined && !ctx.offered.includes(slotId)) return notOffered();
  const signing = key(ctx);
  const s = verifySlot(signing, slotId, ctx.conversation.id, realNowMs());
  if (!s) {
    // Only a real token of this conversation still verifies with the clock at 0: that one is past its time. A label
    // read back as an id would read "expired" too, and the model would retry it (FD-36's live run).
    return verifySlot(signing, slotId, ctx.conversation.id, 0) ? fail('expired') : invalidSlotId();
  }
  if (wantType !== null && s.type !== wantType) return invalid(['slot_id']);
  const check = await stillAllowed(ctx, r.pms, s, s.type);
  if (isResult(check)) return check;
  let retry = false;
  if (!check.allowed) {
    // The time is gone. Only this patient's own visit already there (a retried turn) may still be answered.
    const there = await alreadyThere(s);
    if (isResult(there)) return there;
    if (!there) return fail('conflict');
    retry = true;
  }
  return { s, label: slotLabel(s, nameIn(namesOf(check.providers), s.provider_id), langOf(ctx, r.patientId)), retry };
}

export const BOOK_SLOT = action({
  name: 'book_slot',
  kind: 'write',
  description: 'Book one of the times find_slots offered, by its slot_id, for the verified patient.',
  input: z.strictObject({ slot_id: SlotId }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const ownThere = async (s: SignedSlot): Promise<boolean | ActionResult<never>> => {
      const own = await ownAt(ctx, r, s);
      return isResult(own) ? own : own !== null && own.type === s.type;
    };
    const checked = await checkedSlot(ctx, r, input.slot_id, null, ownThere);
    if (isResult(checked)) return checked;
    const { s, label } = checked;
    if (ctx.dryRun) return { ok: true, value: { booked: { appointment_id: null, label }, dry_run: true } };

    const booked = await r.pms.call(
      'book_appointment',
      {
        patient_id: r.patientId,
        provider_id: s.provider_id,
        operatory_id: s.operatory_id,
        date: s.date,
        start: s.start,
        end: s.end,
        type: s.type,
        booked_by: 'assistant',
        idempotency_key: slotIdempotencyKey(input.slot_id, 'book'),
      },
      ctx.signal,
    );
    if (!booked.ok) return booked.code === 'conflict' ? refusedWrite(ctx, r, s, ownThere) : failed(booked.code);
    const appointmentId = booked.value.appointment.id;
    const confirmed = await confirmedAt(ctx, r, appointmentId, s);
    await refresh(ctx, r.patientId);
    if (isResult(confirmed)) return confirmed;
    if (!confirmed) return fail('expired');
    visitBooked(ctx, appointmentId, false);
    return { ok: true, value: { booked: { appointment_id: appointmentId, label } } };
  },
});

export const RESCHEDULE_VISIT = action({
  name: 'reschedule_visit',
  kind: 'write',
  description: "Move one of the verified patient's visits (by appointment_id) to a time find_slots offered for that visit's type (by slot_id).",
  input: z.strictObject({ appointment_id: Id, slot_id: SlotId }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const own = await ownVisit(ctx, r, input.appointment_id);
    if (isResult(own)) return own;
    const { visit } = own;
    // Only a time found for the visit's own type: its length and rules are the ones being moved.
    const checked = await checkedSlot(
      ctx,
      r,
      input.slot_id,
      visit.type,
      async (s) => LIVE.has(visit.status) && at(visit, s),
    );
    if (isResult(checked)) return checked;
    const { s, label, retry } = checked;
    if (ctx.dryRun) return { ok: true, value: { booked: { appointment_id: visit.id, label }, dry_run: true } };

    const moved = await r.pms.call(
      'reschedule_appointment',
      {
        appointment_id: visit.id,
        date: s.date,
        start: s.start,
        end: s.end,
        provider_id: s.provider_id,
        operatory_id: s.operatory_id,
        idempotency_key: slotIdempotencyKey(input.slot_id, { move: visit.id }),
      },
      ctx.signal,
    );
    if (!moved.ok) return moved.code === 'conflict' ? refusedWrite(ctx, r, s, async (x) => LIVE.has(visit.status) && at(visit, x)) : failed(moved.code);
    const confirmed = await confirmedAt(ctx, r, visit.id, s);
    await refresh(ctx, r.patientId);
    if (isResult(confirmed)) return confirmed;
    if (!confirmed) return fail('expired');
    // A retried move finds the visit already there: no second event.
    if (!retry) visitBooked(ctx, visit.id, true);
    return { ok: true, value: { booked: { appointment_id: visit.id, label } } };
  },
});

/** The visit's label for the answer: its time and provider in the patient's language. */
async function visitLabel(ctx: ActionContext, r: Ready, visit: Appointment): Promise<string | ActionResult<never>> {
  const providers = await providerList(ctx, r.pms);
  if (isResult(providers)) return providers;
  return slotLabel(visit, nameIn(namesOf(providers.providers), visit.provider_id), langOf(ctx, r.patientId));
}

export const CANCEL_VISIT = action({
  name: 'cancel_visit',
  kind: 'write',
  description: "Cancel one of the verified patient's visits by appointment_id. A reason the patient gives goes to the team as a private note.",
  input: z.strictObject({ appointment_id: Id, reason: z.string().trim().min(1).max(200).optional() }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const own = await ownVisit(ctx, r, input.appointment_id);
    if (isResult(own)) return own;
    const label = await visitLabel(ctx, r, own.visit);
    if (typeof label !== 'string') return label;
    if (ctx.dryRun) return { ok: true, value: { cancelled: { appointment_id: own.visit.id, label }, dry_run: true } };
    // No `note`: Dentrix would replace the visit's booking note with it.
    const cancelled = await r.pms.call('cancel_appointment', { appointment_id: own.visit.id, reason: 'patient', idempotency_key: `cancel:${own.visit.id}` }, ctx.signal);
    if (!cancelled.ok) return failed(cancelled.code);
    if (input.reason) addNote(ctx.deps.db, ctx.conversation.id, cancelReasonNote(input.reason), ctx.actor);
    await refresh(ctx, r.patientId);
    return { ok: true, value: { cancelled: { appointment_id: own.visit.id, label } } };
  },
});

export const CONFIRM_VISIT = action({
  name: 'confirm_visit',
  kind: 'write',
  description: "Confirm one of the verified patient's scheduled visits by appointment_id.",
  input: z.strictObject({ appointment_id: Id }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const own = await ownVisit(ctx, r, input.appointment_id);
    if (isResult(own)) return own;
    const label = await visitLabel(ctx, r, own.visit);
    if (typeof label !== 'string') return label;
    if (ctx.dryRun) return { ok: true, value: { confirmed: { appointment_id: own.visit.id, label }, dry_run: true } };
    const v = own.visit;
    // The key moves with the visit: a reschedule puts it back to scheduled, and its new time is confirmed afresh.
    const confirmed = await r.pms.call('confirm_appointment', { appointment_id: v.id, idempotency_key: `confirm:${v.id}:${v.date}T${v.start}` }, ctx.signal);
    if (!confirmed.ok) return failed(confirmed.code);
    // A replayed key answers with Dentrix's first answer whatever happened since: only a re-read says confirmed.
    const reread = await r.pms.call('get_appointments', { ids: [v.id] }, ctx.signal);
    await refresh(ctx, r.patientId);
    if (!reread.ok) return failed(reread.code);
    const after = reread.value.appointments.find((a) => a.id === v.id);
    if (after?.patient_id !== r.patientId || after.status !== 'confirmed') return fail('expired');
    return { ok: true, value: { confirmed: { appointment_id: v.id, label } } };
  },
});

const WEEKDAYS_OPEN = ['mon', 'tue', 'wed', 'thu', 'fri'] as const;
type OpenDay = (typeof WEEKDAYS_OPEN)[number];
const isOpenDay = (d: string): d is OpenDay => (WEEKDAYS_OPEN as readonly string[]).includes(d);

export const ADD_TO_WAITLIST = action({
  name: 'add_to_waitlist',
  kind: 'write',
  description: 'Put the verified patient on the waitlist for a visit type, with the weekdays and times they prefer, so the practice can offer an earlier time.',
  input: z.strictObject({ type: AppointmentType, prefer: Prefer.optional() }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const r = ready(ctx);
    if (!isReady(r)) return r;
    if (input.prefer?.from && input.prefer.to && input.prefer.to <= input.prefer.from) return invalid(['prefer']);
    if (ctx.dryRun) return { ok: true, value: { waitlisted: { entry_id: null }, dry_run: true } };
    const days = (input.prefer?.days ?? []).filter(isOpenDay);
    const added = await r.pms.call(
      'add_to_waitlist',
      {
        patient_id: r.patientId,
        appointment_type: input.type,
        ...(days.length ? { preferred_days: days } : {}),
        ...(input.prefer?.from ? { preferred_from: input.prefer.from } : {}),
        ...(input.prefer?.to ? { preferred_to: input.prefer.to } : {}),
        emergency: input.type === 'emergency',
        idempotency_key: keyOf('waitlist', ctx.conversation.id, r.patientId, input.type, JSON.stringify(input.prefer ?? null), today(ctx)),
      },
      ctx.signal,
    );
    if (!added.ok) return failed(added.code);
    await refresh(ctx, r.patientId);
    return { ok: true, value: { waitlisted: { entry_id: added.value.entry.id } } };
  },
});

/** A staff member who approved the proposed action (FD-30's draft approval): an active member of staff. */
function approvedByStaff(ctx: ActionContext): boolean {
  if (ctx.approvedBy === undefined || !Number.isInteger(ctx.approvedBy)) return false;
  return ctx.deps.db.prepare('SELECT 1 FROM agents WHERE id = ? AND active = 1').get(ctx.approvedBy) !== undefined;
}

export const CREATE_RECORDS_REQUEST = action({
  name: 'create_records_request',
  kind: 'write',
  description:
    "Ask the front desk to send the verified patient's records, x-rays or both, to the patient or, with send_to, to another office. Needs the patient's last name and date of birth confirmed with verify_identity first.",
  input: z.strictObject({ what: z.enum(['records', 'xrays', 'both']), send_to: z.string().trim().min(1).max(100).optional() }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    if (!recordsConfirmed(ctx.deps.db, ctx.conversation.id, ctx.now) && !approvedByStaff(ctx)) return fail('needs_dob');
    const r = ready(ctx);
    if (!isReady(r)) return r;
    const listed = await r.pms.call('list_documents', { patient_id: r.patientId }, ctx.signal);
    if (!listed.ok) return failed(listed.code);
    const docs = listed.value.documents.filter((d) => d.patient_id === r.patientId);
    const picked = input.what === 'xrays' ? docs.filter((d) => d.kind === 'xray') : input.what === 'records' ? docs.filter((d) => d.kind !== 'xray') : docs;
    if (picked.length === 0) return fail('not_found');
    const documentIds: string[] | 'all' = input.what === 'both' ? 'all' : picked.map((d) => d.id);

    let firstName = getCrmPatient(ctx.deps.db, r.patientId)?.first_name;
    if (firstName === undefined && !input.send_to) {
      const patient: ConnectorResult<{ patient: { first_name: string } }> = await r.pms.call('get_patient', { patient_id: r.patientId }, ctx.signal);
      if (!patient.ok) return failed(patient.code);
      firstName = patient.value.patient.first_name;
    }
    const recipient = input.send_to ? { kind: 'other' as const, name: input.send_to } : { kind: 'patient' as const, name: firstName ?? '' };
    if (ctx.dryRun) return { ok: true, value: { request: { request_id: null }, dry_run: true } };

    const made = await r.pms.call(
      'create_records_request',
      {
        patient_id: r.patientId,
        recipient,
        document_ids: documentIds,
        idempotency_key: keyOf('records', ctx.conversation.id, r.patientId, input.what, input.send_to ?? null, today(ctx)),
      },
      ctx.signal,
    );
    if (!made.ok) return failed(made.code);
    const requestId = made.value.request.id;
    // Who it goes to, as a kind: never the address or the office's name.
    addEvent(ctx.deps.db, ctx.conversation.id, 'records_request', { request_id: requestId, what: input.what, to: input.send_to ? 'office' : 'patient', via: ctx.via }, ctx.actor);
    await refresh(ctx, r.patientId);
    return { ok: true, value: { request: { request_id: requestId } } };
  },
});
