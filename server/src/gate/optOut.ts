// Opt-outs (spec §6.3): the first inbound handler. An SMS or email whose first paragraph (or, for an email, its subject)
// is an opt-out word opts that channel and address out; an opt-in word opts it back in, but only an address that is
// opted out (otherwise "YES" answers a waitlist offer or a held booking, and passes on). A word is read after folding
// away case, width, invisible characters, the punctuation and symbols around it and the spaces inside it, so "Stop.",
// "STOP ALL" and "STOP" above "Sent from my iPhone" all count; a word inside a sentence does not. Each sends one
// confirmation through the gate and stops the chain, so the assistant never answers it. Every Dentrix patient on the phone or email gets the
// preference; with no pms connector, or a call that fails, the opt-out keeps pms_pending = 1 and is retried every
// 10 minutes. Logs carry ids, the channel and outcomes: never the address or the text.

import { createHash } from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import type { InboundHandler } from '../channels/inbound.js';
import type { Channel } from '../contracts.js';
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

type OptChannel = 'sms' | 'email';

/** Width and compatibility forms folded (NFKC), and format characters (zero-width spaces, joiners, BOM) dropped. */
const fold = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '');

/** A text as a keyword: lower-cased, punctuation, symbols and white space trimmed at both ends, inner white space removed. */
function keywordOf(text: string): string {
  // No opt-out or opt-in word with its padding is this long. The bound comes first because the end trim below is
  // quadratic on a run of punctuation between letters, and the text is the patient's: 100 KB held the event loop 6 s.
  if (text.length > 256) return '';
  return fold(text)
    .toLowerCase()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .replace(/\s+/gu, '');
}

/** The text before the first blank line: a word above a signature or a quoted thread still counts. */
function firstParagraph(body: string): string {
  return fold(body).replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/)[0] ?? '';
}

/** An email subject without its reply and forward prefixes. */
const bareSubject = (subject: string): string => fold(subject).replace(/^(\s*(re|fwd?)\s*:)+/i, '');

/** The opt-out or opt-in word the message is, if it is one: an opt-out word wins over an opt-in word. */
function wordOf(inbound: { channel: string; body: string; subject?: string | null }): string | null {
  const read = [keywordOf(firstParagraph(inbound.body))];
  if (inbound.channel === 'email' && inbound.subject) read.push(keywordOf(bareSubject(inbound.subject)));
  return read.find((w) => OPT_OUT_WORDS.has(w)) ?? read.find((w) => OPT_IN_WORDS.has(w)) ?? null;
}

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
function confirmation(channel: OptChannel, optedOut: boolean, spanish: boolean, practice: { name: string; phone: string }): string {
  const phone = readablePhone(practice.phone);
  if (spanish) {
    const what = channel === 'sms' ? 'los mensajes de texto' : 'los correos';
    return optedOut
      ? `Has cancelado ${what} de ${practice.name}. Responde ALTA para volver a recibirlos. Para cambiar una cita, llama al ${phone}.`
      : `Volverás a recibir ${what} de ${practice.name}. Responde BAJA para cancelarlos.`;
  }
  const what = channel === 'sms' ? 'texts' : 'emails';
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
  const found = await pms.call('find_patient', channel === 'sms' ? { phone: address } : { email: address }, signal);
  if (!found.ok) {
    deps.log.warn({ channel, step: 'find_patient', err_class: found.code }, 'opt_out pms write failed');
    return false;
  }
  for (const patient of found.value.matches) {
    const args = { idempotency_key: idempotencyKey(channel, address, stamp, allowed, patient.id), patient_id: patient.id, channel, allowed };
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

export const optOutHandler: InboundHandler = {
  name: 'opt_out',
  async run(deps, inbound, result, signal) {
    if (inbound.channel !== 'sms' && inbound.channel !== 'email') return;
    const channel: OptChannel = inbound.channel;
    const word = wordOf(inbound);
    if (word === null) return;
    const optOut = OPT_OUT_WORDS.has(word);
    const { db } = deps;
    const address = inbound.from;
    const stamp = nowIso();
    if (optOut) {
      db.prepare(
        `INSERT INTO channel_opt_outs (channel, address, opted_out_at, pms_pending) VALUES (?, ?, ?, 1)
         ON CONFLICT (channel, address) DO UPDATE SET opted_out_at = excluded.opted_out_at, pms_pending = 1`,
      ).run(channel, address, stamp);
    } else if (db.prepare('DELETE FROM channel_opt_outs WHERE channel = ? AND address = ?').run(channel, address).changes === 0) {
      // Not opted out: the word is an answer to something else.
      return;
    }
    const ids = { conversation_id: result.conversation.id, message_id: result.message?.id ?? null, channel };
    deps.log.info({ ...ids, outcome: optOut ? 'opted_out' : 'opted_in' }, 'opt_out');

    // The confirmation answers this message, through the gate like every other send; its key keeps it to one. An
    // opt-out's is the one message the gate lets through to the address it has just opted out.
    const body = confirmation(channel, optOut, SPANISH_WORDS.has(word), getPracticeProfile(db, deps.log));
    const clientRef = result.message ? `optout_${result.message.id}` : undefined;
    try {
      const conversationId = result.conversation.id;
      const decision = optOut
        ? await sendOptOutConfirmation(deps, conversationId, body, clientRef)
        : await sendThroughGate(deps, { conversationId, content: { body }, author: { kind: 'system' }, kind: 'reply', ...(clientRef ? { client_ref: clientRef } : {}) });
      if (decision.outcome !== 'sent') deps.log.warn({ ...ids, outcome: decision.outcome }, 'opt_out confirmation not sent');
    } catch (err) {
      deps.log.error({ ...ids, err_class: classOf(err) }, 'opt_out confirmation failed');
    }

    // Dentrix, for every patient on the address. An opt-in has no row left to retry from: it is written once.
    const written = await writePreference(deps, channel, address, !optOut, stamp, signal);
    if (optOut && written) clearPending(db, channel, address, stamp);
    return 'stop';
  },
};

/** Writes every opt-out Dentrix does not have yet. Answers how many it cleared. */
export async function retryPendingOptOuts(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, signal?: AbortSignal): Promise<number> {
  const rows = deps.db
    .prepare("SELECT channel, address, opted_out_at FROM channel_opt_outs WHERE pms_pending = 1 AND channel IN ('sms', 'email') ORDER BY opted_out_at")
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
