// A hand-logged staff call (FD-103, spec §6.10): staff who take or make a call on the practice's own phones write it down
// afterwards. It is a `calls` row (source 'manual') on the patient's voice thread with its two events, an optional
// internal note and no transcript, and it lists under the Calls page's Staff filter. Nothing here talks to a patient,
// to Dentrix or to a model. One transaction, keyed by the client's UUID, so a retry or two requests at once make one
// call. Errors are codes: the note, the number and the name never reach an error, a log or the audit.

import { z } from 'zod';
import type { CallListItem, ManualCallInput } from '../contracts.js';
import { MANUAL_CALL_OUTCOMES } from '../contracts.js';
import { addEvent, addNote } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { AppDeps } from '../deps.js';
import { conversationFor } from '../gate/gate.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { floors } from './events.js';
import { callDetail } from './read.js';

const MINUTE_MS = 60_000;
/** How far back a call may be logged. */
const WINDOW_MS = 7 * 24 * 60 * MINUTE_MS;
const SYSTEM = { kind: 'system' } as const;

export type ManualCallCode = 'not_found' | 'no_phone' | 'invalid_time' | 'invalid_request';

/** A refused log. Carries a code only: the route answers it. */
export class ManualCallError extends Error {
  override name = 'ManualCallError';
  readonly code: ManualCallCode;
  constructor(code: ManualCallCode) {
    super(code);
    this.code = code;
  }
}

/** The body as the route and the function both read it. `note` is trimmed only to decide whether to write one. */
export const manualCallSchema = z.strictObject({
  patient_id: z.string().min(1).max(64),
  direction: z.enum(['inbound', 'outbound']),
  started_at: z.iso.datetime({ offset: true }),
  duration_min: z.number().int().min(1).max(120),
  outcome: z.enum(MANUAL_CALL_OUTCOMES),
  note: z.string().max(500),
  client_ref: z.uuid(),
});

interface Ending {
  answered_by: 'desk' | 'person' | 'voicemail' | null;
  end_reason: 'completed' | 'voicemail' | 'no_answer';
  answered: boolean;
}

/** Who answered and how it ended, from what the staff member says happened. The actor is not the answerer. */
function ending(direction: ManualCallInput['direction'], outcome: ManualCallInput['outcome']): Ending {
  if (outcome === 'no_answer') return { answered_by: null, end_reason: 'no_answer', answered: false };
  if (outcome === 'voicemail') return { answered_by: 'voicemail', end_reason: 'voicemail', answered: false };
  return { answered_by: direction === 'inbound' ? 'desk' : 'person', end_reason: 'completed', answered: true };
}

/**
 * Writes the call, or finds it: the first write wins, so a retry with other fields answers the call as stored and writes
 * nothing more. `created` is false for that answer. Throws ManualCallError.
 */
export function logManualCall(
  deps: Pick<AppDeps, 'db'>,
  input: ManualCallInput,
  actor: { kind: 'staff'; id: number },
): { call: CallListItem; created: boolean } {
  const parsed = manualCallSchema.safeParse(input);
  if (!parsed.success) throw new ManualCallError('invalid_request');
  const i = parsed.data;
  const { db } = deps;
  const providerCallId = `manual:${i.client_ref}`;
  const staff: Actor = actor;

  const { id, created } = db
    .transaction((): { id: number; created: boolean } => {
      const known = db.prepare('SELECT id FROM calls WHERE provider_call_id = ?').pluck().get(providerCallId) as number | undefined;
      if (known !== undefined) return { id: known, created: false };

      const startedMs = Date.parse(i.started_at);
      const endedMs = startedMs + i.duration_min * MINUTE_MS;
      const now = nowMs();
      // Within the last 7 days, and over by now: no event is dated ahead of the clock.
      if (startedMs < now - WINDOW_MS || endedMs > now) throw new ManualCallError('invalid_time');

      const patient = getCrmPatient(db, i.patient_id);
      if (!patient) throw new ManualCallError('not_found');
      const phone = normalisePhone(patient.phone);
      if (phone === null) throw new ManualCallError('no_phone');

      const conv = conversationFor(deps, { channel: 'voice', address: phone, patient_id: patient.id }, staff).conversation;
      const f = floors(db, conv.id);
      const end = ending(i.direction, i.outcome);
      const started = new Date(startedMs).toISOString();
      const ended = new Date(endedMs).toISOString();
      const at = nowIso();
      const open = isOpenAt(new Date(startedMs), getPracticeProfile(db));
      const callId = Number(
        db
          .prepare(
            `INSERT INTO calls (provider_call_id, source, conversation_id, direction, after_hours, coverage, state, answered_by, handled_by, end_reason,
                                outcome, patient_id, message_floor, message_ceiling, event_floor, turn_floor, facts, started_at, answered_at, ended_at,
                                duration_s, created_at, updated_at)
             VALUES (?, 'manual', ?, ?, ?, NULL, 'ended', ?, 'staff', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            providerCallId,
            conv.id,
            i.direction,
            open ? 0 : 1,
            end.answered_by,
            end.end_reason,
            i.outcome,
            patient.id,
            // The ceiling is the floor: the thread's words are never this call's.
            f.message,
            f.message,
            f.event,
            f.turn,
            JSON.stringify({ logged_by: actor.id }),
            started,
            end.answered ? started : null,
            ended,
            i.duration_min * 60,
            at,
            at,
          ).lastInsertRowid,
      );
      addEvent(db, conv.id, 'call_started', { call_id: callId, direction: i.direction }, SYSTEM, started);
      addEvent(db, conv.id, 'call_ended', { call_id: callId, outcome: i.outcome }, SYSTEM, ended);
      if (i.note.trim() !== '') addNote(db, conv.id, i.note.trim(), staff);
      return { id: callId, created: true };
    })
    .immediate();

  const detail = callDetail(db, id);
  if (detail === null) throw new Error('the call just written is missing');
  // The list's item, without the transcript and the detail's extra fields.
  const { answered_by: _a, language: _l, actions: _x, transcript: _t, ...call } = detail;
  return { call, created };
}
