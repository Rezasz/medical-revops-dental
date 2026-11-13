// Opt-outs (spec §6.3): the first inbound handler. An SMS, email or WhatsApp message whose first paragraph (or, for an
// email, its subject) is an opt-out word opts that channel and address out; an opt-in word opts it back in, but only an address that is
// opted out (otherwise "YES" answers a waitlist offer or a held booking, and passes on). A word is read after folding
// away case, width, invisible characters, the punctuation and symbols around it and the spaces inside it, so "Stop.",
// "STOP ALL" and "STOP" above "Sent from my iPhone" all count; a word inside a sentence does not. Each sends one
// confirmation through the gate and stops the chain, so the assistant never answers it. Every Dentrix patient on the phone or email gets the
// preference; with no pms connector, or a call that fails, the opt-out keeps pms_pending = 1 and is retried every
// 10 minutes; Dentrix has no WhatsApp preference, so a WhatsApp opt-out is never pending. A word above an emergency
// (FD-30 E3, amended by PM consult 9) is left to the assistant's turn, which sends the 911 message before it records the
// opt-out or the opt-in: the handler then writes, deletes and sends nothing, and does not stop the chain. Logs carry
// ids, the channel and outcomes: never the address or the text.

import { createHash } from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { detectInbound } from '../assistant/guardrails/detect.js';
import type { InboundHandler } from '../channels/inbound.js';
import type { Channel, GateDecision } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { nowIso } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { sendOptOutConfirmation, sendThroughGate } from './gate.js';

// The FCC's 2024 revocation words (stop, quit, end, revoke, opt out, cancel, unsubscribe) and the carriers' (stopall, baja).
const OPT_OUT_WORDS: ReadonlySet<string> = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout', 'opt-out', 'baja']);
const OPT_IN_WORDS: ReadonlySet<string> = new Set(['start', 'unstop', 'yes', 'alta']);
const SPANISH_WORDS: ReadonlySet<string> = new Set(['baja', 'alta']);

/** How often the opt-outs Dentrix has not taken yet are written again. */
export const OPT_OUT_RETRY_MS = 10 * 60_000;

/** The channels with a Dentrix preference: a voice opt-out (FD-64's spoken one) is Dentrix's `phone`. */
type OptChannel = 'sms' | 'email' | 'voice';
/** The channels whose keywords the handler reads and whose opt-outs it records. */
export type KeywordChannel = OptChannel | 'whatsapp';

/** Width and compatibility forms folded (NFKC), and format characters (zero-width spaces, joiners, BOM) dropped. */
const fold = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '');

/**
 * One code point of padding around a word: white space (U+00A0, U+2028/2029 among it), punctuation, symbols, format
 * characters, and the variation selectors (U+FE00–FE0F, U+E0100–E01EF), since "STOP ❤️" is the heart then U+FE0F. The
 * selectors are marks, which `fold` keeps, so only the trim at the ends drops them; any other mark still changes the
 * letter it follows.
 */
const PAD = /^[\s\p{P}\p{S}\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]$/u;

const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

/** Whether the `size` code units at `i` are PAD. ASCII is decided by code, PAD's answer for all 128, without a string per character. */
function isPad(s: string, i: number, size: number): boolean {
  const c = s.charCodeAt(i);
  if (c >= 0x80) return PAD.test(s.slice(i, i + size));
  const alnum = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
  return c === 0x20 || (c >= 0x09 && c <= 0x0d) || (c >= 0x21 && c <= 0x7e && !alnum);
}

/**
 * A text as a keyword: lower-cased, punctuation, symbols and white space trimmed at both ends, inner white space removed.
 * The trim tests one code point at a time from each end and stops at the first that is not padding, so each is looked
 * at once: a regular expression's end trim rescans a run of punctuation between letters from every start, and the text
 * is the patient's (100 KB held the event loop 6 s). With no length bound, a word under any amount of padding is read.
 */
function keywordOf(text: string): string {
  const s = fold(text).toLowerCase();
  let start = 0;
  while (start < s.length) {
    const size = isHighSurrogate(s.charCodeAt(start)) && isLowSurrogate(s.charCodeAt(start + 1)) ? 2 : 1;
    if (!isPad(s, start, size)) break;
    start += size;
  }
  let end = s.length;
  while (end > start) {
    const size = end - 2 >= start && isLowSurrogate(s.charCodeAt(end - 1)) && isHighSurrogate(s.charCodeAt(end - 2)) ? 2 : 1;
    if (!isPad(s, end - size, size)) break;
    end -= size;
  }
  return s.slice(start, end).replace(/\s+/gu, '');
}

/** The text before the first blank line: a word above a signature or a quoted thread still counts. */
function firstParagraph(body: string): string {
  return fold(body).replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/)[0] ?? '';
}

/** An email subject without its reply and forward prefixes. */
const bareSubject = (subject: string): string => fold(subject).replace(/^(\s*(re|fwd?)\s*:)+/i, '');

/** The opt-out or opt-in word the message is, if it is one: an opt-out word wins over an opt-in word. */
export function optOutWordOf(inbound: { channel: string; body: string; subject?: string | null }): string | null {
  const read = [keywordOf(firstParagraph(inbound.body))];
  if (inbound.channel === 'email' && inbound.subject) read.push(keywordOf(bareSubject(inbound.subject)));
  return read.find((w) => OPT_OUT_WORDS.has(w)) ?? read.find((w) => OPT_IN_WORDS.has(w)) ?? null;
}

/** Whether a word optOutWordOf found opts out (otherwise it opts back in). */
export const isOptOutWord = (word: string): boolean => OPT_OUT_WORDS.has(word);
/** Whether a word optOutWordOf found is Spanish (BAJA, ALTA): its confirmation is then Spanish too. */
export const isSpanishWord = (word: string): boolean => SPANISH_WORDS.has(word);

/** The practice's phone as a patient reads it: (602) 555-0100 at home, +44 20 … abroad. */
function readablePhone(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.countryCallingCode === '1' ? parsed.formatNational() : parsed.formatInternational();
}

/**
 * The fixed confirmations, by channel and language: what the patient asked for, and how to undo it. An opt-out also
 * sends a patient who meant a visit ("Cancel" to a reminder) to the office.
 */
function confirmation(channel: KeywordChannel, optedOut: boolean, spanish: boolean, practice: { name: string; phone: string }): string {
  const phone = readablePhone(practice.phone);
  if (spanish) {
    const what = channel === 'sms' ? 'los mensajes de texto' : channel === 'whatsapp' ? 'los mensajes de WhatsApp' : 'los correos';
    return optedOut
      ? `Has cancelado ${what} de ${practice.name}. Responde ALTA para volver a recibirlos. Para cambiar una cita, llama al ${phone}.`
      : `Volverás a recibir ${what} de ${practice.name}. Responde BAJA para cancelarlos.`;
  }
  const what = channel === 'sms' ? 'texts' : channel === 'whatsapp' ? 'WhatsApp messages' : 'emails';
  return optedOut
    ? `You're unsubscribed from ${practice.name} ${what}. Reply START to resubscribe. To change a visit, call ${phone}.`
    : `You're resubscribed to ${practice.name} ${what}. Reply STOP to unsubscribe.`;
}

export function isOptedOut(db: Db, channel: Channel, address: string): boolean {
  return db.prepare('SELECT 1 FROM channel_opt_outs WHERE channel = ? AND address = ?').get(channel, address) !== undefined;
}

/** When the channel and address last opted out, or null when they are not opted out. */
export function optedOutSince(db: Db, channel: Channel, address: string): string | null {
  return (db.prepare('SELECT opted_out_at FROM channel_opt_outs WHERE channel = ? AND address = ?').pluck().get(channel, address) as string | undefined) ?? null;
}

/** The same write asked again (a retry) carries the same key, so Dentrix applies it once. */
function idempotencyKey(channel: OptChannel, address: string, stamp: string, allowed: boolean, patientId: string): string {
  const digest = createHash('sha256').update(`${channel}:${address}:${stamp}:${allowed}`).digest('hex').slice(0, 32);
  return `optout:${digest}:${patientId}`.slice(0, 128);
}

/** Sets the preference on every Dentrix patient on the address. False when there is no pms connector or a call failed. */
async function writePreference(
  deps: Pick<AppDeps, 'connectors' | 'log'>,
  channel: OptChannel,
  address: string,
  allowed: boolean,
  stamp: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return false;
  const found = await pms.call('find_patient', channel === 'email' ? { email: address } : { phone: address }, signal);
  if (!found.ok) {
    deps.log.warn({ channel, step: 'find_patient', err_class: found.code }, 'opt_out pms write failed');
    return false;
  }
  for (const patient of found.value.matches) {
    const args = {
      idempotency_key: idempotencyKey(channel, address, stamp, allowed, patient.id),
      patient_id: patient.id,
      channel: channel === 'voice' ? ('phone' as const) : channel,
      allowed,
    };
    const set = await pms.call('set_contact_preference', args, signal);
    if (!set.ok) {
      deps.log.warn({ channel, step: 'set_contact_preference', patient_id: patient.id, err_class: set.code }, 'opt_out pms write failed');
      return false;
    }
  }
  return true;
}

/** Dentrix has the opt-out made at `stamp`: a later STOP has its own write to make, so only this one is cleared. */
function clearPending(db: Db, channel: OptChannel, address: string, stamp: string): boolean {
  return db.prepare('UPDATE channel_opt_outs SET pms_pending = 0 WHERE channel = ? AND address = ? AND opted_out_at = ?').run(channel, address, stamp).changes === 1;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

export interface OptOutRecord {
  conversationId: number;
  /** the message that asked: its id keys the confirmation, so a repeat sends none */
  messageId: number | null;
  channel: KeywordChannel;
  address: string;
  lang: 'en' | 'es';
}

/**
 * Records an opt-out exactly as the keyword does (FD-30 E1 calls it for a sentence or a classifier flag): the row, then
 * the confirmation through the gate keyed by the message, then Dentrix with its retry. A WhatsApp opt-out has no Dentrix
 * write. Answers the confirmation's decision, or null when sending it threw.
 */
export async function recordOptOut(deps: AppDeps, o: OptOutRecord, signal?: AbortSignal): Promise<GateDecision | null> {
  const { db } = deps;
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO channel_opt_outs (channel, address, opted_out_at, pms_pending) VALUES (?, ?, ?, ?)
     ON CONFLICT (channel, address) DO UPDATE SET opted_out_at = excluded.opted_out_at, pms_pending = excluded.pms_pending`,
  ).run(o.channel, o.address, stamp, o.channel === 'whatsapp' ? 0 : 1);
  const ids = { conversation_id: o.conversationId, message_id: o.messageId, channel: o.channel };
  deps.log.info({ ...ids, outcome: 'opted_out' }, 'opt_out');

  // The confirmation answers this message, through the gate like every other send; its key keeps it to one. It is the
  // one message the gate lets through to the address it has just opted out.
  const body = confirmation(o.channel, true, o.lang === 'es', getPracticeProfile(db, deps.log));
  const clientRef = o.messageId !== null ? `optout_${o.messageId}` : undefined;
  let decision: GateDecision | null = null;
  try {
    decision = await sendOptOutConfirmation(deps, o.conversationId, body, clientRef);
    if (decision.outcome !== 'sent') deps.log.warn({ ...ids, outcome: decision.outcome }, 'opt_out confirmation not sent');
  } catch (err) {
    deps.log.error({ ...ids, err_class: classOf(err) }, 'opt_out confirmation failed');
  }

  // Dentrix, for every patient on the address.
  if (o.channel !== 'whatsapp' && (await writePreference(deps, o.channel, o.address, false, stamp, signal))) clearPending(db, o.channel, o.address, stamp);
  return decision;
}

/** What recordOptIn did: nothing when the address was not opted out, else the confirmation's decision (null: it threw). */
export type OptInResult = { opted_in: false } | { opted_in: true; decision: GateDecision | null };

/**
 * Records an opt-in exactly as the keyword does (FD-30's turn calls it for an opt-in word it deferred above an
 * emergency): the row deleted; with no row, nothing more, since the word answers something else ("YES" to a waitlist
 * offer); otherwise the confirmation through the gate as the system's reply keyed by the message, then Dentrix, once
 * (an opt-in has no row left to retry from).
 */
export async function recordOptIn(deps: AppDeps, o: OptOutRecord, signal?: AbortSignal): Promise<OptInResult> {
  const { db } = deps;
  const stamp = nowIso();
  if (db.prepare('DELETE FROM channel_opt_outs WHERE channel = ? AND address = ?').run(o.channel, o.address).changes === 0) return { opted_in: false };
  const ids = { conversation_id: o.conversationId, message_id: o.messageId, channel: o.channel };
  deps.log.info({ ...ids, outcome: 'opted_in' }, 'opt_out');
  const body = confirmation(o.channel, false, o.lang === 'es', getPracticeProfile(db, deps.log));
  const clientRef = o.messageId !== null ? `optout_${o.messageId}` : undefined;
  let decision: GateDecision | null = null;
  try {
    decision = await sendThroughGate(deps, { conversationId: o.conversationId, content: { body }, author: { kind: 'system' }, kind: 'reply', ...(clientRef ? { client_ref: clientRef } : {}) });
    if (decision.outcome !== 'sent') deps.log.warn({ ...ids, outcome: decision.outcome }, 'opt_out confirmation not sent');
  } catch (err) {
    deps.log.error({ ...ids, err_class: classOf(err) }, 'opt_out confirmation failed');
  }

  // Dentrix, for every patient on the address.
  if (o.channel !== 'whatsapp') await writePreference(deps, o.channel, o.address, true, stamp, signal);
  return { opted_in: true, decision };
}

export const optOutHandler: InboundHandler = {
  name: 'opt_out',
  async run(deps, inbound, result, signal) {
    if (inbound.channel !== 'sms' && inbound.channel !== 'email' && inbound.channel !== 'whatsapp') return;
    const channel: KeywordChannel = inbound.channel;
    const word = optOutWordOf(inbound);
    if (word === null) return;
    const optOut = OPT_OUT_WORDS.has(word);
    const ids = { conversation_id: result.conversation.id, message_id: result.message?.id ?? null, channel };
    // E3: an emergency anywhere in the message (quoted text and an email's subject included) is the assistant's first;
    // its turn sends the 911 message, then records the opt-out or the opt-in. Either word acting first would answer the
    // patient before the turn: the confirmation lifts the turn's input floor past the message, and the 911 would then
    // follow a newer practice message. Code only: the handler never waits on a model.
    const text = channel === 'email' && inbound.subject ? `${inbound.subject}\n${inbound.body}` : inbound.body;
    const emergency = detectInbound(text, { langs: ['en', 'es'], humanName: '' }).some((h) => h.key === 'emergency');
    if (emergency) {
      deps.log.info({ ...ids, outcome: 'deferred_emergency' }, 'opt_out');
      return;
    }
    const record: OptOutRecord = { conversationId: result.conversation.id, messageId: result.message?.id ?? null, channel, address: inbound.from, lang: SPANISH_WORDS.has(word) ? 'es' : 'en' };
    if (optOut) {
      await recordOptOut(deps, record, signal);
      return 'stop';
    }
    // Not opted out: the word is an answer to something else, and passes on.
    return (await recordOptIn(deps, record, signal)).opted_in ? 'stop' : undefined;
  },
};

/** Writes every opt-out Dentrix does not have yet. Answers how many it cleared. */
/**
 * A spoken "stop calling" (FD-64): the number is opted out of calls only, and Dentrix gets the phone preference for
 * every patient on it, with the retry above when it cannot be written now. The call's confirmation and hang-up are the
 * caller's (calls/). Logs carry the channel and the outcome only.
 */
export async function recordSpokenOptOut(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, address: string, signal?: AbortSignal): Promise<void> {
  const { db } = deps;
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO channel_opt_outs (channel, address, opted_out_at, pms_pending) VALUES ('voice', ?, ?, 1)
     ON CONFLICT (channel, address) DO UPDATE SET opted_out_at = excluded.opted_out_at, pms_pending = excluded.pms_pending`,
  ).run(address, stamp);
  deps.log.info({ channel: 'voice', outcome: 'opted_out' }, 'opt_out');
  if (await writePreference(deps, 'voice', address, false, stamp, signal)) clearPending(db, 'voice', address, stamp);
}

export async function retryPendingOptOuts(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, signal?: AbortSignal): Promise<number> {
  const rows = deps.db
    .prepare("SELECT channel, address, opted_out_at FROM channel_opt_outs WHERE pms_pending = 1 AND channel IN ('sms', 'email', 'voice') ORDER BY opted_out_at")
    .all() as { channel: OptChannel; address: string; opted_out_at: string }[];
  let cleared = 0;
  for (const row of rows) {
    if (signal?.aborted) break;
    if (!(await writePreference(deps, row.channel, row.address, false, row.opted_out_at, signal))) continue;
    if (clearPending(deps.db, row.channel, row.address, row.opted_out_at)) cleared += 1;
  }
  if (rows.length > 0) deps.log.info({ pending: rows.length, cleared }, 'opt_out retry');
  return cleared;
}

/** The retry every OPT_OUT_RETRY_MS (services.ts starts it with the other background jobs). Never keeps the process alive. */
export function startOptOutRetry(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, everyMs = OPT_OUT_RETRY_MS): { stop(): void } {
  const stop = new AbortController();
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    retryPendingOptOuts(deps, stop.signal)
      .catch((err: unknown) => deps.log.error({ err_class: classOf(err) }, 'opt_out retry failed'))
      .finally(() => {
        running = false;
      });
  }, everyMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      stop.abort();
    },
  };
}
