// The reply to a waitlist offer (plan FD-31), on FD-30's reply-responder seam. A whole input that reads as one yes or
// one no (readReply, in code: never the model) answers the conversation's offer. The first YES claims the fill in one
// immediate transaction, checks the time again against the rules and Dentrix, books it (or moves the patient's later
// visit there), confirms it with get_appointments, closes the fill and takes the patient off the waitlist. Nothing here
// sends: the engine sends the answer as the assistant's reply, through the gate. A dry run reads and checks, and
// claims, writes and sends nothing. Logs carry fill and offer ids, states and error classes only.

import { runAction } from '../actions/run.js';
import { freeWithoutHolds } from '../booking/holds.js';
import { slotLabel } from '../actions/slots.js';
import type { ConnectorErrorCode, RoleClient } from '../connectors/client.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import type { ConversationRow, ReplyResponder } from '../contracts.js';
import { addEvent } from '../conversations/core.js';
import { refreshPatient } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { isSlotAllowed } from '../scheduling/slots.js';
import { closeFillIn, fillById, isClaimed, offerById, providerNameIn, removeEntry, slotOf, WORKFLOW_ACTOR, type FillRow, type OfferedSlot, type OfferRow } from './fill.js';
import { readExplicitReply, readReply } from './match.js';
import { fillText, type FillTextKey } from './texts.js';

const KEY = 'waitlist_offer';
const VIA = 'cancellation_fill';
const FRONT_OFFICE = 'front_office';
const LIVE: ReadonlySet<Appointment['status']> = new Set(['scheduled', 'confirmed']);
const HANDOFF_NOTE = 'A waitlist patient said yes to an earlier time, and Dentrix could not confirm it. Please book it in Dentrix and confirm it with them:';
type Lang = 'en' | 'es';
type Pms = RoleClient<'pms'>;

interface Answer {
  reply: string;
  detail: Record<string, unknown>;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const langOf = (s: string): Lang => (s === 'es' ? 'es' : 'en');
const expiredAt = (o: Pick<OfferRow, 'expires_at'>, nowMs: number): boolean => o.expires_at !== null && Date.parse(o.expires_at) <= nowMs;

/** What a reply to a closed offer hears: TAKEN when the time was booked (here or elsewhere), else EXPIRED. */
function closedKey(o: Pick<OfferRow, 'state'>, f: Pick<FillRow, 'state' | 'reason'> | null): FillTextKey {
  if (o.state === 'taken' || f?.state === 'filled' || f?.reason === 'taken_elsewhere') return 'TAKEN';
  return 'EXPIRED';
}

/**
 * The offer a yes or no in this conversation answers: its newest open offer; else its newest offer that closed without
 * them (taken or expired), while that offer's text is still the practice's latest message to them.
 */
function offerFor(db: Db, c: ConversationRow): OfferRow | null {
  const open = db.prepare("SELECT * FROM waitlist_offers WHERE conversation_id = ? AND state = 'sent' ORDER BY id DESC LIMIT 1").get(c.id) as OfferRow | undefined;
  if (open) return open;
  const closed = db
    .prepare("SELECT * FROM waitlist_offers WHERE conversation_id = ? AND state IN ('taken', 'expired') ORDER BY id DESC LIMIT 1")
    .get(c.id) as OfferRow | undefined;
  if (!closed) return null;
  return practiceSpokeAfter(db, c, closed.id) === true ? null : closed;
}

/**
 * Whether the practice has sent anything after the offer's own message (its send_log row, `offer:<id>`, sent) that was
 * not blocked or failed; null when the offer's message cannot be found.
 */
function practiceSpokeAfter(db: Db, c: ConversationRow, offerId: number): boolean | null {
  const messageId = db.prepare("SELECT message_id FROM send_log WHERE client_ref = ? AND outcome = 'sent'").pluck().get(`offer:${offerId}`) as number | null | undefined;
  if (messageId === undefined || messageId === null) return null;
  return (
    db
      .prepare("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND id > ? AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed'))")
      .get(c.id, messageId) !== undefined
  );
}

/** The patient's own live visit at the slot: what a YES retried after a booking it never heard back from finds. */
async function ownAt(pms: Pms, patientId: string, s: OfferedSlot, signal: AbortSignal): Promise<{ ok: true; visit: Appointment | null } | { ok: false; code: ConnectorErrorCode }> {
  const listed = await pms.call('list_appointments', { from: s.date, to: s.date, patient_id: patientId, statuses: ['scheduled', 'confirmed'] }, signal);
  if (!listed.ok) return listed;
  const visit = listed.value.appointments.find((a) => a.date === s.date && a.start === s.start && a.end === s.end && a.provider_id === s.provider_id) ?? null;
  return { ok: true, visit };
}

/**
 * Whether the slot is still one FD-28's rules allow, against Dentrix's free time read now with open online holds taken
 * out (FD-69); with the label to say it by.
 */
async function recheck(
  deps: Pick<AppDeps, 'db' | 'log' | 'connectors'>,
  pms: Pms,
  s: OfferedSlot,
  lang: Lang,
  signal: AbortSignal,
): Promise<{ ok: true; allowed: boolean; label: string } | { ok: false; code: ConnectorErrorCode }> {
  const rules = getSchedulingRules(deps.db, deps.log);
  const minutes = rules.types.find((t) => t.type === s.type)?.minutes ?? 15;
  const [free, providers] = await Promise.all([
    freeWithoutHolds(deps, { from: s.date, to: s.date, provider_id: s.provider_id, min_minutes: minutes }, signal),
    pms.call('list_providers', {}, signal),
  ]);
  if (!free.ok) return free;
  if (!providers.ok) return providers;
  const names = Object.fromEntries(providers.value.providers.map((p) => [p.id, p.name]));
  const ctx = { rules, profile: getPracticeProfile(deps.db, deps.log), providers: providers.value.providers, now: clockNow() };
  return { ok: true, allowed: isSlotAllowed(free.value.free, s, s.type, ctx), label: slotLabel(s, providerNameIn(names, s.provider_id), lang) };
}

/** The claim goes back: the offer is open again, and the fill can be claimed by the next YES. */
function release(deps: Pick<AppDeps, 'db' | 'log'>, offerId: number): void {
  const changed = deps.db.prepare("UPDATE waitlist_offers SET state = 'sent', updated_at = ? WHERE id = ? AND state = 'accepted'").run(clockNow().toISOString(), offerId).changes;
  if (changed > 0) deps.log.info({ offer_id: offerId, state: 'sent', released: true }, 'waitlist offer');
}

/** FD-29's one visit_booked event per booked visit, on the patient's conversation (a retried booking writes none). */
function visitBookedIn(db: Db, conversationId: number, appointmentId: string, rescheduled: boolean): void {
  if (!rescheduled) {
    const seen = db
      .prepare(
        "SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked' AND json_extract(detail, '$.appointment_id') = ? AND json_extract(detail, '$.rescheduled') = 0",
      )
      .get(conversationId, appointmentId);
    if (seen) return;
  }
  addEvent(db, conversationId, 'visit_booked', { appointment_id: appointmentId, rescheduled, via: VIA }, WORKFLOW_ACTOR);
}

/**
 * FD-30's reply responder for a waitlist offer. It handles the input only when the conversation has an offer to
 * answer (offerFor) and every text in it reads, with readReply, as the same yes or the same no; anything else is left
 * to the normal turn, so the classifier still sees whatever else the patient wrote. After the practice has sent
 * anything since an open offer, readExplicitReply reads instead.
 */
export function createOfferResponder(deps: AppDeps): ReplyResponder {
  /** The time is gone: the offer taken, the fill unfilled taken_elsewhere, and TAKEN. */
  function takenElsewhere(offer: OfferRow, lang: Lang): Answer {
    const { db } = deps;
    db.transaction(() => {
      const at = clockNow().toISOString();
      db.prepare("UPDATE waitlist_offers SET state = 'taken', updated_at = ? WHERE id = ? AND state = 'accepted'").run(at, offer.id);
      closeFillIn(db, offer.fill_id, 'unfilled', { reason: 'taken_elsewhere', at });
    }).immediate();
    deps.log.info({ fill_id: offer.fill_id, offer_id: offer.id, state: 'taken', reason: 'taken_elsewhere' }, 'waitlist offer');
    return { reply: fillText('TAKEN', lang), detail: { offer_id: offer.id, fill_id: offer.fill_id, result: 'taken' } };
  }

  /** Dentrix could not answer: the claim released, the conversation handed to the front office, and CONFIRMING. */
  async function unconfirmed(c: ConversationRow, offer: OfferRow, lang: Lang, code: ConnectorErrorCode | 'no_pms'): Promise<Answer> {
    release(deps, offer.id);
    const s = slotOf(offer);
    const name = deps.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(s.provider_id) as string | undefined;
    const handed = await runAction(
      deps,
      c.id,
      'hand_off',
      { team: FRONT_OFFICE, summary: `${HANDOFF_NOTE} ${slotLabel(s, name ?? '', 'en')}.`, priority: 'high' },
      { actor: WORKFLOW_ACTOR, dryRun: false, via: VIA },
    );
    deps.log.warn({ fill_id: offer.fill_id, offer_id: offer.id, state: 'sent', err: code, handed_off: handed.ok }, 'waitlist offer unconfirmed');
    return { reply: fillText('CONFIRMING', lang), detail: { offer_id: offer.id, fill_id: offer.fill_id, result: 'confirming', error: code } };
  }

  /** The claimed offer's booking, from the re-check to the waitlist; every answer it gives settles the claim. */
  async function book(c: ConversationRow, offer: OfferRow, lang: Lang, signal: AbortSignal): Promise<Answer> {
    const { db } = deps;
    const pms = deps.connectors.forRole('pms');
    if (!pms) return unconfirmed(c, offer, lang, 'no_pms');
    const s = slotOf(offer);
    const checked = await recheck(deps, pms, s, lang, signal);
    if (!checked.ok) return unconfirmed(c, offer, lang, checked.code);

    let appointmentId: string;
    if (checked.allowed) {
      const key = `waitlist_offer:${offer.id}`;
      const wrote =
        offer.moves !== null
          ? await pms.call(
              'reschedule_appointment',
              { appointment_id: offer.moves, date: s.date, start: s.start, end: s.end, provider_id: s.provider_id, operatory_id: s.operatory_id, idempotency_key: key },
              signal,
            )
          : await pms.call(
              'book_appointment',
              {
                patient_id: offer.patient_id,
                provider_id: s.provider_id,
                operatory_id: s.operatory_id,
                date: s.date,
                start: s.start,
                end: s.end,
                type: s.type,
                booked_by: 'assistant',
                idempotency_key: key,
              },
              signal,
            );
      if (!wrote.ok) return wrote.code === 'conflict' ? takenElsewhere(offer, lang) : unconfirmed(c, offer, lang, wrote.code);
      appointmentId = wrote.value.appointment.id;
    } else {
      // The time is no longer free. Only this patient's own visit there (a YES retried after a booking whose answer was
      // lost) is still theirs.
      const own = await ownAt(pms, offer.patient_id, s, signal);
      if (!own.ok) return unconfirmed(c, offer, lang, own.code);
      if (own.visit === null) return takenElsewhere(offer, lang);
      appointmentId = own.visit.id;
    }

    // Dentrix answers a replayed key with its first answer whatever happened since: the visit is booked only when it is
    // live, the patient's, and at the slot now.
    const seen = await pms.call('get_appointments', { ids: [appointmentId] }, signal);
    if (!seen.ok) return unconfirmed(c, offer, lang, seen.code);
    const visit = seen.value.appointments.find((a) => a.id === appointmentId);
    const there =
      visit !== undefined &&
      visit.patient_id === offer.patient_id &&
      LIVE.has(visit.status) &&
      visit.date === s.date &&
      visit.start === s.start &&
      visit.end === s.end &&
      visit.provider_id === s.provider_id;
    if (!there) return takenElsewhere(offer, lang);

    db.transaction(() => {
      closeFillIn(db, offer.fill_id, 'filled', { bookedAppointmentId: appointmentId, at: clockNow().toISOString() });
      visitBookedIn(db, c.id, appointmentId, offer.moves !== null);
    }).immediate();
    deps.log.info({ fill_id: offer.fill_id, offer_id: offer.id, state: 'accepted', fill_state: 'filled' }, 'waitlist offer');
    // The mirror sees the visit now, not at the next sync; a refresh or a removal that fails is retried later.
    try {
      await refreshPatient(deps, offer.patient_id, signal, { force: true });
    } catch (err) {
      // noqa: BLE001 — the booking stands; the mirror catches up at the next sync. Class only.
      deps.log.warn({ fill_id: offer.fill_id, err_class: classOf(err) }, 'waitlist refresh failed');
    }
    try {
      await removeEntry(deps, offer.fill_id, signal);
    } catch (err) {
      // noqa: BLE001 — the booking stands; the sweep retries the removal until it is done. Class only.
      deps.log.warn({ fill_id: offer.fill_id, err_class: classOf(err) }, 'waitlist removal failed');
    }
    return { reply: fillText('BOOKED', lang, { label: checked.label }), detail: { offer_id: offer.id, fill_id: offer.fill_id, result: 'booked', appointment_id: appointmentId } };
  }

  /** A dry YES: what the patient would hear, with nothing claimed, written or sent. */
  async function dryYes(offer: OfferRow, lang: Lang, signal: AbortSignal): Promise<Answer> {
    const detail = (result: string) => ({ offer_id: offer.id, fill_id: offer.fill_id, result, dry_run: true });
    if (isClaimed(deps.db, offer.fill_id)) return { reply: fillText('TAKEN', lang), detail: detail('taken') };
    const pms = deps.connectors.forRole('pms');
    if (!pms) return { reply: fillText('CONFIRMING', lang), detail: detail('confirming') };
    const s = slotOf(offer);
    const checked = await recheck(deps, pms, s, lang, signal);
    if (!checked.ok) return { reply: fillText('CONFIRMING', lang), detail: detail('confirming') };
    if (checked.allowed) return { reply: fillText('BOOKED', lang, { label: checked.label }), detail: detail('booked') };
    const own = await ownAt(pms, offer.patient_id, s, signal);
    if (!own.ok) return { reply: fillText('CONFIRMING', lang), detail: detail('confirming') };
    return own.visit !== null ? { reply: fillText('BOOKED', lang, { label: checked.label }), detail: detail('booked') } : { reply: fillText('TAKEN', lang), detail: detail('taken') };
  }

  return {
    key: KEY,
    async respond(c, texts, o) {
      const { db } = deps;
      const offer = offerFor(db, c);
      if (!offer) return { handled: false };
      // Once the practice has spoken since the offer, a bare "ok" or "no" may be about what it said: only the explicit
      // yes and no answer. An offer whose message cannot be found is read as before.
      const read = offer.state === 'sent' && practiceSpokeAfter(db, c, offer.id) === true ? readExplicitReply : readReply;
      const reads = texts.map((t) => read(t));
      const answer = reads[0];
      if (answer === undefined || answer === null || reads.some((x) => x !== answer)) return { handled: false };
      const lang = langOf(offer.lang);
      const done = (a: Answer) => ({ handled: true as const, reply: a.reply, detail: a.detail });
      const closed = (o2: OfferRow, key: FillTextKey) => done({ reply: fillText(key, lang), detail: { offer_id: o2.id, fill_id: o2.fill_id, result: 'closed', state: o2.state } });
      const nowMs = clockNow().getTime();

      if (offer.state !== 'sent') return closed(offer, closedKey(offer, fillById(db, offer.fill_id)));

      if (o.dryRun) {
        if (expiredAt(offer, nowMs)) return closed(offer, 'EXPIRED');
        if (answer === 'no') return done({ reply: fillText('DECLINED', lang), detail: { offer_id: offer.id, fill_id: offer.fill_id, result: 'declined', dry_run: true } });
        return done(await dryYes(offer, lang, o.signal));
      }

      // One immediate transaction, with no await inside: the offer still open, the fill still offering and unclaimed.
      const claim = db
        .transaction((): { kind: 'claimed' | 'declined' } | { kind: 'closed'; key: FillTextKey } => {
          const cur = offerById(db, offer.id);
          const fill = fillById(db, offer.fill_id);
          if (!cur || cur.state !== 'sent' || !fill || fill.state !== 'offering') return { kind: 'closed', key: closedKey(cur ?? offer, fill) };
          const at = clockNow().toISOString();
          if (expiredAt(cur, nowMs)) {
            db.prepare("UPDATE waitlist_offers SET state = 'expired', updated_at = ? WHERE id = ?").run(at, cur.id);
            return { kind: 'closed', key: 'EXPIRED' };
          }
          if (answer === 'no') {
            db.prepare("UPDATE waitlist_offers SET state = 'declined', updated_at = ? WHERE id = ?").run(at, cur.id);
            return { kind: 'declined' };
          }
          // Another YES to this fill is being booked.
          if (isClaimed(db, fill.id)) return { kind: 'closed', key: 'TAKEN' };
          db.prepare("UPDATE waitlist_offers SET state = 'accepted', updated_at = ? WHERE id = ?").run(at, cur.id);
          return { kind: 'claimed' };
        })
        .immediate();
      if (claim.kind === 'closed') {
        deps.log.info({ fill_id: offer.fill_id, offer_id: offer.id, state: 'closed' }, 'waitlist offer');
        return closed(offer, claim.key);
      }
      if (claim.kind === 'declined') {
        deps.log.info({ fill_id: offer.fill_id, offer_id: offer.id, state: 'declined' }, 'waitlist offer');
        return done({ reply: fillText('DECLINED', lang), detail: { offer_id: offer.id, fill_id: offer.fill_id, result: 'declined' } });
      }
      deps.log.info({ fill_id: offer.fill_id, offer_id: offer.id, state: 'accepted' }, 'waitlist offer');
      // book settles the claim on every answer it gives. A throw or an abort on the way does not: the claim is released
      // here, before the error leaves, so the fill is never left held.
      let settled = false;
      try {
        const answered = await book(c, { ...offer, state: 'accepted' }, lang, o.signal);
        settled = true;
        return done(answered);
      } finally {
        if (!settled) release(deps, offer.id);
      }
    },
  };
}
