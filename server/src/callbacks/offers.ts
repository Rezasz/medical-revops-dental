// The callback offer and the pick (plan FD-32), on FD-30's two seams. When the money card hands a conversation to
// Billing, the offer's text replaces the card's holding message: the next two open callback times. A reply that picks
// one books it. Nothing here sends: the engine sends the offer as the card's message and the pick's answer as the
// assistant's reply, both through the gate. Logs carry conversation, offer and callback ids, states and error classes.

import type { ConversationRow, HandoffOffer, IsoTime, PracticeProfile, ReplyResponder } from '../contracts.js';
import type { Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { now as clockNow } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { bookCallback, bookedAhead, bookedCounts, CallbackError, getCallbackHours, slotFree } from './book.js';
import { callbackLabel, openSlots, readPick } from './slots.js';
import { callbackText, type CallbackTextKey } from './texts.js';

const BILLING = 'billing';
/** The teams the assistant's callback offers book for (FD-81's checklist reads it). */
export const CALLBACK_TEAMS: readonly string[] = [BILLING];
const ASSISTANT: Actor = { kind: 'assistant' };
const PHONE_CHANNELS: ReadonlySet<string> = new Set(['sms', 'whatsapp', 'voice']);
const ALL = Number.MAX_SAFE_INTEGER;
type Lang = 'en' | 'es';

interface OfferRow {
  id: number;
  conversation_id: number;
  team_key: string;
  slots: string;
  lang: string;
  phone: string;
  state: 'open' | 'picked' | 'expired' | 'replaced';
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const langOf = (s: string): Lang => (s === 'es' ? 'es' : 'en');
const slotsOf = (o: OfferRow): IsoTime[] => JSON.parse(o.slots) as IsoTime[];

/**
 * The number staff will call: the conversation's own on a phone channel, else the linked patient's mobile from
 * FD-18's mirror. Read from the row it is given, never reloaded: a dry subject may have no row.
 */
function numberFor(db: Db, c: ConversationRow): string | null {
  if (c.channel !== null && PHONE_CHANNELS.has(c.channel) && c.address) return c.address;
  if (c.patient_id === null) return null;
  return getCrmPatient(db, c.patient_id)?.phone ?? null;
}

/** The conversation's open offer, the newest when there were ever two. */
function openOffer(db: Db, conversationId: number): OfferRow | null {
  return (
    (db.prepare("SELECT * FROM callback_offers WHERE conversation_id = ? AND state = 'open' ORDER BY id DESC LIMIT 1").get(conversationId) as
      | OfferRow
      | undefined) ?? null
  );
}

/** The team's next `n` open slots, now. */
function nextSlots(db: Db, teamKey: string, now: Date, p: PracticeProfile, n: number): IsoTime[] {
  return openSlots(getCallbackHours(db), teamKey, now, p, bookedCounts(db, teamKey, now.toISOString()), n);
}

interface Wording {
  lang: Lang;
  voice: boolean;
  humanName: string;
  now: Date;
  p: PracticeProfile;
}

function say(key: CallbackTextKey, slots: readonly IsoTime[], w: Wording): string {
  const label = (at: IsoTime | undefined) => (at === undefined ? undefined : callbackLabel(at, w.now, w.p, w.lang));
  const a = label(slots[0]);
  const b = label(slots[1]);
  return callbackText(key, w.lang, { humanName: w.humanName, ...(a !== undefined ? { a } : {}), ...(b !== undefined ? { b } : {}) }, { voice: w.voice });
}

const offerKey = (slots: readonly IsoTime[]): CallbackTextKey => (slots.length === 2 ? 'OFFER_TWO' : 'OFFER_ONE');
const takenKey = (slots: readonly IsoTime[]): CallbackTextKey => (slots.length === 2 ? 'TAKEN_TWO' : 'TAKEN_ONE');

/**
 * A new offer in place of the conversation's open ones (replaced), for the team's next two slots; none open → null,
 * and nothing is stored. Joins the caller's transaction.
 */
function storeOffer(db: Db, o: { conversationId: number; teamKey: string; slots: IsoTime[]; lang: Lang; phone: string; at: IsoTime }): number {
  db.prepare("UPDATE callback_offers SET state = 'replaced', updated_at = ? WHERE conversation_id = ? AND state = 'open'").run(o.at, o.conversationId);
  const info = db
    .prepare(
      "INSERT INTO callback_offers (conversation_id, team_key, slots, lang, phone, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
    )
    .run(o.conversationId, o.teamKey, JSON.stringify(o.slots), o.lang, o.phone, o.at, o.at);
  return Number(info.lastInsertRowid);
}

/**
 * FD-30's handoff offer for the money card: the next two of Billing's open callback times in place of the holding
 * message. A callback already booked on the conversation, its time still ahead, is said again (BOOKED_AGAIN) and no
 * offer is made. An open offer whose slots are all still open is said again, with no new row. With no number to call or no
 * open time it answers null, and the engine sends the holding message. It never rejects: an offer that cannot be made
 * leaves the card's own message and its hand-off. It awaits nothing but the database, and a dry run writes nothing.
 */
export function createCallbackOffer(deps: AppDeps): HandoffOffer {
  return {
    card: 'money',
    async offer(c, o) {
      try {
        const { db } = deps;
        const now = clockNow();
        const p = getPracticeProfile(db, deps.log);
        const w: Wording = { lang: o.lang, voice: c.channel === 'voice', humanName: humanFirstName(getAssistantSettings(db)), now, p };
        // One booked callback per thread: a callback still ahead is said again, and no new offer is made. A read, so a dry run is the same.
        const held = bookedAhead(db, c.id, now);
        if (held !== null) {
          if (!o.dryRun) deps.log.info({ conversation_id: c.id, callback_id: held.id, state: 'booked' }, 'callback offer repeated');
          return say('BOOKED_AGAIN', [held.at], w);
        }
        const phone = numberFor(db, c);
        if (phone === null) return null;
        const choose = (): { id: number | null; slots: IsoTime[]; repeated: boolean } | null => {
          const open = openOffer(db, c.id);
          if (open) {
            const still = new Set(nextSlots(db, open.team_key, now, p, ALL));
            const slots = slotsOf(open);
            if (slots.length > 0 && slots.every((s) => still.has(s))) return { id: open.id, slots, repeated: true };
          }
          const slots = nextSlots(db, BILLING, now, p, 2);
          if (o.dryRun) return slots.length > 0 ? { id: null, slots, repeated: false } : null;
          if (slots.length === 0) {
            db.prepare("UPDATE callback_offers SET state = 'replaced', updated_at = ? WHERE conversation_id = ? AND state = 'open'").run(now.toISOString(), c.id);
            return null;
          }
          return { id: storeOffer(db, { conversationId: c.id, teamKey: BILLING, slots, lang: o.lang, phone, at: now.toISOString() }), slots, repeated: false };
        };
        const made = o.dryRun ? choose() : db.transaction(choose).immediate();
        if (made === null) return null;
        if (!o.dryRun) deps.log.info({ conversation_id: c.id, offer_id: made.id, state: 'open', repeated: made.repeated }, 'callback offer');
        return say(offerKey(made.slots), made.slots, w);
      } catch (err) {
        // noqa: BLE001 — an offer that cannot be made must leave the money card's own message and its Billing hand-off,
        // which actOnCard sends when this answers null. The conversation id and the error class only.
        deps.log.warn({ conversation_id: c.id, err_class: classOf(err) }, 'callback offer failed');
        return null;
      }
    },
  };
}

/**
 * FD-30's reply responder for a pick: it handles the input only when the conversation has an open offer and every
 * text in it reads (readPick) as the same pick. The pick books the callback (BOOKED); a slot that is gone is offered
 * again with the next times (TAKEN_TWO, TAKEN_ONE) or, with none, NONE and the offer expires. The answer is in the
 * offer's language. A dry run reads and checks, and claims, writes and notes nothing.
 */
export function createCallbackResponder(deps: AppDeps): ReplyResponder {
  return {
    key: 'callback_pick',
    async respond(c, texts, o) {
      const { db } = deps;
      const offer = openOffer(db, c.id);
      if (!offer) return { handled: false };
      const slots = slotsOf(offer);
      const p = getPracticeProfile(db, deps.log);
      const picks = texts.map((t) => readPick(t, slots, p));
      const index = picks[0];
      if (index === undefined || index === null || picks.some((x) => x !== index)) return { handled: false };
      const at = slots[index] as IsoTime;
      const now = clockNow();
      const w: Wording = { lang: langOf(offer.lang), voice: c.channel === 'voice', humanName: humanFirstName(getAssistantSettings(db)), now, p };

      if (o.dryRun) {
        if (slotFree(db, getCallbackHours(db), offer.team_key, at, now)) {
          return { handled: true, reply: say('BOOKED', [at], w), detail: { offer_id: offer.id, result: 'booked', dry_run: true } };
        }
        const next = nextSlots(db, offer.team_key, now, p, 2);
        return next.length > 0
          ? { handled: true, reply: say(takenKey(next), next, w), detail: { offer_id: offer.id, result: 'taken', dry_run: true } }
          : { handled: true, reply: say('NONE', [], w), detail: { offer_id: offer.id, result: 'none', dry_run: true } };
      }

      try {
        const booked = await bookCallback(
          deps,
          { conversation_id: c.id, team_key: offer.team_key, at, phone: offer.phone, patient_id: c.patient_id, source: 'offer', offer_id: offer.id },
          ASSISTANT,
          o.signal,
        );
        return { handled: true, reply: say('BOOKED', [at], w), detail: { offer_id: offer.id, callback_id: booked.id, result: 'booked' } };
      } catch (err) {
        // The offer closed between the read above and the claim: nothing to answer for it, so the turn goes on.
        if (err instanceof CallbackError && err.code === 'offer_closed') return { handled: false };
        if (!(err instanceof CallbackError) || err.code !== 'slot_taken') throw err;
      }

      // The slot is gone: the next times in a new offer, or none and the offer expires.
      const again = db
        .transaction((): { id: number; slots: IsoTime[] } | null => {
          const later = clockNow();
          const next = nextSlots(db, offer.team_key, later, p, 2);
          if (next.length === 0) {
            db.prepare("UPDATE callback_offers SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'open'").run(later.toISOString(), offer.id);
            return null;
          }
          const id = storeOffer(db, { conversationId: c.id, teamKey: offer.team_key, slots: next, lang: w.lang, phone: offer.phone, at: later.toISOString() });
          return { id, slots: next };
        })
        .immediate();
      deps.log.info({ conversation_id: c.id, offer_id: offer.id, state: again ? 'replaced' : 'expired', next_offer_id: again?.id ?? null }, 'callback pick taken');
      return again
        ? { handled: true, reply: say(takenKey(again.slots), again.slots, w), detail: { offer_id: offer.id, next_offer_id: again.id, result: 'taken' } }
        : { handled: true, reply: say('NONE', [], w), detail: { offer_id: offer.id, result: 'none' } };
    },
  };
}
