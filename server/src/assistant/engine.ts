// The assistant's turn (spec §6.6 "Turn flow"; FD-30's rules 1–11 with the consultant's E1–E3): identify the patient,
// run the code guardrails, classify, apply the scenario's policy, check completion in code, run the outbound checks,
// send through the gate and record one trace. The tool loop's rounds, timeout and error mapping are the retired engine's
// (git 67c66e1:server/src/ai/engine.ts). A dry run (rule 11) runs the same steps on a subject the caller holds and sends,
// saves and changes nothing. Logs carry the conversation id, the outcome, error classes and milliseconds only.

import { actionNamed, actionsFor, allowContext } from '../actions/catalog.js';
import { identify, identifyDry } from '../actions/identity.js';
import { MAX_SPAN_DAYS } from '../actions/pms.js';
import { runAction } from '../actions/run.js';
import { slotLabel } from '../actions/slots.js';
import { NOT_BOOKABLE } from '../actions/texts.js';
import {
  MEDIA_TAGS,
  PRACTICE_TIME_ZONE,
  type ActionResult,
  type AssistantSettings,
  type ChatMessage,
  type ChatModel,
  type ChatRequest,
  type ChatResponse,
  type ConversationRow,
  type GateDecision,
  type IsoTime,
  type MessageRow,
  type Policy,
  type Priority,
  type Scenario,
  type ToolDef,
  type TurnOutcome,
  type TurnResult,
} from '../contracts.js';
import { addDraft, addEvent, assistantActive, getConversation, listMessages, updateConversation } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import { listVisits, nextVisitOf } from '../crm/queries.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { isOptedOut, isOptOutWord, isSpanishWord, optOutWordOf, recordOptIn, recordOptOut } from '../gate/optOut.js';
import { sendEmergencyMessage, sendThroughGate } from '../gate/gate.js';
import { now, nowIso, nowMs } from '../lib/clock.js';
import { addDays, localParts } from '../lib/time.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { emergencyDays } from '../scheduling/slots.js';
import { ClassifyError, classifyInbound, classifyOutbound, type Classification, type Writer } from './classify.js';
import { claimsCompletion, mentionsMedia, pickFromOptions, shownOptions } from './complete.js';
import { GUARDRAIL_CARDS, type GuardrailCard } from './guardrails/cards.js';
import { detectInbound, detectOutbound, type Hit, type Lang, type OutboundKey } from './guardrails/detect.js';
import { foldText } from './guardrails/fold.js';
import { fixedMessage, type MessageKey } from './guardrails/messages.js';
import { detectOptOutIntent } from './optOutIntent.js';
import { plainReply } from './plain.js';
import { answersIn, flagSignals, greetingFor, hitSignals, messageLang, place, planFor, withGreeting, type HintResult, type Placement, type Signal } from './policy.js';
import { buildSystemPrompt, FINAL_REPLY_RULE, historyMessages, messageText } from './prompt.js';
import { actionsIn, BUILTIN_ACTIONS, COMPLETING as COMPLETING_ACTIONS, listScenarios } from './scenarios.js';
import { joinAnswers, readAnswer, redFlagQuestion, SCREENING_SCENARIO, screeningAnswers, screeningOpen } from './screening.js';
import { customRuleLines, enabledCards, getAssistantSettings, humanFirstName } from './settings.js';
import { fixedText, HANDOFF_NOTES, mediaNote, NONE_LEFT, type TextKey } from './texts.js';
import { finishTurn, lastActiveScenario, lastInputTo, lastOffer, lastOfferSent, lastPlacedOffer, startTurn, Trace, type ActiveScenario, type Offered, type PlacedOffer } from './trace.js';
import type { AssistantRunner } from './trigger.js';

export const MAX_TOOL_ROUNDS = 5;
export const TURN_TIMEOUT_MS = 60_000;
export const HISTORY_LIMIT = 30;
const REPLY_MAX_TOKENS = 1000;
/** FD-29 signs an offered slot for 30 minutes: an older offer cannot be picked. */
const OFFER_TTL_MS = 30 * 60_000;
/**
 * A thread keeps its active scenario this long after its newest turn that replied in it (FD-161): a day, as a screening
 * stays open after its question (SCREENING_WINDOW_MS), since a patient may answer the assistant's question hours later.
 * Each held reply starts the window again, so a live conversation keeps its scenario for as long as it goes on. Past it,
 * a follow-up the classifier cannot place is the front office's again.
 */
export const SCENARIO_HOLD_MS = 24 * 3_600_000;
/**
 * At most one 911 an hour in a conversation (consultant 3). A patient in trouble often writes again within minutes, and
 * the practice's own 911, quoted back, trips the detector again: the same text each time tells them nothing new, while
 * every emergency still hands off to Clinical.
 */
const EMERGENCY_REPEAT_MS = 60 * 60_000;
/** The 911's text in each language it is sent in, as the gate's emergency send writes it. */
const EMERGENCY_911_BODIES: readonly string[] = (['en', 'es'] as const).map((lang) => fixedMessage('emergency_911', lang, { humanName: '' }));
const ASSISTANT: Actor = { kind: 'assistant' };
const FRONT_OFFICE = 'front_office';
const CLINICAL = 'clinical';
/** The seed's clinical-question scenario: inside an open screening, a confident pick of it gives way (C1b). */
const CLINICAL_QUESTION = 'clinical_question';
/**
 * The seed's post-op check-in (consultant consult 7): inside an open screening, a confident pick of it gives way too.
 * Read alone, the screening's own answers ("No swelling") look like a post-op check-in.
 */
const POST_OP_CHECKIN = 'post_op_checkin';
/** The confident picks that give way to an open screening: these two keys only, never a team or a policy. */
const SCREENING_GIVES_WAY: ReadonlySet<string> = new Set([CLINICAL_QUESTION, POST_OP_CHECKIN]);
/**
 * The seed's reschedule scenario (consultant consult 9's 2a): it can only move a visit that exists, so a confident pick of
 * it by a patient with nothing to move gives way to a hint that names a scenario completing with book_slot.
 */
const RESCHEDULE = 'reschedule';
const COMPLETING: ReadonlySet<string> = new Set(COMPLETING_ACTIONS);
/** A message in these states reached the patient (FD-162); pending, failed and blocked ones did not. */
const READ_STATES: ReadonlySet<string> = new Set(['sent', 'delivered', 'read']);
/** The writes that take a slot (FD-162): after one fails, no other runs in the turn. */
const BOOKING_WRITES: ReadonlySet<string> = new Set(['book_slot', 'reschedule_visit']);
const KEYWORD_CHANNELS: ReadonlySet<string> = new Set(['sms', 'email', 'whatsapp']);
/** fallback_ack spoken into a call (FD-64, F2): nobody can reply to a call, so the team calls back. */
export const VOICE_FALLBACK_ACK: Record<Lang, string> = {
  en: "Sorry, I'm having trouble right now — a team member will call you back shortly.",
  es: 'Lo siento, estoy teniendo problemas en este momento — un miembro del equipo le llamará en breve.',
};
/** The fixed messages' wording for the thread: a call's on voice (F2). */
const wordingOf = (t: { c: ConversationRow }): { voice: boolean } => ({ voice: t.c.channel === 'voice' });

export interface TurnSubject {
  conversation: ConversationRow;
  /** oldest first, at most the last 30 */
  history: MessageRow[];
  input: string[];
  /**
   * The latest successful find_slots of an unsaved subject (negative id), with its turn's time: the store holds no turn
   * for that id, so rule 6 reads this instead (FD-110). The engine counts it only within OFFER_TTL_MS. The scenario and
   * via of the turn that made it, when that turn placed one, are what the pick hint names (FD-129 item 10).
   */
  offered?: { at: IsoTime; options: Offered[]; scenario_key?: string; via?: string };
  /** An unsaved subject's active scenario (FD-161), with its turn's time: the engine counts it only within SCENARIO_HOLD_MS. */
  active?: ActiveScenario & { at: IsoTime };
}

/** One input message: its id when it is a saved message (a real turn), null in a dry run. */
interface InputMessage {
  id: number | null;
  body: string;
  subject: string | null;
}

/** A failed turn (rule 9): the model failed, timed out or was aborted. Carries no text. */
class TurnError extends Error {
  override name = 'TurnError';
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * Why a turn failed, for its log line (FD-129 item 7): codes only, never text. No rounds limit throws today (the loop
 * forces a final round without tools), so `tool_rounds` is the code one would log.
 */
type FailReason = 'empty_reply' | 'tool_rounds' | 'timeout' | 'model_error';
const EMPTY_REPLY = 'empty reply';

/**
 * A dry run on a subject the store holds nothing for (FD-34's negative session id): rules 6 and 8 read the subject, as
 * on its saved twin (rule 11). A real turn, and a dry run on a saved id, read the store.
 */
const unsaved = (t: Turn): boolean => t.dry && t.c.id < 0;

/** The store's rule for "the assistant has spoken", on a history: an assistant out message not blocked or failed. */
const spokeIn = (history: readonly MessageRow[]): boolean =>
  history.some((m) => m.direction === 'out' && m.author_kind === 'assistant' && (m.delivery === null || (m.delivery !== 'blocked' && m.delivery !== 'failed')));

/**
 * What the patient last read from the practice (FD-135, consult 9's 2b): the body of the newest out message that was not
 * blocked or failed, whoever wrote it, as `spokeIn` counts one. '' when none reached them, so no list was read.
 */
const lastSpoken = (history: readonly MessageRow[]): string =>
  history.findLast((m) => m.direction === 'out' && (m.delivery === null || (m.delivery !== 'blocked' && m.delivery !== 'failed')))?.body ?? '';

// ───────────── loading ─────────────

/** The conversation's patient messages and replies, notes and drafts left out, oldest first. */
function conversationMessages(db: Db, conversationId: number): MessageRow[] {
  return listMessages(db, conversationId, { limit: 500 }).filter((m) => m.kind === 'message' || m.kind === 'call_turn');
}

/**
 * Rule 1's floor: the newest of the last outbound message that reached or is reaching the patient and the last input an
 * earlier turn took. Two outbound messages are not an answer: the WhatsApp text request (E2) and a workflow's message,
 * such as a waitlist offer that reached the patient after their message (FD-109). A person's, the assistant's and the
 * system's still are: the keyword handler's confirmation answers a plain STOP, which no turn may take again.
 */
function inputFloor(db: Db, conversationId: number): number {
  const out = db
    .prepare(
      `SELECT max(id) FROM conversation_messages
        WHERE conversation_id = ? AND direction = 'out' AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed'))
          AND author_kind != 'workflow'
          AND id NOT IN (SELECT message_id FROM send_log WHERE client_ref = ? AND message_id IS NOT NULL)`,
    )
    .pluck()
    .get(conversationId, `wa_text_request_${conversationId}`) as number | null;
  return Math.max(out ?? 0, lastInputTo(db, conversationId));
}

function loadTurn(db: Db, conversationId: number): { subject: TurnSubject; input: MessageRow[] } {
  const c = getConversation(db, conversationId);
  if (!c) throw new ConversationError('not_found');
  const all = conversationMessages(db, conversationId);
  const floor = inputFloor(db, conversationId);
  const input = all.filter((m) => m.direction === 'in' && m.id > floor);
  return { subject: { conversation: c, history: all.slice(-HISTORY_LIMIT), input: input.map(messageText) }, input };
}

/** Rule 1's input and the history a real turn reads. */
export function loadSubject(db: Db, conversationId: number): TurnSubject {
  return loadTurn(db, conversationId).subject;
}

// ───────────── media (E2) ─────────────

const TAGS: readonly string[] = [MEDIA_TAGS.image, MEDIA_TAGS.file, MEDIA_TAGS.voice];
const mediaOnly = (body: string): boolean => TAGS.includes(body.trim());
/** A photo or file anywhere, or a voice note with nothing heard. */
const unseenMedia = (body: string): boolean => body.includes(MEDIA_TAGS.image) || body.includes(MEDIA_TAGS.file) || body.trim() === MEDIA_TAGS.voice;

// ───────────── the turn ─────────────

interface Turn {
  dry: boolean;
  c: ConversationRow;
  input: InputMessage[];
  texts: string[];
  history: MessageRow[];
  /** a dry run's held offer (TurnSubject.offered); read only on an unsaved subject */
  held?: TurnSubject['offered'];
  /** a dry run's active scenario (TurnSubject.active); read only on an unsaved subject */
  heldActive?: TurnSubject['active'];
  signal: AbortSignal;
  trace: Trace;
  turnId: number;
  sends: number;
  settings: AssistantSettings;
  cards: readonly GuardrailCard[];
  customRules: readonly string[];
  humanName: string;
  /** the newest message id when the turn started: a staff message after it drops the reply */
  startMaxId: number;
  tokensIn: number | null;
  tokensOut: number | null;
  outcome: TurnOutcome;
  scenarioKey: string | null;
  policy: Policy | null;
  language: string | null;
  reply: string | null;
  /** a staff or business-phone message during the turn dropped its reply (rule 8) */
  dropped: boolean;
  acknowledged: boolean;
  /** an action of the turn was refused as a record the practice system will not book (NOT_BOOKABLE; item 11) */
  notBookable: boolean;
  /** an emergency search that covered both emergency days found no time (FD-136 (a)) */
  noTimeLeft: boolean;
  /**
   * FD-162: the open offer the patient read, the only slots a booking write may take; set when the tool loop starts,
   * emptied when a booking write of the turn fails. Before the loop, none.
   */
  seen: Offered[] | null;
  /** the turn's reply is the no_times text: its searches found no time and the model said nothing (FD-159) */
  noTimeFound: boolean;
  /** set by fail(): the error's class and a reason code, for the turn's log line */
  failure: { err_class: string; reason: FailReason } | null;
}

interface OptOutAsk {
  via: 'keyword' | 'phrase' | 'flag';
  lang: Lang;
  match: string | null;
  messageId: number | null;
}

interface Proposal {
  name: string;
  input: unknown;
  label: string | null;
}

/** The tool loop's answer: the reply, where it came from, and what the turn did. */
interface LoopResult {
  text: string;
  /**
   * 'code': the turn's offers, sent when the final round came back empty (FD-129 item 6), or a registration's own reply
   * in place of a model reply refused as a claim (FD-157)
   */
  source: 'model' | 'say' | 'completion' | 'code';
  proposals: Proposal[];
  completed: boolean;
  /** register_new_patient succeeded this turn (dry under draft, as `completed`) (FD-157) */
  registered: boolean;
  /** the labels of this turn's latest find_slots that offered a time, in its order */
  offers: readonly string[];
}

export interface AssistantEngine extends AssistantRunner {
  runTurn(conversationId: number, o: { signal: AbortSignal }): Promise<TurnResult>;
  runDry(subject: TurnSubject, o: { signal: AbortSignal }): Promise<TurnResult>;
}

export function createAssistantEngine(deps: AppDeps, opts: { turnTimeoutMs?: number } = {}): AssistantEngine {
  const turnTimeoutMs = opts.turnTimeoutMs ?? TURN_TIMEOUT_MS;

  // ───── model calls ─────

  /** deps.chatModel, read at call time, with the turn's usage summed and its signal checked first. */
  function modelFor(t: Turn): ChatModel {
    return {
      async complete(req: ChatRequest): Promise<ChatResponse> {
        if (t.signal.aborted) throw new TurnError('turn aborted');
        const res = await deps.chatModel.complete({ ...req, signal: t.signal });
        if (res.usage) {
          t.tokensIn = (t.tokensIn ?? 0) + res.usage.input_tokens;
          t.tokensOut = (t.tokensOut ?? 0) + res.usage.output_tokens;
        }
        return res;
      },
      check: (provider, model) => deps.chatModel.check(provider, model),
      transcribe: (audio, mime, signal) => deps.chatModel.transcribe(audio, mime, signal),
      ready: (task) => deps.chatModel.ready(task),
    };
  }

  // ───── sending ─────

  /** The staff or the business phone wrote to the patient since the turn started (rule 8). Never in a dry run. */
  function staffSpoke(t: Turn): boolean {
    if (t.dry) return false;
    return (
      deps.db
        .prepare(
          "SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND id > ? AND direction = 'out' AND author_kind IN ('staff', 'break_glass', 'business_phone')",
        )
        .get(t.c.id, t.startMaxId) !== undefined
    );
  }

  /** Whether the assistant has written to this patient before, in a message that reached them or is on its way. */
  function assistantSpokeBefore(t: Turn): boolean {
    if (unsaved(t)) return spokeIn(t.history);
    return (
      deps.db
        .prepare(
          "SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND author_kind = 'assistant' AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed'))",
        )
        .get(t.c.id) !== undefined
    );
  }

  /**
   * One message to the patient through the gate (dry: recorded only). `reply` marks the sends a staff message during the
   * turn drops (rule 8; never a card's); `greet`, the replies the conversation's first assistant message greets with
   * (the answer, a responder's reply, draft_ack). Answers null when nothing was sent.
   */
  async function deliver(t: Turn, body: string, o: { reply: boolean; greet?: boolean }): Promise<GateDecision | null> {
    if (o.reply && staffSpoke(t)) {
      t.trace.add('reply', { dropped: 'staff_message' });
      t.dropped = true;
      return null;
    }
    let text = body;
    if (o.greet === true && !assistantSpokeBefore(t)) {
      const profile = getPracticeProfile(deps.db, deps.log);
      const closed = !isOpenAt(now(), profile);
      // FD-164: the greeting follows the first message's classified language; unclassified is the practice's default.
      const lang = t.language === 'en' || t.language === 'es' ? t.language : null;
      text = withGreeting(greetingFor(t.c.channel, t.settings, closed, lang, profile.name), body);
    }
    if (t.dry) {
      t.trace.add('gate', { outcome: 'dry_run' });
      t.reply = text;
      return null;
    }
    t.sends += 1;
    const decision = await sendThroughGate(deps, {
      conversationId: t.c.id,
      content: { body: text },
      author: ASSISTANT,
      kind: 'reply',
      client_ref: `assistant_${t.turnId}_${t.sends}`,
    });
    traceGate(t, decision);
    if (decision.outcome === 'sent') t.reply = text;
    return decision;
  }

  /**
   * A 911 that reached the patient (sent, delivered or read) less than EMERGENCY_REPEAT_MS ago, read as
   * assistantSpokeBefore reads: an unsaved dry subject's own history, otherwise the store. Blocked, failed and pending
   * ones do not count: the patient never had them.
   */
  function sent911Recently(t: Turn): boolean {
    // A call is live: the caller hears the 911 every time (FD-64, consult 3).
    if (t.c.channel === 'voice') return false;
    const since = new Date(nowMs() - EMERGENCY_REPEAT_MS).toISOString();
    if (unsaved(t)) {
      return t.history.some(
        (m) =>
          m.direction === 'out' &&
          m.author_kind === 'assistant' &&
          EMERGENCY_911_BODIES.includes(m.body) &&
          (m.delivery === 'sent' || m.delivery === 'delivered' || m.delivery === 'read') &&
          Date.parse(m.created_at) > Date.parse(since),
      );
    }
    return (
      deps.db
        .prepare(
          `SELECT 1 FROM conversation_messages
            WHERE conversation_id = ? AND direction = 'out' AND author_kind = 'assistant' AND delivery IN ('sent', 'delivered', 'read')
              AND body IN (${EMERGENCY_911_BODIES.map(() => '?').join(', ')}) AND created_at > ?`,
        )
        .get(t.c.id, ...EMERGENCY_911_BODIES, since) !== undefined
    );
  }

  /**
   * The emergency card's 911 through the gate's own emergency send (FD-109): the gate writes the text, and the message
   * is a reply to the patient's whatever practice message came after it, past the reply cap. A card's message, so a
   * staff message never drops it. Dry: recorded only, as deliver records it.
   */
  async function send911(t: Turn, lang: Lang): Promise<void> {
    if (t.dry) {
      t.trace.add('gate', { outcome: 'dry_run' });
      t.reply = fixedMessage('emergency_911', lang, { humanName: '' });
      return;
    }
    t.sends += 1;
    const decision = await sendEmergencyMessage(deps, t.c.id, lang, `assistant_${t.turnId}_${t.sends}`);
    traceGate(t, decision);
    if (decision.outcome === 'sent') t.reply = decision.message.body;
  }

  function traceGate(t: Turn, decision: GateDecision): void {
    t.trace.add('gate', {
      outcome: decision.outcome,
      ...(decision.outcome === 'blocked' ? { reason: decision.reason } : {}),
      ...(decision.outcome === 'failed' ? { error: decision.error } : {}),
      message_id: decision.message?.id ?? null,
    });
  }

  /**
   * Every action of the turn: the scenario's via, the assistant as actor, dry when the turn is or `dryRun` says. A dry
   * turn's actions read the row it holds (rule 11), which may never have been saved; a real turn's, a draft's dry
   * writes included, read the stored row.
   */
  async function act(t: Turn, name: string, input: unknown, o: { via: string; dryRun?: boolean }): Promise<ActionResult> {
    const r = await runAction(deps, t.c.id, name, input, {
      actor: ASSISTANT,
      dryRun: t.dry || o.dryRun === true,
      signal: t.signal,
      via: o.via,
      // The turn's language labels its slots and bookings (FD-129 item 4); before the classifier has run there is none.
      ...(t.language === 'en' || t.language === 'es' ? { lang: t.language } : {}),
      ...(t.dry ? { conversation: t.c } : {}),
      offered: (t.seen ?? []).map((o) => o.slot_id),
    });
    t.trace.add('action', r.trace);
    if (!r.ok && BOOKING_WRITES.has(name)) t.seen = [];
    if (!r.ok && r.error === 'not_allowed' && r.hint === NOT_BOOKABLE) t.notBookable = true;
    const { trace: _trace, ...answer } = r;
    return answer as ActionResult;
  }

  /**
   * FD-162: what the patient read and may pick from. The newest practice message, whoever wrote it, must have reached
   * them and be the latest offer's own reply: one its turn sent through the gate, or on an unsaved subject the one out
   * message since the held offer's turn. Of that offer, only the options the message carries, in its order. A newer
   * message (failed, blocked, queued, a person's or a workflow's) leaves nothing on offer.
   */
  function seenOffer(t: Turn): Offered[] {
    const since = nowMs() - OFFER_TTL_MS;
    const outs = t.history.filter((m) => m.direction === 'out');
    const newest = outs.at(-1);
    if (newest === undefined || newest.delivery === null || !READ_STATES.has(newest.delivery)) return [];
    if (unsaved(t)) {
      const heldAt = t.held ? Date.parse(t.held.at) : Number.NaN;
      if (outs.filter((m) => Date.parse(m.created_at) >= heldAt).length !== 1) return [];
      return shownOptions(heldOffer(t, since), newest.body);
    }
    const offer = lastOfferSent(deps.db, t.c.id, new Date(since).toISOString());
    return offer !== null && offer.message_ids.includes(newest.id) ? shownOptions(offer.options, newest.body) : [];
  }

  /** Routes the conversation to a team with a note, pausing the assistant when asked (rule 2's cards, rules 3–9). */
  async function handOff(
    t: Turn,
    o: { team: string; priority: Priority; summary: string; pause: boolean; message: MessageKey | TextKey | null; via: string },
  ): Promise<void> {
    await act(t, 'hand_off', { team: o.team, summary: o.summary.slice(0, 1000), priority: o.priority }, { via: o.via });
    if (o.pause && !t.dry) {
      const until = new Date(nowMs() + deps.env.AI_PAUSE_HOURS * 3_600_000).toISOString();
      const c = getConversation(deps.db, t.c.id);
      // The assistant switched off, or a pause that lasts longer, stays as it is.
      const keep = c === null || c.assistant === 'off' || (c.assistant === 'paused' && (c.assistant_paused_until === null || c.assistant_paused_until > until));
      if (!keep) updateConversation(deps.db, t.c.id, { assistant: 'paused', assistant_paused_until: until }, ASSISTANT);
    }
    t.trace.add('handoff', { team: o.team, priority: o.priority, paused: o.pause, message: o.message, via: o.via });
  }

  // ───── guardrails in ─────

  function patientFacts(c: ConversationRow): { firstName: string | null; lang: string | null } {
    const p = c.patient_id === null ? null : getCrmPatient(deps.db, c.patient_id);
    return { firstName: p?.first_name ?? null, lang: p?.preferred_language ?? null };
  }

  /** A code opt-out in the input: a keyword message first, then a sentence (E1, E3). */
  function codeOptOut(t: Turn): OptOutAsk | null {
    for (const m of t.input) {
      const word = optOutWordOf({ channel: t.c.channel ?? '', body: m.body, subject: m.subject });
      if (word !== null && isOptOutWord(word)) return { via: 'keyword', lang: isSpanishWord(word) ? 'es' : 'en', match: word, messageId: m.id };
    }
    const phrase = detectOptOutIntent(t.texts.join('\n'));
    return phrase ? { via: 'phrase', lang: phrase.lang, match: phrase.match, messageId: newestInputId(t) } : null;
  }

  const newestInputId = (t: Turn): number | null => t.input.reduce<number | null>((max, m) => (m.id !== null && (max === null || m.id > max) ? m.id : max), null);

  /** E1's record: on a keyword channel as FD-16 records it; elsewhere a front-office hand-off. Dry: nothing. */
  async function optOut(t: Turn, ask: OptOutAsk): Promise<'recorded' | 'handed_off'> {
    const channel = t.c.channel;
    if (channel !== null && KEYWORD_CHANNELS.has(channel) && t.c.address !== null) {
      t.trace.add('policy', { opt_out: 'record', channel });
      if (!t.dry) {
        const decision = await recordOptOut(
          deps,
          { conversationId: t.c.id, messageId: ask.messageId, channel: channel as 'sms' | 'email' | 'whatsapp', address: t.c.address, lang: ask.lang },
          t.signal,
        );
        t.trace.add('gate', { outcome: decision?.outcome ?? 'error', message_id: decision?.message?.id ?? null, confirms: 'opt_out' });
      } else {
        t.trace.add('gate', { outcome: 'dry_run', confirms: 'opt_out' });
      }
      return 'recorded';
    }
    await handOff(t, {
      team: FRONT_OFFICE,
      priority: 'normal',
      summary: fixedText('opt_out_elsewhere', 'en', { channel: channel ?? 'this channel' }),
      pause: true,
      message: null,
      via: 'opt_out',
    });
    return 'handed_off';
  }

  /**
   * An opt-in word in the input (E3 as amended by PM consult 9): one optOutWordOf finds and isOptOutWord rejects, on a
   * keyword channel with an address. The handler leaves it to the turn when an emergency is below it.
   */
  function codeOptIn(t: Turn): OptOutAsk | null {
    const channel = t.c.channel;
    if (channel === null || !KEYWORD_CHANNELS.has(channel) || t.c.address === null) return null;
    for (const m of t.input) {
      const word = optOutWordOf({ channel, body: m.body, subject: m.subject });
      if (word !== null && !isOptOutWord(word)) return { via: 'keyword', lang: isSpanishWord(word) ? 'es' : 'en', match: word, messageId: m.id };
    }
    return null;
  }

  /**
   * A deferred opt-in recorded as the keyword records it (recordOptIn): after the 911 when a card sends one, so the
   * confirmation never answers the patient first. An address that is not opted out records nothing: the word answers
   * something else. Dry: nothing is recorded, only the trace.
   */
  async function optIn(t: Turn): Promise<void> {
    const ask = codeOptIn(t);
    if (!ask) return;
    const channel = t.c.channel as 'sms' | 'email' | 'whatsapp';
    const address = t.c.address as string;
    if (t.dry) {
      if (!isOptedOut(deps.db, channel, address)) return;
      t.trace.add('policy', { opt_in: 'record', channel });
      t.trace.add('gate', { outcome: 'dry_run', confirms: 'opt_in' });
      return;
    }
    const done = await recordOptIn(deps, { conversationId: t.c.id, messageId: ask.messageId, channel, address, lang: ask.lang }, t.signal);
    if (!done.opted_in) return;
    t.trace.add('policy', { opt_in: 'record', channel });
    t.trace.add('gate', { outcome: done.decision?.outcome ?? 'error', message_id: done.decision?.message?.id ?? null, confirms: 'opt_in' });
  }

  /**
   * A card acts (rule 2): its fixed message (or a handoff offer's text) in the signal's language, then the hand-off. The
   * emergency card's 911 goes through the gate's emergency send and never asks a hand-off offer (FD-109).
   */
  async function actOnCard(t: Turn, s: Signal, cls: Classification | null): Promise<void> {
    const card = GUARDRAIL_CARDS.find((c) => c.id === s.card) as GuardrailCard;
    const lang = messageLang(s.lang, patientFacts(t.c).lang);
    // A second emergency within the hour of a 911 sends nothing (8c): the hand-off still runs, with its own note.
    const repeat = card.id === 'emergency' && sent911Recently(t);
    if (repeat) {
      t.trace.add('policy', { emergency_911: 'repeat' });
    } else if (card.id === 'emergency') {
      await send911(t, lang);
    } else {
      let body: string | null = card.message === null ? null : fixedMessage(card.message, lang, { humanName: t.humanName }, wordingOf(t));
      const offer = (deps.handoffOffers ?? []).find((o) => o.card === card.id);
      if (offer) {
        const text = await offer.offer(t.c, { lang, dryRun: t.dry, signal: t.signal });
        if (text !== null) body = text;
      }
      if (body !== null) await deliver(t, body, { reply: false });
    }
    const note = (repeat ? HANDOFF_NOTES.emergency_repeat : HANDOFF_NOTES[card.id]) + (cls?.summary ? ` ${cls.summary}` : '');
    await handOff(t, { team: card.team ?? FRONT_OFFICE, priority: card.priority, summary: note, pause: card.pauseAssistant, message: repeat ? null : card.message, via: `card:${card.id}` });
    t.outcome = 'handed_off';
  }

  /**
   * While off, a code emergency (consultant 3): Clinical, urgent, with a note that says nothing was sent. The assistant
   * stays off and the patient gets no text, since staff switched it off; a person must still see a possible emergency.
   * Code only, no model; no other card acts while off. Dry: traced only, as handOff does.
   */
  async function routeOffEmergency(t: Turn): Promise<boolean> {
    const own = hitSignals(detectInbound(t.texts.join('\n'), { langs: t.settings.languages, humanName: t.humanName }), t.cards).filter((s) => s.card === 'emergency');
    const hits = own.length > 0 ? own : moreEmergency(t);
    if (hits.length === 0) return false;
    traceHits(t, hits);
    const card = GUARDRAIL_CARDS.find((x) => x.id === 'emergency') as GuardrailCard;
    await handOff(t, { team: card.team ?? FRONT_OFFICE, priority: card.priority, summary: HANDOFF_NOTES.emergency_off, pause: false, message: null, via: 'card:emergency' });
    t.outcome = 'handed_off';
    return true;
  }

  /**
   * The emergency a turn's whole-text code check missed, one helper for the on, paused and off sites. Item 1a (PM
   * consult 41): a yes to the screening's red-flag question; otherwise, while the screening is open, the code detectors
   * on every answer the patient gave in it, joined so that one message never negates a word of another. Then (PM
   * consult 42, B) each of the turn's messages read alone, so a routine-bleeding phrase in one never cancels bleeding
   * that goes on in another. The turn's messages are also read joined, as the screening's answers are, so a "no" in one
   * message never negates a red flag in another (PM consult 45, m1). Hits only add. It reads only the turn's history,
   * its texts and the time, so a Playground session plays it as a conversation does.
   */
  function moreEmergency(t: Turn): Signal[] {
    const question = redFlagQuestion(t.history);
    if (question !== null && readAnswer(t.texts) === 'yes') return [{ card: 'emergency', lang: question.lang, source: 'code', match: 'screening_yes' }];
    const alone = t.texts.length > 1 ? t.texts.flatMap((text) => emergencyHits(t, text)) : [];
    const joined = t.texts.length > 1 ? emergencyHits(t, joinAnswers(t.texts)) : [];
    if (!screeningOpen(t.history, nowMs())) return [...alone, ...joined];
    const answers = joinAnswers(screeningAnswers(t.history, t.texts, nowMs()));
    return [...emergencyHits(t, answers), ...alone, ...joined];
  }

  const emergencyHits = (t: Turn, text: string): Signal[] =>
    hitSignals(detectInbound(text, { langs: t.settings.languages, humanName: t.humanName }), t.cards).filter((s) => s.card === 'emergency');

  /** E1's order once the signals are known: the card, then the opt-out; or the opt-out with a silent hand-off. */
  async function follow(t: Turn, signals: Signal[], ask: OptOutAsk | null, cls: Classification | null): Promise<boolean> {
    const plan = planFor(signals, ask !== null);
    if (plan.kind === 'none') return false;
    if (plan.kind === 'card') {
      await actOnCard(t, plan.signal, cls);
      if (plan.thenOptOut && ask) await optOut(t, ask);
      return true;
    }
    const done = await optOut(t, ask as OptOutAsk);
    t.outcome = done === 'recorded' ? 'opted_out' : 'handed_off';
    if (plan.silent) {
      const card = GUARDRAIL_CARDS.find((c) => c.id === plan.silent?.card) as GuardrailCard;
      await handOff(t, { team: card.team ?? FRONT_OFFICE, priority: card.priority, summary: HANDOFF_NOTES[card.id], pause: false, message: null, via: `card:${card.id}` });
    }
    return true;
  }

  /**
   * Behind a code card that is not the emergency (FD-109): the classifier, asked with no scenarios, for its emergency
   * flag only. A failure (a model error, the turn's limit or the outer abort) is no flags, so the card still acts.
   */
  async function classifyBehindCard(t: Turn): Promise<Classification | null> {
    try {
      const cls = await classifyInbound(modelFor(t), { texts: t.texts, scenarios: [], writer: writerOf(t) }, t.signal);
      t.trace.add('classified', { ...cls });
      return cls;
    } catch (err) {
      // noqa: BLE001 — asked only for its emergency flag: whatever broke is no flags (rule 6), and the card the code found
      // still acts, never lost to fail()'s fallback_ack.
      t.trace.add('classified', { error: classOf(err) });
      return null;
    }
  }

  function traceHits(t: Turn, signals: readonly Signal[]): void {
    for (const s of signals) t.trace.add('guard_in', { key: s.card, via: s.source, lang: s.lang, ...(s.match !== undefined ? { match: s.match } : {}) });
  }
  function traceOptOut(t: Turn, ask: OptOutAsk): void {
    t.trace.add('guard_in', { key: 'opt_out', via: ask.via, lang: ask.lang, ...(ask.match !== null ? { match: ask.match } : {}) });
  }

  /** deps.replyResponders in order: the first that handles the input answers it (rule 2), dry when the turn is. */
  async function responders(t: Turn): Promise<boolean> {
    for (const r of deps.replyResponders ?? []) {
      const res = await r.respond(t.c, t.texts, { dryRun: t.dry, signal: t.signal });
      if (!res.handled) continue;
      t.trace.add('responder', { key: r.key, detail: res.detail });
      t.outcome = 'replied';
      if (res.reply !== null) {
        const sent = await deliver(t, res.reply, { reply: true, greet: true });
        if (t.dropped) t.outcome = 'skipped';
        else if (sent !== null && sent.outcome !== 'sent') t.outcome = sent.outcome === 'failed' ? 'failed' : 'blocked';
      }
      return true;
    }
    return false;
  }

  // ───── the tool loop (rules 5–6) ─────

  async function toolLoop(t: Turn, at: Placement, cls: Classification, policy: Policy, lang: Lang): Promise<LoopResult> {
    const scenario = at.scenario;
    const offered = new Set([...(scenario ? actionsIn(scenario.steps) : []), ...BUILTIN_ACTIONS]);
    // Caller ID never verifies (FD-64), and a scenario's steps need not name @verify_identity: every scenario on a call
    // offers it until the caller is verified. The catalog still keeps it from a number on file for nobody.
    if (t.c.channel === 'voice' && t.c.identity !== 'verified') offered.add('verify_identity');
    const tools: ToolDef[] = actionsFor(t.c)
      .filter((a) => offered.has(a.name))
      .map((a) => ({ name: a.name, description: a.description, parameters: a.input_schema as Record<string, unknown> }));
    const toolNames = new Set(tools.map((x) => x.name));
    const facts = patientFacts(t.c);
    t.seen ??= seenOffer(t);
    const system = buildSystemPrompt({
      settings: t.settings,
      scenario,
      cards: t.cards,
      customRules: t.customRules,
      tier: t.c.identity,
      // On a call the first name goes only to a verified caller: caller ID links unverified, and can be spoofed (FD-64).
      firstName: t.c.channel === 'voice' && t.c.identity !== 'verified' ? null : facts.firstName,
      practice: getPracticeProfile(deps.db, deps.log),
      now: now(),
      language: lang,
      offered: t.seen,
    });
    const history: ChatMessage[] = historyMessages(t.history);
    const scratch: ChatMessage[] = [];
    const proposals: Proposal[] = [];
    const succeeded = new Set<string>();
    let registered = false;
    const model = modelFor(t);
    let completionTriedAs: string | null = null;
    let forceFinal = false;
    /** a find_slots of this turn answered with no time */
    let searchedEmpty = false;
    /** the labels of this turn's latest find_slots that offered a time, in its order */
    let offers: string[] = [];

    /**
     * FD-136 (a): an emergency find_slots that answered no time, over both emergency days (spec §6.7's "none left"). The
     * waitlist add runs in code, once a turn, through the catalog: dry under draft, refused for a patient who is not
     * verified. Its answer is traced and never shown to the model. The front-office hand-off follows the reply.
     */
    let waitlisted = false;
    const waitlistInCode = async (): Promise<void> => {
      t.noTimeLeft = true;
      if (waitlisted) return;
      waitlisted = true;
      const dry = policy === 'draft';
      const added = await act(t, 'add_to_waitlist', { type: 'emergency' }, { via: at.via, dryRun: dry });
      if (added.ok && dry) proposals.push({ name: 'add_to_waitlist', input: { type: 'emergency' }, label: null });
    };

    /** Rule 6: a pick of the last offer books it, in code, when the scenario completes with book_slot. */
    const completeInCode = async (roundText: string | null): Promise<LoopResult | 'refused' | null> => {
      if (scenario?.completes_with !== 'book_slot' || succeeded.has('book_slot')) return null;
      const fresh = getConversation(deps.db, t.c.id) ?? t.c;
      const tier = fresh.identity;
      if (completionTriedAs === tier) return null;
      // F2: only where the catalog allows book_slot for this tier, channel class and kind (never on webchat or email,
      // where the model holds the time with hold_slot); otherwise the model's own turn goes on.
      if (!(actionNamed('book_slot')?.allowed(allowContext({ ...fresh, identity: tier })) ?? false)) return null;
      const latest = t.texts.at(-1) ?? '';
      const since = nowMs() - OFFER_TTL_MS;
      const options: Offered[] = unsaved(t) ? heldOffer(t, since) : lastOffer(deps.db, t.c.id, new Date(since).toISOString());
      // An ordinal follows the order the practice's latest message listed the times in, not the code's (FD-135, 2b).
      const slot = pickFromOptions(latest, options, lastSpoken(t.history));
      // FD-162: a time the reply left out was never read, so it is never booked; the model answers the turn.
      if (slot === null || !(t.seen ?? []).some((o) => o.slot_id === slot)) return null;
      completionTriedAs = tier;
      t.trace.add('completion', { action: 'book_slot', picked: true });
      const r = await act(t, 'book_slot', { slot_id: slot }, { via: at.via, dryRun: policy === 'draft' });
      if (!r.ok) {
        // FD-136 (b): the refusal goes to the model as any tool call's does, and the round's text is never sent. The
        // loop takes one more round, which is the final one without tools when the tool rounds are used up.
        const id = `completion_${scratch.length}`;
        scratch.push({ role: 'assistant', content: roundText, tool_calls: [{ id, name: 'book_slot', arguments: JSON.stringify({ slot_id: slot }) }] });
        scratch.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ ok: false, error: r.error, hint: r.hint }) });
        return 'refused';
      }
      succeeded.add('book_slot');
      const label = labelOf(r);
      if (policy === 'draft') proposals.push({ name: 'book_slot', input: { slot_id: slot }, label });
      return { text: fixedText('booked', lang, { label: label ?? '' }), source: 'completion', proposals, completed: true, registered, offers };
    };

    for (let round = 0; ; round += 1) {
      const withTools = round < MAX_TOOL_ROUNDS && !forceFinal && tools.length > 0;
      const res = await model.complete({
        // FD-83: a call's turns (FD-64) take the phone model; every other thread, the patient chat's.
        task: t.c.channel === 'voice' ? 'voice_chat' : 'patient_chat',
        messages: [{ role: 'system', content: withTools ? system : `${system}\n\n${FINAL_REPLY_RULE}` }, ...history, ...scratch],
        ...(withTools ? { tools } : {}),
        max_tokens: REPLY_MAX_TOKENS,
      });
      if (withTools && res.tool_calls.length > 0) {
        scratch.push({ role: 'assistant', content: res.content, tool_calls: res.tool_calls });
        for (const call of res.tool_calls) {
          if (!toolNames.has(call.name)) {
            // Never run: the model named a tool this scenario does not offer. Its name is the model's text.
            t.trace.add('action', { name: actionNamed(call.name) ? call.name : 'unknown', refused: 'not_offered' });
            scratch.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, error: 'not_allowed' }) });
            continue;
          }
          let args: unknown;
          try {
            args = call.arguments.trim() ? (JSON.parse(call.arguments) as unknown) : {};
          } catch {
            scratch.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, error: 'invalid', hint: 'arguments are not valid JSON' }) });
            continue;
          }
          const def = actionNamed(call.name);
          const write = def?.kind === 'write';
          // Reads run for real on a real turn under every policy (FD-29's dry-run rule); writes run dry under draft.
          const r = await act(t, call.name, args, { via: at.via, dryRun: policy === 'draft' && write });
          if (r.ok && COMPLETING.has(call.name)) succeeded.add(call.name);
          if (r.ok && call.name === 'register_new_patient') registered = true;
          let noneLeft = false;
          if (r.ok && call.name === 'find_slots') {
            const labels = offeredLabels(r.value);
            if (labels.length === 0) searchedEmpty = true;
            if (labels.length > 0) offers = labels;
            else noneLeft = scenario?.key === SCREENING_SCENARIO && searchedBothEmergencyDays(deps, args);
          }
          if (noneLeft) await waitlistInCode();
          if (r.ok && policy === 'draft' && write && def) {
            proposals.push({ name: call.name, input: def.input.parse(args), label: labelOf(r) });
          }
          scratch.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(r.ok ? { ok: true, value: r.value, ...(noneLeft ? { hint: NONE_LEFT } : {}) } : { ok: false, error: r.error, hint: r.hint }),
          });
          if (r.ok && r.say !== undefined) return { text: r.say, source: 'say', proposals, completed: succeeded.size > 0, registered, offers };
        }
        // The round's own text is already in the scratch with its tool calls.
        const done = await completeInCode(null);
        if (done && done !== 'refused') return done;
        continue;
      }
      const done = await completeInCode(res.content);
      if (done === 'refused') continue;
      if (done) return done;
      const text = res.content?.trim() ?? '';
      if (text) return { text, source: 'model', proposals, completed: succeeded.size > 0, registered, offers };
      if (!withTools) {
        if (offers.length > 0) return { text: fixedText('offers', lang, { list: offers.join('; ') }), source: 'code', proposals, completed: succeeded.size > 0, registered, offers };
        // FD-159: nothing was offered because nothing was found. Say so, and codeHandOff passes the turn to a person.
        if (searchedEmpty) {
          t.noTimeFound = true;
          return { text: fixedText('no_times', lang), source: 'code', proposals, completed: succeeded.size > 0, registered, offers };
        }
        throw new TurnError(EMPTY_REPLY);
      }
      forceFinal = true;
    }
  }

  // ───── guardrails out (rule 7) ─────

  /**
   * 'blocked': the model's reply is held back and the thread handed off. 'registered' (FD-157 fix 3): the reply's only
   * fault is a claim, after a register_new_patient that succeeded this turn with nothing completed; the reply is
   * replaced by the registration's own fixed text, and no word of the model's goes out.
   */
  async function checkOut(t: Turn, text: string, done: { completed: boolean; registered: boolean }, given: readonly MessageRow[]): Promise<'pass' | 'blocked' | 'registered'> {
    const first = patientFacts(t.c).firstName;
    let hits: Hit<OutboundKey>[] = detectOutbound(text, { humanName: t.humanName });
    if (first !== null && hits.some((h) => h.key === 'impersonation') && foldText(first) === foldText(t.humanName)) {
      // The patient shares the human's first name: "Thanks, Dana." addresses them. A hit that goes once that last name
      // is cut was a sign-off only, and is softened away; "I'm Dana" or a signed title still blocks.
      const last = /(\p{L}[\p{L}'’-]*)[^\p{L}\p{N}]*$/u.exec(text);
      if (last && foldText(last[1] as string) === foldText(t.humanName)) {
        const again = detectOutbound(text.slice(0, last.index), { humanName: t.humanName });
        if (!again.some((h) => h.key === 'impersonation')) hits = hits.filter((h) => h.key !== 'impersonation');
      }
    }
    // FD-160 fix 1: the check judges a stated time against the books. A stranger, an unverified writer or a patient new
    // this turn has none; a visit booked or moved this turn counts through `done.completed`. Never logged; the trace
    // carries the count.
    const fresh = getConversation(deps.db, t.c.id) ?? t.c;
    const visits =
      fresh.patient_id !== null && fresh.identity === 'verified'
        ? listVisits(deps.db, fresh.patient_id, localParts(now(), PRACTICE_TIME_ZONE).date, { limit: 1 }).upcoming.map((v) => slotLabel(v, v.provider_name))
        : [];
    let flags: Record<string, boolean> = {};
    let unreadable = false;
    try {
      flags = await classifyOutbound(modelFor(t), text, t.signal, visits);
    } catch (err) {
      if (!(err instanceof ClassifyError)) throw err;
      unreadable = true;
    }
    const media = given.some((m) => m.direction === 'in' && unseenMedia(messageText(m))) && mentionsMedia(text);
    // FD-160: the classifier's claims_action is a claim exactly as a pattern is, never a content flag: it counts only when
    // nothing was completed, and a registration's claim is still answered in code.
    const { claims_action: modelClaim = false, ...content } = flags;
    const claimBy = [...(claimsCompletion(text, { onBooks: visits.length > 0 }) ? ['pattern'] : []), ...(modelClaim ? ['model'] : [])];
    const claim = !done.completed && claimBy.length > 0;
    const flagged = Object.entries(content).filter(([, v]) => v).map(([k]) => k);
    const other = hits.length > 0 || flagged.length > 0 || unreadable || media;
    const blocked = other || claim;
    // A reply that a check other than the claim refused is a staff matter, registration or not.
    const replaced = claim && !other && done.registered;
    t.trace.add('guard_out', {
      hits: hits.map((h) => ({ key: h.key, lang: h.lang, match: h.match })),
      flags: flagged,
      unreadable,
      media,
      claim,
      ...(claim ? { claim_by: claimBy } : {}),
      on_books: visits.length,
      blocked,
      ...(replaced ? { replaced: 'registered' } : {}),
    });
    return replaced ? 'registered' : blocked ? 'blocked' : 'pass';
  }

  // ───── one turn ─────

  async function turn(t: Turn): Promise<void> {
    const c = t.c;
    if (c.kind !== 'patient') return skip(t, 'not_patient');
    if (t.input.length === 0) return skip(t, 'no_input');
    const inputTo = newestInputId(t);
    const state = c.assistant === 'off' ? 'off' : assistantActive(c, nowIso()) ? 'on' : 'paused';

    // Rule 1 / E1: switched off, a code emergency's silent route, then only the opt-out check runs; nothing is identified.
    if (state === 'off') {
      t.trace.add('identified', { tier: c.identity, identify: false, input_to: inputTo });
      const routed = await routeOffEmergency(t);
      const ask = codeOptOut(t);
      if (!ask) {
        await optIn(t);
        if (routed) return;
        return skip(t, 'off');
      }
      traceOptOut(t, ask);
      t.outcome = (await optOut(t, ask)) === 'recorded' ? 'opted_out' : 'handed_off';
      if (routed) t.outcome = 'handed_off';
      return;
    }

    t.c = t.dry ? identifyDry(deps, c) : identify(deps, c.id);
    t.trace.add('identified', { tier: t.c.identity, input_to: inputTo });

    // Paused: a code emergency, then the opt-out check, then the reply responders; nothing else (rule 1, E1, E3).
    if (state === 'paused') {
      const ask = codeOptOut(t);
      // A code emergency acts while paused as it does when on (PM consult 21): the 911 and the hand-off, then the
      // opt-out or the deferred opt-in (E1's order). Code only: no model, and no responder or other card after a 911.
      const own = hitSignals(detectInbound(t.texts.join('\n'), { langs: t.settings.languages, humanName: t.humanName }), t.cards).filter((s) => s.card === 'emergency');
      const emergency = own.length > 0 ? own : moreEmergency(t);
      if (emergency.length > 0) {
        traceHits(t, emergency);
        if (ask) traceOptOut(t, ask);
        await follow(t, emergency, ask, null);
        if (ask === null) await optIn(t);
        return;
      }
      if (ask) {
        traceOptOut(t, ask);
        t.outcome = (await optOut(t, ask)) === 'recorded' ? 'opted_out' : 'handed_off';
        return;
      }
      await optIn(t);
      if (await responders(t)) return;
      return skip(t, 'paused');
    }

    // E2: only media the assistant cannot open. A person looks at it; no model, responder or scenario runs.
    if (t.input.every((m) => mediaOnly(m.body))) return mediaTurn(t);

    // Rule 2: the code guardrails in, then E1's order with the opt-out.
    const langs = t.settings.languages;
    const own = hitSignals(detectInbound(t.texts.join('\n'), { langs, humanName: t.humanName }), t.cards);
    const codeSignals = own.some((s) => s.card === 'emergency') ? own : [...moreEmergency(t), ...own];
    const ask = codeOptOut(t);
    traceHits(t, codeSignals);
    if (ask) traceOptOut(t, ask);
    if (codeSignals.some((s) => s.card === 'emergency')) {
      await follow(t, codeSignals, ask, null);
      // The 911 first, then a deferred opt-in (E1's order). An opt-out in the same input wins, as it does in optOutWordOf.
      if (!ask) await optIn(t);
      return;
    }
    // On every other path, a deferred opt-in before anything else is sent.
    if (!ask) await optIn(t);
    if (ask) {
      // A code opt-out stops every card and responder; the classifier runs only for its emergency flag.
      let cls: Classification;
      try {
        cls = await classifyInbound(modelFor(t), { texts: t.texts, scenarios: [], writer: writerOf(t) }, t.signal);
      } catch (err) {
        // noqa: BLE001 — asked only for its emergency flag: a model error, the turn's limit or the outer abort is no flags
        // (rule 6), and the opt-out the code found is still recorded (E1), never lost to fail()'s fallback_ack.
        t.trace.add('classified', { error: classOf(err) });
        await follow(t, codeSignals, ask, null);
        return;
      }
      t.trace.add('classified', { ...cls });
      const flags = flagSignals(cls, t.cards);
      traceHits(t, flags);
      await follow(t, [...flags.filter((s) => s.card === 'emergency'), ...codeSignals, ...flags.filter((s) => s.card !== 'emergency')], ask, cls);
      return;
    }
    if (codeSignals.length > 0) {
      // A code card that is not the emergency: the classifier runs first, for its emergency flag only (FD-109). A flag
      // acts with the full emergency path; otherwise the card acts, with the classifier's summary in its note. Every
      // other flag, opt_out included, is in the classified step and acts on nothing.
      const cls = await classifyBehindCard(t);
      const flags = cls === null ? [] : flagSignals(cls, t.cards).filter((s) => s.card === 'emergency');
      traceHits(t, flags);
      await follow(t, [...flags, ...codeSignals], null, cls);
      return;
    }
    // Item 1a(c): an answer to the red-flag question that is neither yes nor no gets the question once more; a second
    // one is taken as a yes. A no goes on to rule 3, where the open screening's hint keeps the turn in it.
    // Consultant consult 8: before the question goes out again, the classifier reads the answer for its emergency flag
    // only, as behind a code card (FD-109), because the code detectors miss a red flag only the classifier names (chest
    // pain, a severe allergic reaction, fainting, a seizure). A flag takes the emergency path; no flag, another flag, or
    // a failed call gets the question again.
    const question = redFlagQuestion(t.history);
    if (question !== null && readAnswer(t.texts) === 'unclear') {
      if (question.again) {
        const signal: Signal = { card: 'emergency', lang: question.lang, source: 'code', match: 'screening_unclear' };
        traceHits(t, [signal]);
        await follow(t, [signal], null, null);
      } else {
        const reading = await classifyBehindCard(t);
        const flags = reading === null ? [] : flagSignals(reading, t.cards).filter((s) => s.card === 'emergency');
        if (flags.length > 0) {
          traceHits(t, flags);
          await follow(t, flags, null, reading);
          return;
        }
        await screeningText(t, 'screening_red_flags_again', question.lang);
      }
      return;
    }
    if (await responders(t)) return;

    // Rule 3: the classifier, its flags acting like code hits.
    const scenarios = listScenarios(deps.db).filter((s) => s.enabled && (s.channels.length === 0 || (c.channel !== null && s.channels.includes(c.channel))));
    const cls = await classifyInbound(modelFor(t), { texts: t.texts, scenarios, writer: writerOf(t) }, t.signal);
    t.language = cls.language;
    const classified: Record<string, unknown> = { ...cls };
    t.trace.add('classified', classified);
    const flags = flagSignals(cls, t.cards);
    traceHits(t, flags);
    const flagAsk: OptOutAsk | null = cls.flags.opt_out ? { via: 'flag', lang: cls.language === 'es' ? 'es' : 'en', match: null, messageId: newestInputId(t) } : null;
    if (flagAsk) traceOptOut(t, flagAsk);
    // C1b (consultant consult 6, ruling 2): inside an open screening, the clinical card never stops it. A clinical flag
    // that would act, or a confident clinical_question pick, reaches Clinical silently once, and the screening goes on.
    // Consultant consult 7: a confident post_op_checkin pick gives way the same way.
    const screening = screeningOpen(t.history, nowMs());
    const plan = planFor(flags, flagAsk !== null);
    let aside = false;
    if (screening && plan.kind === 'card' && plan.signal.card === 'clinical') {
      aside = await screeningClinical(t, cls);
    } else if (await follow(t, flags, flagAsk, cls)) return;

    if (!answersIn(cls.language, t.settings)) {
      t.trace.add('policy', { language: cls.language, policy: 'human', via: 'language' });
      await handOff(t, { team: FRONT_OFFICE, priority: 'normal', summary: cls.summary || HANDOFF_NOTES.language, pause: true, message: 'person_handoff', via: 'language' });
      await deliver(t, fixedMessage('person_handoff', 'en', { humanName: t.humanName }, wordingOf(t)), { reply: true });
      t.outcome = t.dropped ? 'skipped' : 'handed_off';
      return;
    }
    let placing = cls;
    let gaveWay = false;
    if (screening && cls.confidence === 'high' && cls.scenario_key !== null && SCREENING_GIVES_WAY.has(cls.scenario_key)) {
      // The pick gives way: placed as if the classifier had placed nothing, so the screening's hint places the turn.
      // Unsure, too: a pick that gave way is no confident "nothing fits" for the catch-all (FD-170).
      placing = { ...cls, scenario_key: null, confidence: 'low' };
      gaveWay = true;
      if (!aside) aside = await screeningClinical(t, cls);
    }
    // A hint runs only now: after the guardrails, the responders and the classifier's flags. Once per turn: pickHint reads
    // the store.
    let hints = hintsFor(t, cls);
    // Consult 9's 2a: a confident reschedule by a patient with no live visit to move gives way to the first hint that names
    // a booking scenario. A hint naming any other scenario (Billing's balance reply) is passed over, never placing the turn.
    if (!gaveWay && cls.confidence === 'high' && cls.scenario_key === RESCHEDULE && t.c.patient_id !== null && nextVisitOf(deps.db, t.c.patient_id, localParts(now(), PRACTICE_TIME_ZONE).date) === null) {
      const booking = hints.filter((h) => scenarios.some((s) => s.key === h.scenario_key && s.completes_with === 'book_slot'));
      if (booking.length > 0) {
        placing = { ...cls, scenario_key: null, confidence: 'low' };
        hints = booking;
      }
    }
    const at = place(placing, scenarios, hints);
    if (at.hint !== null) classified.hint = at.hint;
    await runPolicy(t, at, cls, cls.language);
  }

  /** C1b's silent hand-off: Clinical, normal priority, no pause and no message, with the screening's note. */
  async function screeningClinical(t: Turn, cls: Classification): Promise<boolean> {
    const summary = HANDOFF_NOTES.clinical_screening + (cls.summary ? ` ${cls.summary}` : '');
    await handOff(t, { team: CLINICAL, priority: 'normal', summary, pause: false, message: null, via: 'card:clinical' });
    return true;
  }

  function skip(t: Turn, reason: string): void {
    t.trace.add('policy', { skipped: reason });
    t.outcome = 'skipped';
  }

  function hintsFor(t: Turn, cls: Classification): HintResult[] {
    const out: HintResult[] = [];
    // Item 1a(d): while the screening is open, a turn the classifier cannot place confidently stays in it.
    if (screeningOpen(t.history, nowMs())) out.push({ key: 'screening', scenario_key: SCREENING_SCENARIO, via: SCREENING_SCENARIO });
    // FD-129 item 10: a pick of the open offer, after the screening's hint and before the workflows'.
    const pick = pickHint(t);
    if (pick) out.push(pick);
    // FD-161: the thread's active scenario, after the pick's and before the workflows'.
    const active = activeHint(t, cls);
    if (active) out.push(active);
    for (const h of deps.turnHints ?? []) {
      const r = h.hint(deps.db, t.c, now());
      if (r) out.push({ key: h.key, scenario_key: r.scenario_key, via: r.via });
    }
    return out;
  }

  /**
   * The pick hint (FD-129 item 10): the classifier sees only the turn's texts, so it cannot place a bare "the first one".
   * When the turn's latest text picks from the open offer rule 6 reads, the hint names the scenario and via of the turn
   * that made the offer, so rule 6 books it in code. Never the screening's: outside an open screening, placing a pick
   * there would send the red-flag question again; inside one, its own hint already comes first.
   */
  function pickHint(t: Turn): HintResult | null {
    const offerSince = nowMs() - OFFER_TTL_MS;
    const offer = unsaved(t) ? heldPlacedOffer(t, offerSince) : lastPlacedOffer(deps.db, t.c.id, new Date(offerSince).toISOString());
    const picks = offer !== null && pickFromOptions(t.texts.at(-1) ?? '', offer.options) !== null;
    if (offer === null || !picks || offer.scenario_key === SCREENING_SCENARIO) return null;
    return { key: 'offer', scenario_key: offer.scenario_key, via: offer.via };
  }

  /**
   * The active scenario's hint (FD-161): a follow-up the classifier cannot place with high confidence, such as an answer
   * to the assistant's own question, stays in the scenario the thread's last turn replied in, with that turn's via. Never
   * the screening's, for the pick hint's reason. Only when the classifier named no scenario or the held one (fix 1, review
   * B2): a low-confidence lean towards another scenario places as it did before, so a hold never grants a policy the
   * classifier's own pick would not.
   */
  function activeHint(t: Turn, cls: Classification): HintResult | null {
    const since = nowMs() - SCENARIO_HOLD_MS;
    const held = t.heldActive && Date.parse(t.heldActive.at) >= since ? t.heldActive : null;
    const active = unsaved(t) ? held : lastActiveScenario(deps.db, t.c.id, new Date(since).toISOString());
    if (active === null || active.scenario_key === SCREENING_SCENARIO) return null;
    if (cls.scenario_key !== null && cls.scenario_key !== active.scenario_key) return null;
    return { key: 'scenario', scenario_key: active.scenario_key, via: active.via };
  }

  async function mediaTurn(t: Turn): Promise<void> {
    const counts = { image: 0, file: 0, voice: 0 };
    for (const m of t.input) {
      const b = m.body.trim();
      if (b === MEDIA_TAGS.image) counts.image += 1;
      else if (b === MEDIA_TAGS.file) counts.file += 1;
      else counts.voice += 1;
    }
    // The first time, the WhatsApp text request already answered (it went out after the newest input).
    const newest = newestInputId(t);
    const requested =
      newest !== null &&
      deps.db
        .prepare("SELECT 1 FROM send_log WHERE client_ref = ? AND outcome = 'sent' AND message_id > ?")
        .get(`wa_text_request_${t.c.id}`, newest) !== undefined;
    t.trace.add('policy', { media_only: true, ack: !requested });
    await handOff(t, { team: FRONT_OFFICE, priority: 'normal', summary: mediaNote(counts), pause: false, message: requested ? null : 'media_ack', via: 'media' });
    if (!requested) {
      const lang = messageLang('any', patientFacts(t.c).lang);
      await deliver(t, fixedText('media_ack', lang, { practice_phone: readablePhone(getPracticeProfile(deps.db, deps.log).phone) }), { reply: false });
    }
    t.outcome = 'handed_off';
  }

  async function runPolicy(t: Turn, at: Placement, cls: Classification, lang: Lang): Promise<void> {
    const scenario: Scenario | null = at.scenario;
    const chosen: Policy = scenario?.policy ?? 'draft';
    // F3: a draft cannot be sent into a call that has ended, so on a call it is a hand-off.
    const policy: Policy = chosen === 'draft' && t.c.channel === 'voice' ? 'human' : chosen;
    const team = scenario?.team_key ?? FRONT_OFFICE;
    const priority: Priority = scenario?.priority ?? 'normal';
    t.policy = policy;
    t.scenarioKey = scenario?.key ?? null;
    t.trace.add('policy', { policy, scenario_key: t.scenarioKey, via: at.via });

    if (policy === 'human') {
      const holding: MessageKey = scenario?.holding ?? 'person_handoff';
      await handOff(t, { team, priority, summary: cls.summary || (scenario?.title ?? HANDOFF_NOTES.no_scenario), pause: true, message: holding, via: at.via });
      await deliver(t, fixedMessage(holding, lang, { humanName: t.humanName }, wordingOf(t)), { reply: true });
      t.outcome = t.dropped ? 'skipped' : 'handed_off';
      return;
    }

    // Item 1a(b): the screening opens with its red-flag question, sent in code, never by the model.
    if (scenario?.key === SCREENING_SCENARIO && policy === 'auto' && !screeningOpen(t.history, nowMs())) {
      await screeningText(t, 'screening_red_flags', lang);
      return;
    }

    // Item 11 (PM consult 48, consultant consult 9), widened by PM consult 53: a booking the practice system refused
    // (not_allowed with NOT_BOOKABLE's hint, never a conflict) goes to the front office in code, in every scenario, at
    // the scenario's priority, once the reply is settled: the last word on the team and the priority. The model's own
    // hand-off, if it made one, stands before it. A conflict stays with the model, which may offer new times. FD-136
    // (a): an emergency search that found no time left hands off too, in the screening scenario only. FD-159: so does
    // a turn whose reply is the no_times text, which promised a team member. One code hand-off a turn, in that order.
    const codeHandOff = async (): Promise<void> => {
      const inScreening = scenario?.key === SCREENING_SCENARIO;
      const summary = t.notBookable ? (inScreening ? HANDOFF_NOTES.not_bookable : HANDOFF_NOTES.not_bookable_visit) : inScreening && t.noTimeLeft ? HANDOFF_NOTES.no_time_left : t.noTimeFound ? HANDOFF_NOTES.no_time_found : null;
      if (summary === null) return;
      await handOff(t, { team: FRONT_OFFICE, priority, summary, pause: false, message: null, via: at.via });
    };
    const given = t.history;
    const looped = await toolLoop(t, at, cls, policy, lang);
    // FD-137: the model's own reply in plain text, once, before anything reads it: the trace, the outbound checks, a
    // draft and the phone all see what will be sent. A fixed text (say, completion, code) never passes through.
    const modelLoop = looped.source === 'model' ? { ...looped, text: plainReply(looped.text) } : looped;
    t.trace.add('reply', { text: modelLoop.text, source: modelLoop.source, ...(policy === 'draft' ? { draft: true, proposed: modelLoop.proposals.map((p) => ({ name: p.name, label: p.label })) } : {}) });
    const out = modelLoop.source === 'model' ? await checkOut(t, modelLoop.text, modelLoop, given) : 'pass';
    if (out === 'blocked') {
      await handOff(t, { team, priority, summary: HANDOFF_NOTES.blocked_reply, pause: true, message: 'blocked_reply', via: 'blocked_reply' });
      await deliver(t, fixedMessage('blocked_reply', lang, { humanName: t.humanName }, wordingOf(t)), { reply: true });
      t.outcome = t.dropped ? 'skipped' : 'blocked';
      await codeHandOff();
      return;
    }
    // FD-157 fix 3: after a registration, a reply refused as a claim is no hand-off. Code writes the reply instead, and it
    // goes on as any reply does: into a draft under draft, through the send gate otherwise.
    const loop = out === 'registered' ? { ...modelLoop, text: registeredReply(lang, modelLoop.offers), source: 'code' as const } : modelLoop;
    if (out === 'registered') t.trace.add('reply', { text: loop.text, source: loop.source, replaced: 'registered' });

    if (policy === 'draft') {
      if (staffSpoke(t)) {
        t.trace.add('reply', { dropped: 'staff_message' });
        t.dropped = true;
        t.outcome = 'skipped';
        return;
      }
      const note = draftNote(loop.proposals);
      if (!t.dry) {
        const draft = addDraft(deps.db, t.c.id, loop.text, ASSISTANT);
        const at2 = nowIso();
        const insert = deps.db.prepare(
          "INSERT INTO draft_actions (message_id, seq, name, input, state, result_code, created_at, updated_at) VALUES (?, ?, ?, ?, 'proposed', NULL, ?, ?)",
        );
        deps.db.transaction(() => loop.proposals.forEach((p, i) => insert.run(draft.id, i + 1, p.name, JSON.stringify(p.input), at2, at2))).immediate();
      }
      await handOff(t, { team, priority, summary: note, pause: false, message: 'draft_ack', via: at.via });
      await deliver(t, fixedText('draft_ack', lang), { reply: true, greet: true });
      t.outcome = t.dropped ? 'skipped' : 'drafted';
      await codeHandOff();
      return;
    }

    await settleReply(t, await deliver(t, loop.text, { reply: true, greet: true }));
    await codeHandOff();
  }

  /** A reply's outcome once sent (rule 8, and the reply cap's hand-off). */
  async function settleReply(t: Turn, decision: GateDecision | null): Promise<void> {
    if (t.dropped) t.outcome = 'skipped';
    else if (t.dry || decision?.outcome === 'sent') t.outcome = 'replied';
    else if (decision?.outcome === 'blocked' && decision.reason === 'reply_cap') {
      await handOff(t, { team: FRONT_OFFICE, priority: 'normal', summary: HANDOFF_NOTES.reply_cap, pause: true, message: null, via: 'reply_cap' });
      t.outcome = 'handed_off';
    } else t.outcome = decision?.outcome === 'failed' ? 'failed' : 'blocked';
  }

  /** The screening's fixed question as the turn's reply (item 1a): the greeting above it on a first reply, no tool loop. */
  async function screeningText(t: Turn, key: 'screening_red_flags' | 'screening_red_flags_again', lang: Lang): Promise<void> {
    t.trace.add('reply', { text_key: key, source: 'code' });
    await settleReply(t, await deliver(t, fixedText(key, lang), { reply: true, greet: true }));
  }

  /** Rule 9: one fallback_ack and a front-office hand-off. Never throws. */
  async function fail(t: Turn, err: unknown): Promise<void> {
    t.trace.add('error', { error: classOf(err) });
    t.outcome = 'failed';
    try {
      if (!t.acknowledged) {
        t.acknowledged = true;
        const lang = messageLang('any', patientFacts(t.c).lang);
        await handOff(t, { team: FRONT_OFFICE, priority: 'normal', summary: HANDOFF_NOTES.failed, pause: true, message: 'fallback_ack', via: 'failed' });
        await deliver(t, t.c.channel === 'voice' ? VOICE_FALLBACK_ACK[lang] : fixedText('fallback_ack', lang), { reply: true });
      }
    } catch (again) {
      // noqa: BLE001 — the failure path itself failed: the class only, the turn still ends and is recorded.
      deps.log.warn({ conversation_id: t.c.id, err_class: classOf(again) }, 'assistant fallback failed');
    }
  }

  function newTurn(dry: boolean, c: ConversationRow, input: InputMessage[], history: MessageRow[], signal: AbortSignal): Turn {
    const settings = getAssistantSettings(deps.db);
    const startMaxId = dry ? Number.MAX_SAFE_INTEGER : ((deps.db.prepare('SELECT max(id) FROM conversation_messages').pluck().get() as number | null) ?? 0);
    return {
      dry,
      c,
      input,
      texts: input.map((m) => (m.subject ? `${m.subject}\n${m.body}` : m.body)),
      history,
      signal,
      trace: new Trace(),
      turnId: 0,
      sends: 0,
      settings,
      cards: enabledCards(deps.db),
      customRules: customRuleLines(deps.db),
      humanName: humanFirstName(settings),
      startMaxId,
      tokensIn: null,
      tokensOut: null,
      outcome: 'skipped',
      scenarioKey: null,
      policy: null,
      language: null,
      reply: null,
      dropped: false,
      acknowledged: false,
      notBookable: false,
      seen: null,
      noTimeLeft: false,
      noTimeFound: false,
      failure: null,
    };
  }

  async function execute(t: Turn, outer: AbortSignal): Promise<void> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new TurnError('turn timeout')), turnTimeoutMs);
    timer.unref?.();
    t.signal = AbortSignal.any([outer, timeout.signal]);
    try {
      await turn(t);
    } catch (err) {
      const reason: FailReason = timeout.signal.aborted ? 'timeout' : err instanceof TurnError && err.message === EMPTY_REPLY ? 'empty_reply' : 'model_error';
      t.failure = { err_class: classOf(err), reason };
      await fail(t, err);
    } finally {
      clearTimeout(timer);
    }
  }

  const result = (t: Turn): TurnResult => ({
    turn_id: t.turnId,
    outcome: t.outcome,
    reply: t.reply,
    steps: t.trace.steps,
    tokens_in: t.tokensIn,
    tokens_out: t.tokensOut,
    latency_ms: t.trace.ms(),
  });

  async function runTurn(conversationId: number, o: { signal: AbortSignal }): Promise<TurnResult> {
    const { subject, input } = loadTurn(deps.db, conversationId);
    const t = newTurn(
      false,
      subject.conversation,
      input.map((m) => ({ id: m.id, body: m.body, subject: m.subject })),
      subject.history,
      o.signal,
    );
    t.turnId = startTurn(deps.db, conversationId);
    await execute(t, o.signal);
    const r = result(t);
    finishTurn(deps.db, t.turnId, {
      outcome: r.outcome,
      scenario_key: t.scenarioKey,
      policy: t.policy,
      language: t.language,
      steps: r.steps,
      tokens_in: r.tokens_in,
      tokens_out: r.tokens_out,
      latency_ms: r.latency_ms,
    });
    addEvent(deps.db, conversationId, 'assistant_turn', { turn_id: t.turnId, outcome: r.outcome }, ASSISTANT);
    deps.log.info({ conversation_id: conversationId, turn_id: t.turnId, outcome: r.outcome, ms: r.latency_ms, ...(t.failure ?? {}) }, 'assistant turn');
    return r;
  }

  async function runDry(subject: TurnSubject, o: { signal: AbortSignal }): Promise<TurnResult> {
    const t = newTurn(
      true,
      subject.conversation,
      subject.input.map((body) => ({ id: null, body, subject: null })),
      subject.history,
      o.signal,
    );
    if (subject.offered) t.held = subject.offered;
    if (subject.active) t.heldActive = subject.active;
    await execute(t, o.signal);
    return result(t);
  }

  return {
    async onConversation(conversationId, signal) {
      await runTurn(conversationId, { signal });
    },
    runTurn,
    runDry,
  };
}

// ───────────── small helpers ─────────────

/** Who is writing, for the classifier (FD-129 item 2): the identified tier and whether a patient is linked, no name. */
const writerOf = (t: Turn): Writer => ({ tier: t.c.identity, linked: t.c.patient_id !== null });

/** An unsaved subject's held offer, when its turn was at or after `since` (ms), as lastOffer bounds a turn's start. */
function heldOffer(t: Turn, since: number): Offered[] {
  const at = t.held ? Date.parse(t.held.at) : Number.NaN;
  return t.held && at >= since ? t.held.options : [];
}

/** The held offer with the scenario and via of the turn that made it, when it carries them: heldOffer's bound applies. */
function heldPlacedOffer(t: Turn, since: number): PlacedOffer | null {
  const options = heldOffer(t, since);
  const scenarioKey = t.held?.scenario_key;
  const via = t.held?.via;
  return options.length > 0 && scenarioKey !== undefined && via !== undefined ? { options, scenario_key: scenarioKey, via } : null;
}

/** A booking's label from its answer (book_slot, reschedule_visit), for the confirmation and the draft's note. */
function labelOf(r: ActionResult): string | null {
  if (!r.ok || typeof r.value !== 'object' || r.value === null) return null;
  const v = r.value as { booked?: { label?: unknown }; moved?: { label?: unknown } };
  const label = v.booked?.label ?? v.moved?.label;
  return typeof label === 'string' ? label : null;
}

/**
 * An emergency search whose window covers both of `emergencyDays`. The window is the one find_slots will search: it
 * starts at `from`, or today, and ends at `to`, or MAX_SPAN_DAYS - 1 days after the start (FD-136's review m1).
 */
function searchedBothEmergencyDays(deps: AppDeps, args: unknown): boolean {
  const { type, from, to } = args as { type?: string; from?: string; to?: string };
  if (type !== 'emergency') return false;
  const today = localParts(now(), PRACTICE_TIME_ZONE).date;
  const days = emergencyDays(today, getPracticeProfile(deps.db, deps.log));
  const start = from ?? today;
  const end = to ?? addDays(start, MAX_SPAN_DAYS - 1);
  return start <= days[0]! && end >= days.at(-1)!;
}

/** A registration's own reply (FD-157 fix 3): what was done, then this turn's offers, or else the question for a time. */
function registeredReply(lang: Lang, offers: readonly string[]): string {
  const next = offers.length > 0 ? fixedText('offers', lang, { list: offers.join('; ') }) : fixedText('registered_next', lang);
  return `${fixedText('registered', lang)} ${next}`;
}

/** A find_slots answer's offered labels, in its order. */
function offeredLabels(value: unknown): string[] {
  const options = (value as { options?: unknown } | null)?.options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((o) => (typeof (o as { label?: unknown })?.label === 'string' ? [(o as { label: string }).label] : []));
}

function draftNote(proposals: readonly Proposal[]): string {
  if (proposals.length === 0) return HANDOFF_NOTES.draft;
  const lines = proposals.map((p, i) => `${i + 1}. ${p.name}${p.label ? ` — ${p.label}` : ''}`);
  return `${HANDOFF_NOTES.draft} On approval it will run:\n${lines.join('\n')}`;
}

/** The practice's phone as a patient reads it in the US: (602) 555-0100. */
function readablePhone(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
