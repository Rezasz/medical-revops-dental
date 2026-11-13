// A call's turns (FD-64, spec §6.10). services.ts sets deps.assistant to this runner: a voice thread with a live agent
// call goes through FD-30's runTurn, then the pure afterTurn decides whether the call goes on, is put through to the
// front desk, or ends; every other thread goes to the engine unchanged. The lines it speaks go through the gate as
// replies into the call, author `system`; forward and hang-up go through the voice channel's call control, which only
// calls/ asks for (calls.attack.test.ts). Logs carry call ids, conversation ids, outcomes and error classes.

import type { AssistantEngine } from '../assistant/engine.js';
import type { Lang } from '../assistant/guardrails/detect.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import type { AssistantService } from '../assistant/trigger.js';
import { ChannelError, type VoiceControl } from '../channels/types.js';
import type { CallDirection, GateDecision, TurnResult } from '../contracts.js';
import type { AnsweredBy } from '../integrations/contracts/mockVoice.js';
import { getConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { sendThroughGate } from '../gate/gate.js';
import { nowMs } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { callLine, type CallLineKey } from './texts.js';

/** The calls row the runner and the events read: the provider's id, the thread, and who has the call. */
export interface LiveCallRow {
  id: number;
  provider_call_id: string;
  conversation_id: number;
  direction: CallDirection;
  handled_by: 'agent' | 'staff' | null;
  answered_by: AnsweredBy | null;
  state: 'ringing' | 'in_progress' | 'ended';
  dial_message_id: number | null;
  forwarded: boolean;
}

const LIVE_COLUMNS = `id, provider_call_id, conversation_id, direction, handled_by, answered_by, state, dial_message_id,
  COALESCE(json_extract(facts, '$.forwarded'), 0) AS forwarded`;

function toLive(row: (Omit<LiveCallRow, 'forwarded'> & { forwarded: number }) | undefined): LiveCallRow | null {
  return row ? { ...row, forwarded: row.forwarded === 1 } : null;
}

/** The thread's call the agent has: not ended, not put through to the desk, not picked up by the desk or the box. */
export function liveAgentCall(db: Db, conversationId: number): LiveCallRow | null {
  return toLive(
    db
      .prepare(
        `SELECT ${LIVE_COLUMNS} FROM calls WHERE conversation_id = ? AND state != 'ended' AND handled_by = 'agent'
           AND COALESCE(json_extract(facts, '$.forwarded'), 0) != 1 AND COALESCE(answered_by, '') NOT IN ('desk', 'voicemail')
         ORDER BY id DESC LIMIT 1`,
      )
      .get(conversationId) as (Omit<LiveCallRow, 'forwarded'> & { forwarded: number }) | undefined,
  );
}

export function callByProviderId(db: Db, providerCallId: string): LiveCallRow | null {
  return toLive(db.prepare(`SELECT ${LIVE_COLUMNS} FROM calls WHERE provider_call_id = ?`).get(providerCallId) as (Omit<LiveCallRow, 'forwarded'> & { forwarded: number }) | undefined);
}

/** What happens to the call after a turn (the contract's table, with decisions 5 and 6). */
export type AfterTurn = { kind: 'continue' } | { kind: 'end'; line: CallLineKey; then: 'forward' | 'hangup' };

interface HandoffStep {
  via?: unknown;
  paused?: unknown;
}

/**
 * Pure. Which hand-off the turn made comes from its `handoff` steps, never from the reply's text. An urgent hand-off or
 * a person request moves the call: to the desk while open, never on an outbound call (the provider forwards inbound
 * calls only), and to a callback when closed. Any other hand-off that pauses, and a blocked, failed, drafted or
 * opted-out turn, end the call with the goodbye.
 */
export function afterTurn(r: Pick<TurnResult, 'outcome' | 'steps'>, f: { open: boolean; direction: CallDirection }): AfterTurn {
  const handoffs = r.steps.filter((s) => s.kind === 'handoff').map((s) => (s.detail ?? {}) as HandoffStep);
  const goodbye: AfterTurn = { kind: 'end', line: f.direction === 'outbound' ? 'goodbye_outbound' : 'goodbye', then: 'hangup' };
  if (handoffs.some((h) => h.via === 'card:emergency' || h.via === 'card:person_request')) {
    if (!f.open) return { kind: 'end', line: 'closed', then: 'hangup' };
    if (f.direction === 'outbound') return { kind: 'end', line: 'callback', then: 'hangup' };
    return { kind: 'end', line: 'transfer', then: 'forward' };
  }
  if (r.outcome === 'blocked' || r.outcome === 'failed' || r.outcome === 'drafted' || r.outcome === 'opted_out') return goodbye;
  if (handoffs.some((h) => h.paused === true)) return goodbye;
  return { kind: 'continue' };
}

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

/** The voice channel's call control, or null with no enabled voice channel. Only calls/ asks for it. */
export function callControl(deps: Pick<AppDeps, 'channels'>): VoiceControl | null {
  return deps.channels.voiceControl?.() ?? null;
}

/** A line spoken into the call through the gate, author `system`; the key makes a repeat send nothing. */
export function speak(deps: AppDeps, call: Pick<LiveCallRow, 'id' | 'conversation_id'>, body: string, key: string): Promise<GateDecision> {
  return sendThroughGate(deps, { conversationId: call.conversation_id, content: { body }, author: { kind: 'system' }, kind: 'reply', client_ref: `call:${call.id}:${key}` });
}

/**
 * Puts an inbound call through to the front desk. A transfer by the agent is written on the row first, so the gate
 * stops the agent's turns and the outcome counts it; a call the agent never took is only routed.
 */
export async function forwardCall(
  deps: AppDeps,
  call: Pick<LiveCallRow, 'id' | 'provider_call_id' | 'conversation_id'>,
  o: { transfer: boolean },
  signal?: AbortSignal,
): Promise<boolean> {
  if (o.transfer) {
    deps.db
      .prepare("UPDATE calls SET facts = json_set(facts, '$.forwarded', json('true')), updated_at = ? WHERE id = ? AND state != 'ended'")
      .run(new Date(nowMs()).toISOString(), call.id);
  }
  return control(deps, call, 'forward', signal);
}

export function hangUpCall(deps: AppDeps, call: Pick<LiveCallRow, 'id' | 'provider_call_id' | 'conversation_id'>, signal?: AbortSignal): Promise<boolean> {
  return control(deps, call, 'hangup', signal);
}

/** A failure is logged by code and class: the provider still rings the desk after its decide time, or ends the call. */
async function control(deps: AppDeps, call: Pick<LiveCallRow, 'id' | 'provider_call_id' | 'conversation_id'>, action: 'forward' | 'hangup', signal?: AbortSignal): Promise<boolean> {
  const ids = { call_id: call.id, conversation_id: call.conversation_id, action };
  const voice = callControl(deps);
  if (!voice) {
    deps.log.warn({ ...ids, outcome: 'not_configured' }, 'call control');
    return false;
  }
  try {
    await voice[action](call.provider_call_id, signal);
    deps.log.info({ ...ids, outcome: 'done' }, 'call control');
    return true;
  } catch (err) {
    deps.log.warn({ ...ids, outcome: 'failed', code: err instanceof ChannelError ? err.code : null, err_class: classOf(err) }, 'call control');
    return false;
  }
}

/** The words a call's own lines are filled with: the human contact's first name, the practice's name and number. */
export function lineVars(deps: Pick<AppDeps, 'db'>, firstName?: string | null): Parameters<typeof callLine>[2] {
  const profile = getPracticeProfile(deps.db);
  return { humanName: humanFirstName(getAssistantSettings(deps.db)), practiceName: profile.name, practicePhone: readablePhone(profile.phone), firstName: firstName ?? null };
}

function turnLanguage(db: Db, turnId: number): Lang {
  return db.prepare('SELECT language FROM assistant_turns WHERE id = ?').pluck().get(turnId) === 'es' ? 'es' : 'en';
}

/** Speaks the closing line, then forwards or hangs up. A forward or hang-up that fails is logged. */
async function endAfterTurn(deps: AppDeps, call: LiveCallRow, next: Extract<AfterTurn, { kind: 'end' }>, lang: Lang, turnId: number, signal: AbortSignal): Promise<void> {
  const decision = await speak(deps, call, callLine(next.line, lang, lineVars(deps)), `turn:${turnId}:${next.line}`);
  deps.log.info({ call_id: call.id, conversation_id: call.conversation_id, line: next.line, outcome: decision.outcome, then: next.then }, 'call after turn');
  if (next.then === 'forward') await forwardCall(deps, call, { transfer: true }, signal);
  else await hangUpCall(deps, call, signal);
}

/** deps.assistant: voice threads through the call's runner, the rest straight to the engine. */
export function createCallRunner(deps: AppDeps, engine: AssistantEngine): AssistantService {
  return {
    async onConversation(conversationId, signal) {
      const c = getConversation(deps.db, conversationId);
      if (c?.channel !== 'voice') return engine.onConversation(conversationId, signal);
      // A caller's words after the call went to the desk, or ended, get no turn.
      const call = liveAgentCall(deps.db, conversationId);
      if (!call) {
        deps.log.info({ conversation_id: conversationId, outcome: 'no_agent_call' }, 'call turn skipped');
        return;
      }
      const result = await engine.runTurn(conversationId, { signal });
      const open = isOpenAt(new Date(nowMs()), getPracticeProfile(deps.db));
      const next = afterTurn(result, { open, direction: call.direction });
      if (next.kind === 'continue') return;
      await endAfterTurn(deps, call, next, turnLanguage(deps.db, result.turn_id), result.turn_id, signal);
    },
    runDry: (subject, o) => engine.runDry(subject, o),
  };
}
