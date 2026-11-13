// A staff Call back (FD-65, spec §6.10): the Calls page and the patient page book a callback in FD-32's queue for a team,
// at a time staff pick. It is a task for staff, never an AI call and never a proposal. This file resolves who to call and
// when; FD-32's bookCallback writes the callback, the team's item, both promises and the Dentrix note. Errors are codes.

import { bookCallback, bookedCounts, getCallbackHours } from '../callbacks/book.js';
import { callbackLabel, openSlots } from '../callbacks/slots.js';
import type { CallbackView, IsoTime, PracticeProfile } from '../contracts.js';
import { openPatientConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { isOpenAt, nextOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';

const MINUTE_MS = 60_000;
const QUARTER_MS = 15 * MINUTE_MS;
/** How far ahead a Call back may be booked. */
export const CALLBACK_HORIZON_MS = 14 * 24 * 60 * MINUTE_MS;
const ASAP_LEAD_MS = 15 * MINUTE_MS;

export type StaffCallbackCode = 'invalid_request' | 'not_found' | 'no_phone' | 'unknown_team' | 'bad_time';

/** A refused Call back. Carries a code only (the route answers it); `callback_exists` and the rest are FD-32's CallbackError. */
export class StaffCallbackError extends Error {
  override name = 'StaffCallbackError';
  readonly code: StaffCallbackCode;
  constructor(code: StaffCallbackCode) {
    super(code);
    this.code = code;
  }
}

const ceilQuarter = (ms: number): number => Math.ceil(ms / QUARTER_MS) * QUARTER_MS;

/**
 * Pure. The next quarter hour at least 15 minutes after `now`, when the practice is open then; otherwise the next
 * opening, rounded up to a quarter hour.
 */
export function asapTime(now: Date, p: PracticeProfile): Date {
  const soonest = new Date(ceilQuarter(now.getTime() + ASAP_LEAD_MS));
  if (isOpenAt(soonest, p)) return soonest;
  return new Date(ceilQuarter(nextOpenAt(soonest, p).getTime()));
}

const teamExists = (deps: AppDeps, key: string): boolean => deps.db.prepare('SELECT 1 FROM teams WHERE key = ?').get(key) !== undefined;

/** `asap` and the team's next open callback times (at most 3, English labels), now; null for a team that does not exist. */
export function callbackSlots(deps: AppDeps, teamKey: string): { asap: IsoTime; slots: { at: IsoTime; label: string }[] } | null {
  if (!teamExists(deps, teamKey)) return null;
  const { db } = deps;
  const now = clockNow();
  const p = getPracticeProfile(db, deps.log);
  const open = openSlots(getCallbackHours(db), teamKey, now, p, bookedCounts(db, teamKey, now.toISOString()), 3);
  return { asap: asapTime(now, p).toISOString(), slots: open.map((at) => ({ at, label: callbackLabel(at, now, p, 'en') })) };
}

/** The target's phone, thread and patient: from a call (its caller, its thread), or from a patient (the mirror's phone, the voice thread). */
function resolveTarget(deps: AppDeps, input: { call_id?: number; patient_id?: string }): { conversation_id: number | null; phone: string; patient_id: string | null } {
  const { db } = deps;
  if (input.call_id !== undefined) {
    const k = db
      .prepare(
        `SELECT k.conversation_id, k.patient_id AS call_patient, c.address, c.patient_id AS conv_patient
           FROM calls k JOIN conversations c ON c.id = k.conversation_id WHERE k.id = ?`,
      )
      .get(input.call_id) as { conversation_id: number; call_patient: string | null; address: string | null; conv_patient: string | null } | undefined;
    if (!k) throw new StaffCallbackError('not_found');
    const phone = normalisePhone(k.address);
    if (phone === null) throw new StaffCallbackError('no_phone');
    return { conversation_id: k.conversation_id, phone, patient_id: k.call_patient ?? k.conv_patient };
  }
  const patient = getCrmPatient(db, input.patient_id as string);
  if (!patient) throw new StaffCallbackError('not_found');
  const phone = normalisePhone(patient.phone);
  if (phone === null) throw new StaffCallbackError('no_phone');
  return { conversation_id: null, phone, patient_id: patient.id };
}

/**
 * Books a staff callback for a team from a call or a patient. Exactly one of `call_id` and `patient_id`. `at` is `'asap'`
 * (asapTime) or a time that is a quarter hour, ahead, while the practice is open and within 14 days (`bad_time`). A second
 * booked callback on the thread is FD-32's `callback_exists`.
 */
export async function staffCallback(
  deps: AppDeps,
  input: { call_id?: number; patient_id?: string; team_key: string; at: IsoTime | 'asap' },
  actor: Actor,
  signal?: AbortSignal,
): Promise<CallbackView> {
  if ((input.call_id === undefined) === (input.patient_id === undefined)) throw new StaffCallbackError('invalid_request');
  const target = resolveTarget(deps, input);
  if (!teamExists(deps, input.team_key)) throw new StaffCallbackError('unknown_team');

  const now = clockNow();
  const p = getPracticeProfile(deps.db, deps.log);
  let at: Date;
  if (input.at === 'asap') {
    at = asapTime(now, p);
  } else {
    at = new Date(Date.parse(input.at));
    const t = at.getTime();
    if (Number.isNaN(t) || t % QUARTER_MS !== 0 || t <= now.getTime() || t > now.getTime() + CALLBACK_HORIZON_MS || !isOpenAt(at, p)) {
      throw new StaffCallbackError('bad_time');
    }
  }

  // A patient's callback goes on their voice thread, which is opened only now that the request is known to be good.
  const conversationId =
    target.conversation_id ?? openPatientConversation(deps.db, { channel: 'voice', address: target.phone, patient_id: target.patient_id }, actor).conversation.id;
  return bookCallback(
    deps,
    { conversation_id: conversationId, team_key: input.team_key, at: at.toISOString(), phone: target.phone, patient_id: target.patient_id, source: 'staff' },
    actor,
    signal,
  );
}
