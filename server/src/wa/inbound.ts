// WhatsApp inbound (spec §6.3, §11.1): the business session's one-to-one chats become conversations like SMS and email.
// A patient's message goes through FD-15's handleInbound, so a replay is recorded once and the handler chain runs (the
// opt-outs first, the assistant trigger last). A message typed on the business phone is recorded on its thread and
// pauses the assistant; it never opens one. In fictional-data mode a number off the demo allowlist is dropped before
// anything is stored, downloaded, transcribed or answered: a count is the only trace. Messages of one chat are handled
// one at a time, in arrival order; different chats in parallel. Logs carry ids and error classes only.

import { MEDIA_TAGS, PRACTICE_TIME_ZONE, VOICE_NOTE_TAG, type ConversationRow, type WaAudio, type WaInbound } from '../contracts.js';
import { countDrop } from '../channels/drops.js';
import { handleInbound, INBOUND_SHUTDOWN_WAIT_MS } from '../channels/inbound.js';
import { assistantActive, getConversation, recordOutbound, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import { agentPhones, getSettings } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { isDemoAllowlisted } from '../gate/allowlist.js';
import { sendThroughGate } from '../gate/gate.js';
import { now, nowIso, nowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { localParts } from '../lib/time.js';
import type { SentIds } from './sender.js';

export const POLITE_TEXT_REQUEST = 'Sorry, I can only read text messages here. Could you type your question?';

/** Longer or bigger voice notes are not downloaded: the patient is asked to type instead. */
export const VOICE_MAX_SECONDS = 180;
export const VOICE_MAX_BYTES = 5 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 60_000;

const PLACEHOLDERS: Record<NonNullable<WaInbound['media_kind']>, string> = {
  audio: MEDIA_TAGS.voice,
  image: MEDIA_TAGS.image,
  video: MEDIA_TAGS.file,
  document: MEDIA_TAGS.file,
  sticker: MEDIA_TAGS.file,
  other: MEDIA_TAGS.file,
};

const BUSINESS_PHONE: Actor = { kind: 'business_phone' };

export interface InboundOpts {
  /** The app's own sends, so their echo is not taken for the business phone. */
  sentIds: SentIds;
  /** The linked business account, so a chat with ourselves is never a patient. */
  ownNumber(): string | null;
}

export interface Inbound {
  /** Settles once the message is recorded (or dropped) and its text request, if any, has gone. */
  handle(msg: WaInbound): Promise<void>;
  /**
   * Takes no more messages, aborts a transcription in progress, and settles once every chat's queue has, so nothing of
   * WhatsApp inbound runs after shutdown's drain (at most `waitMs`, then logs how many chats are still busy).
   */
  stop(waitMs?: number): Promise<void>;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

export function createInbound(deps: AppDeps, opts: InboundOpts): Inbound {
  // The tail of each chat's queue, by number: one message at a time per chat.
  const chats = new Map<string, Promise<void>>();
  let stopped = false;
  const stopping = new AbortController();

  function ignoredNumber(phone: string): boolean {
    if (phone === opts.ownNumber() || phone === deps.env.WA_BUSINESS_NUMBER) return true;
    if (agentPhones(deps.db).has(phone)) return true;
    return getSettings(deps.db).ignore_numbers.some((n) => (normalisePhone(n) ?? n) === phone);
  }

  /** The patient's WhatsApp thread with this number, if there is one. Never opens one. */
  function threadOf(phone: string): ConversationRow | null {
    const id = deps.db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'whatsapp' AND address = ?").pluck().get(phone) as
      | number
      | undefined;
    return id === undefined ? null : getConversation(deps.db, id);
  }

  /** A message the thread already holds, in either direction: a replay, or the echo of one the app sent. */
  function alreadyRecorded(phone: string, waMessageId: string): boolean {
    return (
      deps.db
        .prepare(
          `SELECT 1 FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.kind = 'patient' AND c.channel = 'whatsapp' AND c.address = ? AND m.provider_message_id = ? LIMIT 1`,
        )
        .get(phone, waMessageId) !== undefined
    );
  }

  /**
   * Downloads and transcribes a voice note: "[voice note] <transcript>", or null when it cannot be heard. Too long or
   * too big is never downloaded. The transcript is never logged.
   */
  async function hear(audio: WaAudio): Promise<string | null> {
    if ((audio.seconds ?? 0) > VOICE_MAX_SECONDS || (audio.bytes ?? 0) > VOICE_MAX_BYTES) return null;
    try {
      const transcript = (await deps.chatModel.transcribe(await audio.download(), audio.mime, AbortSignal.any([stopping.signal, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)]))).trim();
      return transcript ? `${VOICE_NOTE_TAG} ${transcript}` : null;
    } catch (err) {
      deps.log.warn({ err_class: classOf(err) }, 'voice note not transcribed');
      return null;
    }
  }

  /**
   * Typed on the business phone: recorded on the thread as sent, and the assistant pauses for AI_PAUSE_HOURS (one
   * that is off stays off). No thread, nothing recorded: the business phone never opens a conversation.
   */
  function recordBusinessPhone(phone: string, msg: WaInbound, body: string): void {
    deps.db
      .transaction(() => {
        const c = threadOf(phone);
        if (!c) return;
        recordOutbound(deps.db, c.id, { body, author: BUSINESS_PHONE, delivery: 'sent', provider_message_id: msg.wa_message_id });
        if (c.assistant === 'off') return;
        const until = new Date(nowMs() + deps.env.AI_PAUSE_HOURS * 3_600_000).toISOString();
        // A longer pause someone set stays.
        const keep = c.assistant === 'paused' && c.assistant_paused_until !== null && c.assistant_paused_until > until;
        if (!keep) updateConversation(deps.db, c.id, { assistant: 'paused', assistant_paused_until: until }, BUSINESS_PHONE);
      })
      .immediate();
  }

  /** Media with no text: the patient is asked once per conversation to type, while the assistant is the one answering. */
  async function requestText(c: ConversationRow): Promise<void> {
    if (!assistantActive(c, nowIso())) return;
    // The key makes it once per conversation: a repeat returns the first decision and sends nothing.
    const decision = await sendThroughGate(deps, {
      conversationId: c.id,
      content: { body: POLITE_TEXT_REQUEST },
      author: { kind: 'system' },
      kind: 'reply',
      client_ref: `wa_text_request_${c.id}`,
    });
    if (decision.outcome !== 'sent') deps.log.info({ conversation_id: c.id, outcome: decision.outcome }, 'text request not sent');
  }

  async function recordMessage(phone: string, msg: WaInbound): Promise<void> {
    if (stopped || alreadyRecorded(phone, msg.wa_message_id)) return;
    const placeholder = msg.media_kind ? PLACEHOLDERS[msg.media_kind] : null;

    if (msg.from_me) {
      const body = msg.text ? (placeholder ? `${placeholder} ${msg.text}` : msg.text) : placeholder;
      if (body) recordBusinessPhone(phone, msg, body);
      return;
    }

    let body: string | null;
    let mediaOnly = false;
    if (msg.text) {
      body = placeholder ? `${placeholder} ${msg.text}` : msg.text;
    } else if (msg.audio) {
      // Heard before it is recorded: the thread holds the transcript, and the next message of the chat waits for it.
      body = (await hear(msg.audio)) ?? VOICE_NOTE_TAG;
      mediaOnly = body === VOICE_NOTE_TAG;
    } else {
      body = placeholder;
      mediaOnly = true;
    }
    if (!body || stopped) return;

    const result = handleInbound(deps, {
      channel: 'whatsapp',
      from: phone,
      to: deps.env.WA_BUSINESS_NUMBER,
      body,
      subject: null,
      media: [],
      provider_message_id: msg.wa_message_id,
      received_at: msg.timestamp,
    });
    if (result.duplicate || !mediaOnly) return;
    await requestText(result.conversation).catch((err: unknown) =>
      deps.log.error({ conversation_id: result.conversation.id, err_class: classOf(err) }, 'text request failed'),
    );
  }

  return {
    async handle(msg) {
      if (stopped) return;
      if (msg.owner !== 'business') return;
      if (msg.chat_kind !== 'user' || !msg.remote_phone) return;
      const phone = msg.remote_phone;
      if (ignoredNumber(phone)) return;
      if (msg.from_me && opts.sentIds.has(msg.wa_message_id)) return;
      // Fictional-data mode: a number off the demo allowlist leaves a count and nothing else, before any download,
      // transcription, write or log line.
      if (deps.env.DATA_MODE === 'fictional' && !isDemoAllowlisted(deps.db, phone)) {
        countDrop(deps.db, 'whatsapp', 'not_allowlisted', localParts(now(), PRACTICE_TIME_ZONE).date);
        return;
      }

      const job = (chats.get(phone) ?? Promise.resolve()).then(() => recordMessage(phone, msg));
      const tail = job.catch(() => {});
      chats.set(phone, tail);
      void tail.then(() => {
        if (chats.get(phone) === tail) chats.delete(phone);
      });
      return job;
    },

    async stop(waitMs = INBOUND_SHUTDOWN_WAIT_MS) {
      stopped = true;
      stopping.abort();
      // A message not yet recorded is dropped (recordMessage checks `stopped`); one being recorded finishes.
      const idle = (async () => {
        while (chats.size > 0) await Promise.allSettled([...chats.values()]);
        return true;
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), waitMs);
        timer.unref();
      });
      try {
        if (!(await Promise.race([idle, late]))) deps.log.warn({ chats: chats.size }, 'whatsapp_inbound_idle_timeout');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
