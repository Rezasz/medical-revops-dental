// A call's end (FD-64, spec §6.10): the provider's `ended` status, or the sweep for a call live too long. One
// conditional update writes the record (zero rows: another connection finished it first, and nothing more runs); then,
// after the commit, verification ends, a missed or voicemail inbound call is handed to the front office, an unanswered
// dial's message fails, and each end handler runs. Logs carry call ids, outcomes, keys and error classes.

import { runAction } from '../actions/run.js';
import { endCallVerification } from '../actions/identity.js';
import type { CallDirection, CallOutcome, IsoTime } from '../contracts.js';
import type { AnsweredBy } from '../integrations/contracts/mockVoice.js';
import { addEvent, setDelivery } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { CALL_END_HANDLERS } from './endHandlers.js';

export interface CallRecord {
  id: number;
  provider_call_id: string;
  conversation_id: number;
  direction: CallDirection;
  patient_id: string | null;
  handled_by: 'agent' | 'staff' | null;
  answered_by: AnsweredBy | null;
  end_reason: string | null;
  outcome: CallOutcome | null;
  dial_message_id: number | null;
  started_at: IsoTime;
  ended_at: IsoTime | null;
}

export interface CallEndHandler {
  key: string;
  run(deps: AppDeps, call: CallRecord, signal: AbortSignal): Promise<void>;
}

/** What the outcome is read from: the call's events and turns after its floors, and the provider's statuses. */
export interface OutcomeFacts {
  direction: CallDirection;
  answered_by: AnsweredBy | null;
  /** every hand-off's via in the call, in order */
  handoff_vias: string[];
  booked: boolean;
  rescheduled: boolean;
  new_patient: boolean;
  callback: boolean;
  forwarded: boolean;
  /** a caller's turn left in the voicemail box */
  voicemail: boolean;
}

/** Pure: the first that holds. */
export function callOutcome(f: OutcomeFacts): CallOutcome {
  if (f.handoff_vias.includes('card:emergency')) return 'urgent_handoff';
  if (f.booked && f.new_patient) return 'new_patient_booked';
  if (f.booked) return 'booked';
  if (f.rescheduled) return 'rescheduled';
  if (f.handoff_vias.length > 0 || f.callback || f.forwarded) return 'handed_off';
  if ((f.direction === 'inbound' && f.voicemail) || (f.direction === 'outbound' && f.answered_by === 'machine')) return 'voicemail';
  if (f.direction === 'inbound' && (f.answered_by === null || f.answered_by === 'voicemail')) return 'missed';
  if (f.direction === 'outbound' && f.answered_by === null) return 'no_answer';
  return 'answered';
}

/** A call live this long of practice time is ended by the sweep as `lost`. */
export const CALL_LOST_AFTER_MS = 30 * 60_000;
export const CALL_SWEEP_EVERY_MS = 60_000;

interface CallRaw {
  id: number;
  provider_call_id: string;
  conversation_id: number;
  direction: CallDirection;
  answered_by: AnsweredBy | null;
  handled_by: 'agent' | 'staff' | null;
  dial_message_id: number | null;
  message_floor: number;
  event_floor: number;
  turn_floor: number;
  facts: string;
  started_at: IsoTime;
}

export interface CallEnd {
  end_reason: 'completed' | 'no_answer' | 'busy' | 'failed' | 'voicemail' | 'lost';
  duration_s: number | null;
  /** the provider's last word on who picked up, when it has one */
  answered_by?: AnsweredBy | null;
}

const ACTOR = { kind: 'system' } as const;
const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

export function callRecord(db: Db, id: number): CallRecord | null {
  return (
    (db
      .prepare(
        `SELECT id, provider_call_id, conversation_id, direction, patient_id, handled_by, answered_by, end_reason, outcome, dial_message_id,
                started_at, ended_at FROM calls WHERE id = ?`,
      )
      .get(id) as CallRecord | undefined) ?? null
  );
}

/** The call's actions: each `action` step of the thread's turns after the call's turn floor, by name and result. */
function actionsOf(db: Db, conversationId: number, turnFloor: number): { name: string; ok: boolean }[] {
  const traces = db.prepare('SELECT trace FROM assistant_turns WHERE conversation_id = ? AND id > ? ORDER BY id').pluck().all(conversationId, turnFloor) as string[];
  const out: { name: string; ok: boolean }[] = [];
  for (const trace of traces) {
    let steps: unknown;
    try {
      steps = JSON.parse(trace);
    } catch {
      continue;
    }
    if (!Array.isArray(steps)) continue;
    for (const s of steps as { kind?: unknown; detail?: { name?: unknown; result?: { ok?: unknown } } }[]) {
      if (s.kind !== 'action' || typeof s.detail?.name !== 'string') continue;
      out.push({ name: s.detail.name, ok: s.detail.result?.ok === true });
    }
  }
  return out;
}

/**
 * Ends the call once: the record, the outcome and a `call_ended` event in one transaction, only while it has not ended.
 * Null when another status or the sweep ended it first. The rest runs after the commit (finishEffects).
 */
export function endCallRecord(db: Db, callId: number, end: CallEnd): CallRecord | null {
  return db
    .transaction((): CallRecord | null => {
      const row = db
        .prepare(
          `SELECT id, provider_call_id, conversation_id, direction, answered_by, handled_by, dial_message_id, message_floor, event_floor, turn_floor,
                  facts, started_at FROM calls WHERE id = ? AND state != 'ended'`,
        )
        .get(callId) as CallRaw | undefined;
      if (!row) return null;
      const at = nowIso();
      const answeredBy = end.answered_by ?? row.answered_by;
      const conv = db.prepare('SELECT patient_id, identity FROM conversations WHERE id = ?').get(row.conversation_id) as { patient_id: string | null; identity: string };
      const events = db
        .prepare("SELECT type, detail FROM conversation_events WHERE conversation_id = ? AND id > ? AND type IN ('handoff', 'visit_booked') ORDER BY id")
        .all(row.conversation_id, row.event_floor) as { type: string; detail: string }[];
      const handoffs = events.filter((e) => e.type === 'handoff').map((e) => JSON.parse(e.detail) as { team?: string; via?: string });
      const visits = events.filter((e) => e.type === 'visit_booked').map((e) => JSON.parse(e.detail) as { appointment_id?: string; rescheduled?: boolean | number });
      const actions = actionsOf(db, row.conversation_id, row.turn_floor);
      const callbackId = db
        .prepare("SELECT id FROM callbacks WHERE conversation_id = ? AND source = 'offer' AND created_at >= ? ORDER BY id DESC LIMIT 1")
        .pluck()
        .get(row.conversation_id, row.started_at) as number | undefined;
      const prior = JSON.parse(row.facts) as { forwarded?: boolean; voicemail?: boolean };
      const lastVisit = visits.at(-1);
      const facts = {
        ...prior,
        appointment_id: lastVisit?.appointment_id ?? null,
        rescheduled: lastVisit ? Boolean(lastVisit.rescheduled) : false,
        callback_id: callbackId ?? null,
        identity: conv.identity,
        forwarded: prior.forwarded === true,
      };
      const outcome = callOutcome({
        direction: row.direction,
        answered_by: answeredBy,
        handoff_vias: handoffs.map((h) => h.via ?? ''),
        booked: visits.some((v) => !v.rescheduled),
        rescheduled: visits.some((v) => Boolean(v.rescheduled)),
        new_patient: actions.some((a) => a.name === 'register_new_patient' && a.ok),
        callback: callbackId !== undefined,
        forwarded: facts.forwarded,
        voicemail: prior.voicemail === true,
      });
      const ceiling = db.prepare('SELECT COALESCE(MAX(id), 0) FROM conversation_messages WHERE conversation_id = ?').pluck().get(row.conversation_id) as number;
      const first = handoffs[0];
      const changed = db
        .prepare(
          `UPDATE calls SET state = 'ended', ended_at = ?, end_reason = ?, duration_s = ?, answered_by = ?, message_ceiling = ?, actions = ?,
                  handoff_team = ?, handoff_via = ?, facts = ?, outcome = ?, patient_id = ?, updated_at = ?
            WHERE id = ? AND state != 'ended'`,
        )
        .run(
          at,
          end.end_reason,
          end.duration_s,
          answeredBy,
          ceiling,
          JSON.stringify(actions),
          first?.team ?? null,
          first?.via ?? null,
          JSON.stringify(facts),
          outcome,
          conv.patient_id,
          at,
          row.id,
        ).changes;
      if (changed === 0) return null;
      addEvent(db, row.conversation_id, 'call_ended', { call_id: row.id, outcome }, ACTOR, at);
      return callRecord(db, row.id);
    })
    .immediate();
}

/** After the commit: verification ends, a missed or voicemail call is handed off, a dial nobody answered fails, then the handlers. */
export async function finishEffects(deps: AppDeps, call: CallRecord, handlers: readonly CallEndHandler[] = CALL_END_HANDLERS, signal: AbortSignal = new AbortController().signal): Promise<void> {
  const ids = { call_id: call.id, conversation_id: call.conversation_id };
  endCallVerification(deps, call.conversation_id);
  if (call.direction === 'inbound' && (call.outcome === 'missed' || call.outcome === 'voicemail')) {
    const via = call.outcome === 'missed' ? 'missed_call' : 'voicemail';
    const summary = call.outcome === 'missed' ? 'Missed call: nobody answered.' : 'Voicemail left on the practice line.';
    const r = await runAction(deps, call.conversation_id, 'hand_off', { team: 'front_office', summary, priority: 'normal' }, { actor: ACTOR, dryRun: false, via, signal });
    if (!r.ok) deps.log.warn({ ...ids, outcome: 'handoff_failed' }, 'call end');
  }
  if (call.direction === 'outbound' && call.outcome === 'no_answer' && call.dial_message_id !== null) setDelivery(deps.db, call.dial_message_id, 'failed');
  for (const handler of handlers) {
    try {
      await handler.run(deps, call, signal);
    } catch (err) {
      deps.log.error({ ...ids, handler: handler.key, err_class: classOf(err) }, 'call end handler failed');
    }
  }
  deps.log.info({ ...ids, outcome: call.outcome, end_reason: call.end_reason }, 'call ended');
}

/** Ends the call and, when this was the end that wrote it, runs what follows. Null when it had already ended. */
export async function finishCall(deps: AppDeps, callId: number, end: CallEnd, handlers: readonly CallEndHandler[] = CALL_END_HANDLERS): Promise<CallRecord | null> {
  const call = endCallRecord(deps.db, callId, end);
  if (call) await finishEffects(deps, call, handlers);
  return call;
}

/** One sweep: every call live for over CALL_LOST_AFTER_MS of practice time ends as `lost`. The calls it ended. */
export async function sweepLostCalls(deps: AppDeps, handlers: readonly CallEndHandler[] = CALL_END_HANDLERS): Promise<number[]> {
  const before = new Date(nowMs() - CALL_LOST_AFTER_MS).toISOString();
  const ids = deps.db.prepare("SELECT id FROM calls WHERE state != 'ended' AND started_at < ? ORDER BY id").pluck().all(before) as number[];
  const ended: number[] = [];
  for (const id of ids) {
    if (await finishCall(deps, id, { end_reason: 'lost', duration_s: null }, handlers)) ended.push(id);
  }
  return ended;
}

/** The sweep every CALL_SWEEP_EVERY_MS; stop() waits for a running round, so its writes land before the database closes. */
export function startCallSweep(deps: AppDeps, opts: { intervalMs?: number } = {}): { stop(): Promise<void> } {
  let round: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (round) return;
    round = sweepLostCalls(deps)
      .then((ended) => {
        if (ended.length > 0) deps.log.info({ count: ended.length }, 'call sweep');
      })
      .catch((err: unknown) => deps.log.error({ err_class: classOf(err) }, 'call sweep failed'))
      .finally(() => {
        round = null;
      });
  }, opts.intervalMs ?? CALL_SWEEP_EVERY_MS);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      await round;
    },
  };
}
