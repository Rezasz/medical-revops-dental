import { randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import {
  VoiceDialRequest,
  VoiceSayRequest,
  VoiceText,
  callDurationS,
  type AnsweredBy,
  type CallState,
  type EndReason,
  type HungUpBy,
} from '../../integrations/contracts/mockVoice.js';
import { E164 } from '../../integrations/contracts/mockProvider.js';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import { nowIso, realNowMs } from '../../lib/clock.js';
import type { MockContext } from '../app.js';
import { enqueueEvent, newId } from '../messaging/outbox.js';
import { NEW_CALLERS, expandLines, scriptByKey, type CallerIdentity } from './scripts.js';

// The state machine of the mock voice provider. A call is a document in the mocks store, and every timed step is a
// real-millisecond deadline on it, run by `advanceCalls` on the voice module's poll: there is no in-memory timer, so a
// reset (which clears the store) leaves nothing to fire. The simulator module calls these functions with its own
// context, which is why they take the store and not the voice module's state.
//
// Time is read two ways. Deadlines use `realNowMs()`, so the demo's jump (`POST /admin/clock`) neither fires a call's
// step nor delays it. Everything a call or an event carries as a time is `nowIso()`, practice time.
//
// Logs carry call ids, states, reasons and error classes: never a number, a name or turn text.

export interface VoiceTimings {
  /** How long an inbound call waits for the app to answer or forward it, before the provider forwards it. */
  decideMs: number;
  deskAnswerMs: number;
  deskRingMs: number;
  /** How long an outbound call rings (no answer, or an `ask` call nobody chose for). */
  ringMs: number;
  /** A scripted caller's pause after each agent turn. */
  scriptDelayMs: number;
  maxCallMs: number;
  pollMs: number;
}

export const DEFAULT_VOICE_TIMINGS: VoiceTimings = {
  decideMs: 10_000,
  deskAnswerMs: 3_000,
  deskRingMs: 20_000,
  ringMs: 30_000,
  scriptDelayMs: 1_500,
  maxCallMs: 900_000,
  pollMs: 250,
};

/** A scripted caller hangs up this long after the front desk answers. */
const DESK_HANGUP_MS = 5_000;
const MAX_TURNS = 200;
const MAX_LIVE_CALLS = 20;

export type CalleeMode = 'ask' | 'person' | 'machine' | 'no_answer' | 'busy' | 'fail';
export const CALLEE_MODES = ['ask', 'person', 'machine', 'no_answer', 'busy', 'fail'] as const;

export interface MockCall {
  id: string;
  direction: 'inbound' | 'outbound';
  from: string;
  to: string;
  state: 'queued' | CallState;
  answered_by: AnsweredBy | null;
  end_reason: EndReason | null;
  hung_up_by: HungUpBy | null;
  desk: 'free' | 'busy';
  script: string | null;
  patient_id: string | null;
  client_ref: string | null;
  /** Outbound: what the app said in the dial, held until a person picks up. */
  opening: string | null;
  turns: { id: string; speaker: 'agent' | 'caller'; text: string; at: string; voicemail: boolean }[];
  /** Real milliseconds the front desk was connected: counted into the duration at the end. */
  desk_ms: number;
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  duration_s: number | null;
  /** The real-time deadline (ms) of the call's next timed step, or null. */
  due_ms: number | null;
}

export class VoiceStateError extends Error {
  readonly code: 'not_found' | 'not_in_progress' | 'turn_limit' | 'too_many_calls';
  constructor(code: VoiceStateError['code']) {
    super(code);
    this.name = 'VoiceStateError';
    this.code = code;
  }
}

type Step = 'ring' | 'resolve' | 'ask' | 'ring_out' | 'decide' | 'desk_answer' | 'desk_ring' | 'script' | 'desk_hangup';

/** What the provider keeps about a call beyond what it shows. */
interface Run {
  step: Step | null;
  /** The real-time deadline of `maxCallMs`, set when the call first goes live. */
  max_at_ms: number | null;
  /** Real time the front desk picked up, while it is connected. */
  desk_since_ms: number | null;
  /** The call is being put through to the front desk: nobody can speak on it. */
  forwarding: boolean;
  /** A scripted caller's lines, with the patient's details already in, and how many it has said. */
  lines: string[] | null;
  cursor: number;
  say_refs: Record<string, string>;
}

type StoredCall = MockCall & { run: Run };

const CALL_KIND = 'voice.call';
const CONFIG_KIND = 'voice.config';
const CALLEE_KIND = 'voice.callee';
const SEQ_KIND = 'voice.seq';

// ------------------------------------------------------------------------------------------------------ settings

export function timingsOf(ctx: MockContext): VoiceTimings {
  return { ...DEFAULT_VOICE_TIMINGS, ...ctx.store.get<Partial<VoiceTimings>>(CONFIG_KIND, 'timings') };
}

/** The voice module writes its overrides here when it registers and after every reset, so the simulator's context sees them. */
export function saveTimings(ctx: MockContext, overrides: Partial<VoiceTimings>): void {
  ctx.store.put<Partial<VoiceTimings>>(CONFIG_KIND, 'timings', overrides);
}

export function getDesk(ctx: MockContext): 'free' | 'busy' {
  return ctx.store.get<{ state: 'free' | 'busy' }>(CONFIG_KIND, 'desk')?.state ?? 'free';
}

export function setDesk(ctx: MockContext, state: 'free' | 'busy'): void {
  ctx.store.put(CONFIG_KIND, 'desk', { state });
}

interface Callee {
  phone: string;
  mode: CalleeMode;
  script: string | null;
}

export function listCallees(ctx: MockContext): Callee[] {
  return ctx.store.list<Callee>(CALLEE_KIND);
}

export function setCallee(ctx: MockContext, phone: string, mode: CalleeMode, script?: string): void {
  const number = E164.parse(phone);
  if (script !== undefined && scriptByKey(script, 'outbound') === null) throw new VoiceStateError('not_found');
  ctx.store.put<Callee>(CALLEE_KIND, number, { phone: number, mode, script: script ?? null });
}

// ---------------------------------------------------------------------------------------------------- documents

function loadCall(ctx: MockContext, id: string): StoredCall {
  const call = ctx.store.get<StoredCall>(CALL_KIND, id);
  if (!call) throw new VoiceStateError('not_found');
  return call;
}

function save(ctx: MockContext, call: StoredCall): void {
  ctx.store.put<StoredCall>(CALL_KIND, call.id, call);
}

function publicCall(call: StoredCall): MockCall {
  const { run: _run, ...shown } = call;
  return shown;
}

/** Newest first; `party` matches either end of the call. */
export function listMockCalls(ctx: MockContext, filter: { party?: string } = {}): MockCall[] {
  return ctx.store
    .list<StoredCall>(CALL_KIND)
    .filter((c) => filter.party === undefined || c.from === filter.party || c.to === filter.party)
    .reverse()
    .map(publicCall);
}

function newCallId(ctx: MockContext): string {
  const n = (ctx.store.get<{ n: number }>(SEQ_KIND, 'n')?.n ?? 0) + 1;
  ctx.store.put(SEQ_KIND, 'n', { n });
  // Ordered by number so the store lists calls oldest first; the tail keeps ids unique across resets.
  return `call_${String(n).padStart(8, '0')}${randomBytes(4).toString('hex')}`;
}

function setStep(call: StoredCall, step: Step | null, delayMs: number): void {
  call.run.step = step;
  call.due_ms = step === null ? null : realNowMs() + delayMs;
}

function practiceOf(ctx: MockContext): Practice {
  const practice = ctx.store.get<Practice>('practice', 'practice');
  if (!practice) throw new VoiceStateError('not_found');
  return practice;
}

function liveCount(ctx: MockContext): number {
  return ctx.store.list<StoredCall>(CALL_KIND).filter((c) => c.state !== 'ended').length;
}

function logState(ctx: MockContext, call: StoredCall, reason?: EndReason): void {
  ctx.log.debug({ call: call.id, state: call.state, answeredBy: call.answered_by, reason }, 'call state');
}

// ------------------------------------------------------------------------------------------------------ events

function queueStatus(ctx: MockContext, call: StoredCall): void {
  if (call.state === 'queued') return;
  enqueueEvent(ctx, 'voice', {
    type: 'voice.call.status',
    call_id: call.id,
    state: call.state,
    answered_by: call.answered_by,
    end_reason: call.end_reason,
    hung_up_by: call.hung_up_by,
    duration_s: call.duration_s,
    at: nowIso(),
  });
  logState(ctx, call, call.end_reason ?? undefined);
}

function addTurn(call: StoredCall, speaker: 'agent' | 'caller', text: string, voicemail: boolean): MockCall['turns'][number] {
  if (call.turns.length >= MAX_TURNS) throw new VoiceStateError('turn_limit');
  const turn = { id: newId('turn'), speaker, text, at: nowIso(), voicemail };
  call.turns.push(turn);
  return turn;
}

// -------------------------------------------------------------------------------------------------- transitions

function goLive(ctx: MockContext, call: StoredCall, by: AnsweredBy): void {
  call.state = 'in_progress';
  call.answered_by = by;
  call.answered_at ??= nowIso();
  call.run.forwarding = false;
  call.run.max_at_ms ??= realNowMs() + timingsOf(ctx).maxCallMs;
  setStep(call, null, 0);
  queueStatus(ctx, call);
}

function endCall(ctx: MockContext, call: StoredCall, reason: EndReason, by: HungUpBy | null): void {
  if (call.state === 'ended') return;
  // The desk's real connected time joins the words; typing and model time never do.
  if (call.run.desk_since_ms !== null) call.desk_ms += Math.max(0, realNowMs() - call.run.desk_since_ms);
  call.run.desk_since_ms = null;
  call.state = 'ended';
  call.end_reason = reason;
  call.hung_up_by = by;
  call.ended_at = nowIso();
  call.duration_s = callDurationS(call.turns, call.desk_ms);
  setStep(call, null, 0);
  save(ctx, call);
  queueStatus(ctx, call);
}

/** The agent, or a provider rule, puts the call through to the front desk: free answers, busy rings out to the box. */
function startForward(ctx: MockContext, call: StoredCall): void {
  const t = timingsOf(ctx);
  call.desk = getDesk(ctx);
  call.run.forwarding = true;
  if (call.desk === 'free') setStep(call, 'desk_answer', t.deskAnswerMs);
  else setStep(call, 'desk_ring', t.deskRingMs);
  save(ctx, call);
}

function afterAgentTurn(ctx: MockContext, call: StoredCall): void {
  if (call.run.lines !== null) setStep(call, 'script', timingsOf(ctx).scriptDelayMs);
}

/** A caller's turn: stored, and queued for the app. A turn left in the box ends the call. */
function takeCallerTurn(ctx: MockContext, call: StoredCall, text: string): MockCall['turns'][number] {
  const voicemail = call.answered_by === 'voicemail';
  const turn = addTurn(call, 'caller', text, voicemail);
  save(ctx, call);
  enqueueEvent(ctx, 'voice', { type: 'voice.call.turn', call_id: call.id, turn_id: turn.id, text, voicemail, at: turn.at });
  if (voicemail) endCall(ctx, call, 'voicemail', 'caller');
  return turn;
}

// ------------------------------------------------------------------------------------------------------ people

/** A caller who is not a patient on file is one of the invented people, the same one for the same number. */
function newCallerFor(phone: string): CallerIdentity {
  const digits = Number(phone.replace(/\D/g, '').slice(-4));
  return NEW_CALLERS[digits % NEW_CALLERS.length] as CallerIdentity;
}

function patientByPhone(ctx: MockContext, phone: string): Patient | null {
  return ctx.store.list<Patient>('patient').find((p) => p.phone === phone) ?? null;
}

/** The script's lines with the person in, each held to the turn cap: a long name cannot make a long turn. */
function linesFor(scriptKey: string, direction: 'inbound' | 'outbound', who: CallerIdentity): string[] {
  const script = scriptByKey(scriptKey, direction);
  if (!script) throw new VoiceStateError('not_found');
  return expandLines(script, who).map((line) => VoiceText.parse(line));
}

const PHONE_POOL = ['602', '480', '623', '520'].flatMap((area) => Array.from({ length: 100 }, (_, n) => `+1${area}55501${String(n).padStart(2, '0')}`));

/** A fictional number for a new caller: never a patient's, never the practice's, so the app cannot match it to anyone. */
export function newCallerNumber(ctx: MockContext): string {
  const taken = new Set<string | null>([practiceOf(ctx).phone, ...ctx.store.list<Patient>('patient').map((p) => p.phone)]);
  const pool = PHONE_POOL.filter((n) => !taken.has(n));
  const pick = pool[randomInt(pool.length)];
  if (pick === undefined) throw new VoiceStateError('too_many_calls');
  return pick;
}

// ------------------------------------------------------------------------------------------------- the caller

const InboundInput = z.object({ from: E164, script: z.string().max(64).optional(), patient_id: z.string().max(64).optional() }).strict();

/** A caller dials the practice. Throws `ZodError` before anything is stored or queued on bad input. */
export function simulateInboundCall(ctx: MockContext, raw: { from: string; script?: string; patient_id?: string }): { id: string } {
  const input = InboundInput.parse(raw);
  const practice = practiceOf(ctx);
  let who: CallerIdentity = newCallerFor(input.from);
  let patientId: string | null = null;
  if (input.patient_id !== undefined) {
    const patient = ctx.store.get<Patient>('patient', input.patient_id);
    if (!patient) throw new VoiceStateError('not_found');
    who = patient;
    patientId = patient.id;
  }
  const lines = input.script === undefined ? null : linesFor(input.script, 'inbound', who);
  if (liveCount(ctx) >= MAX_LIVE_CALLS) throw new VoiceStateError('too_many_calls');

  return ctx.store.transaction(() => {
    const t = timingsOf(ctx);
    const call: StoredCall = {
      id: newCallId(ctx),
      direction: 'inbound',
      from: input.from,
      to: practice.phone,
      state: 'ringing',
      answered_by: null,
      end_reason: null,
      hung_up_by: null,
      desk: getDesk(ctx),
      script: input.script ?? null,
      patient_id: patientId,
      client_ref: null,
      opening: null,
      turns: [],
      desk_ms: 0,
      started_at: nowIso(),
      answered_at: null,
      ended_at: null,
      duration_s: null,
      due_ms: null,
      run: { step: null, max_at_ms: null, desk_since_ms: null, forwarding: false, lines, cursor: 0, say_refs: {} },
    };
    setStep(call, 'decide', t.decideMs);
    save(ctx, call);
    enqueueEvent(ctx, 'voice', { type: 'voice.call.incoming', call_id: call.id, from: call.from, to: call.to, desk: call.desk, at: call.started_at });
    logState(ctx, call);
    return { id: call.id };
  });
}

/** The caller speaks: taken while the agent or a person is on the call, or by the box. Over 1,600 characters is a `ZodError`. */
export function callerSays(ctx: MockContext, callId: string, text: string): { id: string } {
  const clean = VoiceText.parse(text);
  return ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    const heard = call.state === 'in_progress' && !call.run.forwarding && ['agent', 'person', 'voicemail'].includes(call.answered_by ?? '');
    if (!heard) throw new VoiceStateError('not_in_progress');
    return { id: takeCallerTurn(ctx, call, clean).id };
  });
}

export function callerHangsUp(ctx: MockContext, callId: string): void {
  ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    if (call.state !== 'ringing' && call.state !== 'in_progress') throw new VoiceStateError('not_in_progress');
    endCall(ctx, call, 'completed', 'caller');
  });
}

/** The person (or the box) answers a ringing outbound call that was waiting for a choice. */
export function answerOutbound(ctx: MockContext, callId: string, as: 'person' | 'machine' | 'decline', script?: string): void {
  ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    if (call.direction !== 'outbound' || call.state !== 'ringing' || call.run.step !== 'ask') throw new VoiceStateError('not_in_progress');
    pickUp(ctx, call, as, script ?? call.script);
  });
}

function pickUp(ctx: MockContext, call: StoredCall, as: 'person' | 'machine' | 'decline', scriptKey: string | null): void {
  if (as === 'decline') {
    endCall(ctx, call, 'busy', 'caller');
    return;
  }
  if (as === 'machine') {
    goLive(ctx, call, 'machine');
    save(ctx, call);
    return;
  }
  // Built first: a script that cannot be spoken must not leave a half-answered call.
  const who: CallerIdentity = (patientByPhone(ctx, call.to) as CallerIdentity | null) ?? newCallerFor(call.to);
  const lines = scriptKey === null ? null : linesFor(scriptKey, 'outbound', who);
  call.script = scriptKey;
  call.run.lines = lines;
  call.run.cursor = 0;
  goLive(ctx, call, 'person');
  // Only a person hears the opening.
  if (call.opening !== null) addTurn(call, 'agent', call.opening, false);
  afterAgentTurn(ctx, call);
  save(ctx, call);
}

// ------------------------------------------------------------------------------------------------- the provider

/** `POST /voice/v1/calls`. A repeated `client_ref` returns the first call and dials nothing. */
export function placeOutboundCall(ctx: MockContext, raw: unknown): { id: string } {
  const input = VoiceDialRequest.parse(raw);
  return ctx.store.transaction(() => {
    if (input.client_ref !== undefined) {
      const first = ctx.store.list<StoredCall>(CALL_KIND).find((c) => c.direction === 'outbound' && c.client_ref === input.client_ref);
      if (first) return { id: first.id };
    }
    if (liveCount(ctx) >= MAX_LIVE_CALLS) throw new VoiceStateError('too_many_calls');
    const call: StoredCall = {
      id: newCallId(ctx),
      direction: 'outbound',
      from: input.from,
      to: input.to,
      state: 'queued',
      answered_by: null,
      end_reason: null,
      hung_up_by: null,
      desk: getDesk(ctx),
      script: null,
      patient_id: patientByPhone(ctx, input.to)?.id ?? null,
      client_ref: input.client_ref ?? null,
      opening: input.say,
      turns: [],
      desk_ms: 0,
      started_at: nowIso(),
      answered_at: null,
      ended_at: null,
      duration_s: null,
      due_ms: null,
      run: { step: null, max_at_ms: null, desk_since_ms: null, forwarding: false, lines: null, cursor: 0, say_refs: {} },
    };
    // It rings on the next poll.
    setStep(call, 'ring', 0);
    save(ctx, call);
    logState(ctx, call);
    return { id: call.id };
  });
}

/** `POST /voice/v1/calls/:id/say`. On a ringing inbound call the first say answers it. */
export function agentSay(ctx: MockContext, callId: string, raw: unknown): { id: string } {
  const input = VoiceSayRequest.parse(raw);
  return ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    const earlier = input.client_ref === undefined ? undefined : call.run.say_refs[input.client_ref];
    if (earlier !== undefined) return { id: earlier };

    const answers = call.direction === 'inbound' && call.state === 'ringing' && !call.run.forwarding;
    const spoken = call.state === 'in_progress' && !call.run.forwarding && ['agent', 'person', 'machine'].includes(call.answered_by ?? '');
    if (!answers && !spoken) throw new VoiceStateError('not_in_progress');
    if (call.turns.length >= MAX_TURNS) throw new VoiceStateError('turn_limit');

    if (answers) goLive(ctx, call, 'agent');
    const turn = addTurn(call, 'agent', input.text, false);
    if (input.client_ref !== undefined) call.run.say_refs[input.client_ref] = turn.id;
    afterAgentTurn(ctx, call);
    save(ctx, call);
    return { id: turn.id };
  });
}

/** `POST /voice/v1/calls/:id/forward`: a ringing inbound call, or a live one with the agent, goes to the front desk. */
export function agentForward(ctx: MockContext, callId: string): void {
  ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    const ok = call.direction === 'inbound' && !call.run.forwarding && (call.state === 'ringing' || (call.state === 'in_progress' && call.answered_by === 'agent'));
    if (!ok) throw new VoiceStateError('not_in_progress');
    startForward(ctx, call);
  });
}

/** `POST /voice/v1/calls/:id/hangup`. */
export function agentHangUp(ctx: MockContext, callId: string): void {
  ctx.store.transaction(() => {
    const call = loadCall(ctx, callId);
    if (call.state === 'ended') throw new VoiceStateError('not_in_progress');
    endCall(ctx, call, 'completed', 'practice');
  });
}

// --------------------------------------------------------------------------------------------------- deadlines

/** Runs each call's next timed step if it is due: one step a call a pass. Called on every poll, and by tests. */
export function advanceCalls(ctx: MockContext): void {
  for (const listed of ctx.store.list<StoredCall>(CALL_KIND)) {
    if (listed.state === 'ended') continue;
    try {
      ctx.store.transaction(() => runStep(ctx, listed.id));
    } catch (err) {
      ctx.log.error({ call: listed.id, errClass: err instanceof Error ? err.constructor.name : typeof err }, 'call step failed');
      // A step that cannot run (a script that cannot be spoken) must not leave the call stuck for good.
      ctx.store.transaction(() => {
        const call = ctx.store.get<StoredCall>(CALL_KIND, listed.id);
        if (call && call.state !== 'ended') endCall(ctx, call, 'failed', 'provider');
      });
    }
  }
}

function runStep(ctx: MockContext, id: string): void {
  const call = ctx.store.get<StoredCall>(CALL_KIND, id);
  if (!call || call.state === 'ended') return;
  const now = realNowMs();
  if (call.state === 'in_progress' && call.run.max_at_ms !== null && now >= call.run.max_at_ms) {
    endCall(ctx, call, 'completed', 'provider');
    return;
  }
  if (call.run.step === null || call.due_ms === null || now < call.due_ms) return;
  const t = timingsOf(ctx);

  switch (call.run.step) {
    case 'ring':
      call.state = 'ringing';
      setStep(call, 'resolve', 0);
      save(ctx, call);
      queueStatus(ctx, call);
      return;
    case 'resolve': {
      const callee = ctx.store.get<Callee>(CALLEE_KIND, call.to) ?? { phone: call.to, mode: 'ask' as const, script: null };
      switch (callee.mode) {
        case 'person':
          pickUp(ctx, call, 'person', callee.script);
          return;
        case 'machine':
          pickUp(ctx, call, 'machine', null);
          return;
        case 'busy':
          endCall(ctx, call, 'busy', null);
          return;
        case 'fail':
          endCall(ctx, call, 'failed', null);
          return;
        case 'no_answer':
          setStep(call, 'ring_out', t.ringMs);
          break;
        case 'ask':
          // The simulator's page may choose; if nobody does, the machine takes it.
          call.script = callee.script;
          setStep(call, 'ask', t.ringMs);
          break;
      }
      save(ctx, call);
      return;
    }
    case 'ask':
      pickUp(ctx, call, 'machine', null);
      return;
    case 'ring_out':
      endCall(ctx, call, 'no_answer', null);
      return;
    case 'decide':
      // No decision: a caller always reaches a person or the voicemail box, whatever the app does.
      startForward(ctx, call);
      return;
    case 'desk_answer':
      goLive(ctx, call, 'desk');
      call.run.desk_since_ms = now;
      if (call.run.lines !== null) setStep(call, 'desk_hangup', DESK_HANGUP_MS);
      save(ctx, call);
      return;
    case 'desk_ring':
      goLive(ctx, call, 'voicemail');
      if (call.run.lines !== null) setStep(call, 'script', t.scriptDelayMs);
      save(ctx, call);
      return;
    case 'desk_hangup':
      endCall(ctx, call, 'completed', 'caller');
      return;
    case 'script': {
      const lines = call.run.lines;
      setStep(call, null, 0);
      if (lines === null) {
        save(ctx, call);
        return;
      }
      const line = lines[call.run.cursor];
      if (line === undefined) {
        // It has said everything and the agent has answered its last line: it hangs up.
        endCall(ctx, call, 'completed', 'caller');
        return;
      }
      call.run.cursor += 1;
      takeCallerTurn(ctx, call, line);
      return;
    }
  }
}
