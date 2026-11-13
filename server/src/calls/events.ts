// The voice provider's events (FD-64, spec §6.10), after channels/voiceWebhook.ts has verified and parsed them.
// Incoming: one transaction opens the caller's thread, decides who answers and writes the calls row; then the agent
// greets through the gate, or the call is put through to the desk. Caller turns are recorded through FD-15's
// handleInbound as call turns: a voicemail turn and a spoken opt-out run none of FD-15's handlers. Statuses move the
// row; an outbound call's first status finds the dial's message; `ended` finishes it (finish.ts). What runs after the
// webhook's answer is tracked, so tests and shutdown can wait for it. Logs carry call ids, conversation ids, states,
// outcomes and error classes: never a number, a name or the words.

import { endCallVerification } from '../actions/identity.js';
import { getAssistantSettings } from '../assistant/settings.js';
import { handleInbound, INBOUND_HANDLERS, type InboundHandler } from '../channels/inbound.js';
import type { NormalizedInbound } from '../channels/types.js';
import type { WebhookAnswer } from '../contracts.js';
import type { AnsweredBy } from '../integrations/contracts/mockVoice.js';
import { addEvent, assistantActive, findOutboundByProviderId, getConversation, openPatientConversation, setDelivery, updateConversation } from '../conversations/core.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { recordSpokenOptOut } from '../gate/optOut.js';
import { sendThroughGate } from '../gate/gate.js';
import type { MockVoiceEvent } from '../integrations/contracts/mockVoice.js';
import { nowIso, nowMs } from '../lib/clock.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { agentAnswers, getVoiceSettings, voiceReadiness } from './coverage.js';
import { finishCall, type CallEnd } from './finish.js';
import { spokenOptOutLanguage } from './optOut.js';
import { callByProviderId, callControl, forwardCall, hangUpCall, lineVars, speak, type LiveCallRow } from './runner.js';
import { callLine } from './texts.js';

type Incoming = Extract<MockVoiceEvent, { type: 'voice.call.incoming' }>;
type Turn = Extract<MockVoiceEvent, { type: 'voice.call.turn' }>;
type Status = Extract<MockVoiceEvent, { type: 'voice.call.status' }>;

/** 'retry': about a call not known yet; the webhook answers 409 within FD-15's window, then drops it. */
export type CallEventAnswer = WebhookAnswer | 'retry';

const PATIENT = { kind: 'patient' } as const;
const SYSTEM = { kind: 'system' } as const;
const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

// ───────────── the work after the answer ─────────────

const running = new Set<Promise<void>>();

function track(deps: AppDeps, ids: object, work: () => Promise<void>): void {
  const job = work().catch((err: unknown) => deps.log.error({ ...ids, err_class: classOf(err) }, 'call event work failed'));
  running.add(job);
  void job.finally(() => running.delete(job));
}

/** Settles once nothing a call event started is still running (tests, shutdown). */
export async function callsIdle(): Promise<void> {
  while (running.size > 0) await Promise.allSettled([...running]);
}

/** The voice channel the webhook verifies against: its integration and the practice's number. Null when none is enabled. */
export function voiceChannel(deps: Pick<AppDeps, 'channels'>): { integrationId: number; from: string } | null {
  const control = callControl(deps);
  return control ? { integrationId: control.integrationId, from: control.from } : null;
}

// ───────────── incoming ─────────────

/** The thread's highest message, event and turn ids now: the call's transcript, hand-offs and actions come after them. */
export function floors(db: Db, conversationId: number): { message: number; event: number; turn: number } {
  const max = (table: string): number => db.prepare(`SELECT COALESCE(MAX(id), 0) FROM ${table} WHERE conversation_id = ?`).pluck().get(conversationId) as number;
  return { message: max('conversation_messages'), event: max('conversation_events'), turn: max('assistant_turns') };
}

/**
 * One transaction: a known call writes nothing; else the caller's thread (reopened when it is not open), who answers,
 * the row and a `call_started` event. Code only, so two connections can race it (events.race.worker.mjs).
 */
export function recordIncomingCall(db: Db, e: Pick<Incoming, 'call_id' | 'from' | 'desk'>, ready: { llm: boolean }): { call: LiveCallRow; created: boolean; open: boolean } {
  return db
    .transaction(() => {
      const known = callByProviderId(db, e.call_id);
      const open = isOpenAt(new Date(nowMs()), getPracticeProfile(db));
      if (known) return { call: known, created: false, open };
      const at = nowIso();
      let conv = openPatientConversation(db, { channel: 'voice', address: e.from }, PATIENT).conversation;
      if (conv.status !== 'open') conv = updateConversation(db, conv.id, { status: 'open' }, PATIENT);
      const coverage = getVoiceSettings(db).coverage;
      const agentLive = db.prepare("SELECT 1 FROM calls WHERE conversation_id = ? AND state != 'ended' AND handled_by = 'agent'").get(conv.id) !== undefined;
      // The agent also needs a model to run on, the thread's assistant on, and no other agent call on the thread.
      const agent = agentAnswers(coverage, { open, desk: e.desk }) && ready.llm && assistantActive(conv, at) && !agentLive;
      const f = floors(db, conv.id);
      const id = Number(
        db
          .prepare(
            `INSERT INTO calls (provider_call_id, conversation_id, direction, after_hours, coverage, state, handled_by, message_floor, event_floor,
                                turn_floor, started_at, created_at, updated_at)
             VALUES (?, ?, 'inbound', ?, ?, 'ringing', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(e.call_id, conv.id, open ? 0 : 1, coverage, agent ? 'agent' : null, f.message, f.event, f.turn, at, at, at).lastInsertRowid,
      );
      addEvent(db, conv.id, 'call_started', { call_id: id, direction: 'inbound' }, SYSTEM, at);
      return { call: callByProviderId(db, e.call_id) as LiveCallRow, created: true, open };
    })
    .immediate();
}

export function onIncoming(deps: AppDeps, e: Incoming): WebhookAnswer {
  const { call, created, open } = recordIncomingCall(deps.db, e, { llm: voiceReadiness(deps).llm });
  const ids = { call_id: call.id, conversation_id: call.conversation_id };
  if (!created) {
    deps.log.info({ ...ids, outcome: 'known_call' }, 'call incoming');
    return { ok: true, duplicate: true };
  }
  deps.log.info({ ...ids, outcome: call.handled_by === 'agent' ? 'agent' : 'desk', after_hours: !open }, 'call incoming');
  track(deps, ids, async () => {
    if (call.handled_by !== 'agent') {
      await forwardCall(deps, call, { transfer: false });
      return;
    }
    endCallVerification(deps, call.conversation_id);
    const settings = getVoiceSettings(deps.db);
    // Closed: FD-30's after-hours line follows the greeting, in the same turn.
    const body = open ? settings.greeting : `${settings.greeting} ${getAssistantSettings(deps.db).greetings.after_hours}`;
    const greeted = await sendThroughGate(deps, { conversationId: call.conversation_id, content: { body }, author: { kind: 'assistant' }, kind: 'reply', client_ref: `call:${call.id}:greeting` });
    deps.log.info({ ...ids, outcome: greeted.outcome }, 'call greeting');
    if (greeted.outcome === 'sent') return;
    // Not greeted: the desk takes the call.
    deps.db.prepare("UPDATE calls SET handled_by = NULL, updated_at = ? WHERE id = ? AND state != 'ended'").run(nowIso(), call.id);
    await forwardCall(deps, call, { transfer: false });
  });
  return { ok: true };
}

// ───────────── turns ─────────────

/** A spoken "stop calling": the opt-out with FD-16's retry, the confirmation into the call, then the hang-up. */
function spokenOptOut(call: LiveCallRow, lang: 'en' | 'es'): InboundHandler {
  return {
    name: 'spoken_opt_out',
    async run(deps, inbound, result, signal) {
      await recordSpokenOptOut(deps, inbound.from, signal);
      const said = await speak(deps, call, callLine('opt_out', lang, lineVars(deps)), `opt_out:${result.message?.id ?? 0}`);
      deps.log.info({ call_id: call.id, conversation_id: call.conversation_id, outcome: said.outcome }, 'call spoken opt-out');
      await hangUpCall(deps, call, signal);
      return 'stop';
    },
  };
}

export function onTurn(deps: AppDeps, e: Turn): CallEventAnswer {
  const call = callByProviderId(deps.db, e.call_id);
  if (!call) return 'retry';
  const conv = getConversation(deps.db, call.conversation_id);
  if (!conv?.address) return { ok: true, dropped: 'invalid_address' };
  if (e.voicemail) deps.db.prepare("UPDATE calls SET facts = json_set(facts, '$.voicemail', json('true')), updated_at = ? WHERE id = ?").run(nowIso(), call.id);
  const agentCall = call.state !== 'ended' && call.handled_by === 'agent' && !call.forwarded && call.answered_by !== 'desk' && call.answered_by !== 'voicemail';
  // The assistant never answers a voicemail; a spoken opt-out is the opt-out's alone; FD-15's handlers only on the agent's call.
  const optOut = spokenOptOutLanguage(e.text);
  const handlers = e.voicemail ? [] : optOut !== null ? [spokenOptOut(call, optOut)] : agentCall ? INBOUND_HANDLERS : [];
  const inbound: NormalizedInbound = {
    channel: 'voice',
    from: conv.address,
    to: voiceChannel(deps)?.from ?? '',
    body: e.text,
    subject: null,
    media: [],
    provider_message_id: e.turn_id,
    received_at: e.at,
    kind: 'call_turn',
  };
  const result = handleInbound(deps, inbound, handlers);
  deps.log.info(
    { call_id: call.id, conversation_id: call.conversation_id, message_id: result.message?.id ?? null, outcome: result.duplicate ? 'duplicate' : 'recorded', voicemail: e.voicemail },
    'call turn',
  );
  return result.duplicate ? { ok: true, duplicate: true } : { ok: true };
}

// ───────────── statuses ─────────────

/** An outbound call's first status: the dial's message names the thread; the floors sit just under the dial. */
function recordOutboundCall(db: Db, providerCallId: string): LiveCallRow | null {
  return db
    .transaction(() => {
      const known = callByProviderId(db, providerCallId);
      if (known) return known;
      const dial = findOutboundByProviderId(db, 'voice', providerCallId);
      if (!dial) return null;
      const at = nowIso();
      const f = floors(db, dial.conversation_id);
      const open = isOpenAt(new Date(nowMs()), getPracticeProfile(db));
      const id = Number(
        db
          .prepare(
            `INSERT INTO calls (provider_call_id, conversation_id, direction, after_hours, state, dial_message_id, message_floor, event_floor, turn_floor,
                                started_at, created_at, updated_at)
             VALUES (?, ?, 'outbound', ?, 'ringing', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(providerCallId, dial.conversation_id, open ? 0 : 1, dial.id, dial.id - 1, f.event, f.turn, dial.created_at, at, at).lastInsertRowid,
      );
      addEvent(db, dial.conversation_id, 'call_started', { call_id: id, direction: 'outbound' }, SYSTEM, at);
      return callByProviderId(db, providerCallId);
    })
    .immediate();
}

/** In progress: who picked up. A person or a machine on an outbound call is the agent's, unless the thread has one live. */
function answer(deps: AppDeps, call: LiveCallRow, by: AnsweredBy): LiveCallRow | null {
  const { db } = deps;
  return db
    .transaction(() => {
      const at = nowIso();
      let handledBy = call.handled_by;
      if (call.direction === 'inbound' && by === 'desk' && handledBy === null) handledBy = 'staff';
      if (call.direction === 'outbound' && (by === 'person' || by === 'machine')) {
        const other = db.prepare("SELECT 1 FROM calls WHERE conversation_id = ? AND id != ? AND state != 'ended' AND handled_by = 'agent'").get(call.conversation_id, call.id);
        handledBy = other ? null : 'agent';
      }
      const changed = db
        .prepare(
          `UPDATE calls SET state = 'in_progress', answered_by = ?, answered_at = COALESCE(answered_at, ?), handled_by = ?, updated_at = ?
            WHERE id = ? AND state != 'ended'`,
        )
        .run(by, at, handledBy, at, call.id).changes;
      if (changed === 0) return null;
      if (call.direction === 'outbound' && call.dial_message_id !== null && (by === 'person' || by === 'machine')) setDelivery(db, call.dial_message_id, 'delivered');
      return callByProviderId(db, call.provider_call_id);
    })
    .immediate();
}

/** A machine answered a dial: the voicemail line, with the linked patient's first name and nothing about care, then the hang-up. */
async function leaveVoicemail(deps: AppDeps, call: LiveCallRow): Promise<void> {
  const conv = getConversation(deps.db, call.conversation_id);
  const firstName = conv?.patient_id ? (getCrmPatient(deps.db, conv.patient_id)?.first_name ?? null) : null;
  const said = await speak(deps, call, callLine('voicemail', 'en', lineVars(deps, firstName)), 'voicemail');
  deps.log.info({ call_id: call.id, conversation_id: call.conversation_id, outcome: said.outcome }, 'call voicemail line');
  await hangUpCall(deps, call);
}

export function onStatus(deps: AppDeps, e: Status): CallEventAnswer {
  const known = callByProviderId(deps.db, e.call_id) ?? recordOutboundCall(deps.db, e.call_id);
  if (!known) return 'retry';
  const ids = { call_id: known.id, conversation_id: known.conversation_id, state: e.state };
  if (known.state === 'ended') {
    deps.log.info({ ...ids, outcome: 'already_ended' }, 'call status');
    return { ok: true };
  }
  if (e.state === 'ended') {
    const end: CallEnd = { end_reason: e.end_reason ?? 'completed', duration_s: e.duration_s, answered_by: e.answered_by ?? known.answered_by };
    track(deps, ids, async () => {
      await finishCall(deps, known.id, end);
    });
    deps.log.info({ ...ids, outcome: 'ending' }, 'call status');
    return { ok: true };
  }
  if (e.state === 'in_progress' && e.answered_by !== null) {
    const moved = answer(deps, known, e.answered_by);
    deps.log.info({ ...ids, answered_by: e.answered_by, outcome: moved ? 'answered' : 'unchanged' }, 'call status');
    if (moved && moved.direction === 'outbound') {
      if (moved.handled_by === null) track(deps, ids, () => hangUpCall(deps, moved).then(() => undefined));
      else if (e.answered_by === 'machine') track(deps, ids, () => leaveVoicemail(deps, moved));
    }
    return { ok: true };
  }
  deps.log.info({ ...ids, outcome: 'noted' }, 'call status');
  return { ok: true };
}
