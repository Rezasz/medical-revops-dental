// The YES to a hold (FD-69, D5, D18), on FD-30's reply-responder seam, first in deps.replyResponders. It answers only
// its own question: the conversation is the hold's SMS thread and the thread's latest outbound message is that hold's
// HOLD_CONFIRM, so a later waitlist offer, or anything else the practice said since, wins. The whole input must read
// (FD-31's readReply, in code) as one yes or one no.
//
// The first YES claims the hold with one conditional UPDATE (pending, not past expires_at), so two YES book once. The
// patient must match on all four fields (phone, names, date of birth); a name and birth date on file under another
// number goes to the front office and books nothing. Then the time is read again through freeWithoutHolds, booked
// under the key `hold:<id>`, and confirmed with get_appointments (FD-29's replay rule) before anyone hears "booked".
// A throw on the way gives the claim back, so the next YES replays the same key. Nothing here sends: the engine sends
// the reply as the assistant's, through the gate. A dry run reads and claims, writes and books nothing. Logs carry the
// hold id, its state and codes.

import { runAction } from '../actions/run.js';
import { whenLabel } from '../actions/slots.js';
import type { ConnectorErrorCode, RoleClient } from '../connectors/client.js';
import type { ConversationRow, ReplyResponder } from '../contracts.js';
import { addEvent } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { Appointment } from '../integrations/contracts/pms.js';
import { now as clockNow } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { countSite } from '../site/store.js';
import { readReply } from '../waitlist/match.js';
import { allowedInterval, freeWithoutHolds, holdById, type HoldRecord } from './holds.js';
import { addressLine, bookingText, type BookingTextKey } from './texts.js';

const KEY = 'booking_hold';
const VIA = 'online_booking';
const FRONT_OFFICE = 'front_office';
const SYSTEM: Actor = { kind: 'system' };
const LIVE: ReadonlySet<Appointment['status']> = new Set(['scheduled', 'confirmed']);
type Lang = 'en' | 'es';
type Pms = RoleClient<'pms'>;

interface Answer {
  reply: string | null;
  detail: Record<string, unknown>;
}

/**
 * The booking's Dentrix key, `hold:<id>`: the id zero-padded to six digits, since Dentrix takes a key of at least eight
 * characters. One hold books once, however often its YES is retried.
 */
export const holdKey = (id: number): string => `hold:${String(id).padStart(6, '0')}`;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const langOf = (s: string): Lang => (s === 'es' ? 'es' : 'en');

/**
 * The hold whose text is the thread's latest outbound message, or null. Blocked and failed messages never reached the
 * number, so they are not the latest thing it was told.
 */
function holdForThread(db: Db, c: ConversationRow): HoldRecord | null {
  const latest = db
    .prepare(
      `SELECT id FROM conversation_messages WHERE conversation_id = ? AND direction = 'out' AND kind = 'message'
         AND (delivery IS NULL OR delivery NOT IN ('blocked', 'failed')) ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(c.id) as number | undefined;
  if (latest === undefined) return null;
  return (db.prepare('SELECT * FROM booking_holds WHERE conversation_id = ? AND message_id = ?').get(c.id, latest) as HoldRecord | undefined) ?? null;
}

/** What a closed hold's own number hears when it answers again. */
const CLOSED: Record<string, BookingTextKey> = {
  booked: 'BOOKED',
  expired: 'EXPIRED',
  declined: 'RELEASED',
  taken: 'TAKEN',
  needs_team: 'CHECKING',
  failed: 'CHECKING',
};

type Who = { kind: 'patient'; id: string } | { kind: 'team' } | { kind: 'error'; code: ConnectorErrorCode };

export function createBookingResponder(deps: AppDeps): ReplyResponder {
  const { db, log } = deps;

  function say(h: HoldRecord, key: BookingTextKey): string {
    const profile = getPracticeProfile(db, log);
    const lang = langOf(h.lang);
    return bookingText(key, lang, { practice: profile.name, when: whenLabel(h, lang), address: addressLine(profile.address) });
  }

  /** The claim ends in a closed state: only from claimed, so a settled hold is never settled twice. */
  function close(h: HoldRecord, state: 'booked' | 'taken' | 'needs_team' | 'failed', appointmentId: string | null = null): void {
    db.prepare('UPDATE booking_holds SET state = ?, appointment_id = ?, closed_at = ? WHERE id = ? AND state = ?').run(
      state,
      appointmentId,
      clockNow().toISOString(),
      h.id,
      'claimed',
    );
    log.info({ hold_id: h.id, state }, 'booking hold');
  }

  /** The claim goes back to pending: the next YES may book it, under the same key. */
  function release(h: HoldRecord): void {
    const changed = db.prepare("UPDATE booking_holds SET state = 'pending' WHERE id = ? AND state = 'claimed'").run(h.id).changes;
    if (changed > 0) log.info({ hold_id: h.id, state: 'pending', released: true }, 'booking hold');
  }

  /** Someone at the front office books it by hand: the hold closed, the thread handed over, and CHECKING. */
  async function toTeam(c: ConversationRow, h: HoldRecord, state: 'needs_team' | 'failed', code: string | null): Promise<Answer> {
    close(h, state);
    const summary = `Online booking for ${whenLabel(h, 'en')} needs a check before it is booked.`;
    const handed = await runAction(deps, c.id, 'hand_off', { team: FRONT_OFFICE, summary }, { actor: SYSTEM, dryRun: false, via: VIA });
    if (!handed.ok) log.warn({ hold_id: h.id, handed_off: false }, 'booking hold hand-off failed');
    return { reply: say(h, 'CHECKING'), detail: { hold_id: h.id, result: state, ...(code !== null ? { error: code } : {}) } };
  }

  function taken(h: HoldRecord): Answer {
    close(h, 'taken');
    return { reply: say(h, 'TAKEN'), detail: { hold_id: h.id, result: 'taken' } };
  }

  /** The patient the hold is for: matched on all four fields, or new; anything in between is the front office's. */
  async function patientFor(pms: Pms, h: HoldRecord, signal: AbortSignal): Promise<Who> {
    const named = { first_name: h.first_name as string, last_name: h.last_name as string, date_of_birth: h.date_of_birth as string };
    const exact = await pms.call('find_patient', { phone: h.phone as string, ...named }, signal);
    if (!exact.ok) return { kind: 'error', code: exact.code };
    if (exact.value.matches.length === 1) return { kind: 'patient', id: (exact.value.matches[0] as { id: string }).id };
    if (exact.value.matches.length > 1) return { kind: 'team' };
    // Someone on file by name and birth date under another number: never booked from an unverified one.
    const elsewhere = await pms.call('find_patient', named, signal);
    if (!elsewhere.ok) return { kind: 'error', code: elsewhere.code };
    if (elsewhere.value.matches.length > 0) return { kind: 'team' };
    const made = await pms.call(
      'register_new_patient',
      {
        ...named,
        phone: h.phone as string,
        ...(h.email ? { email: h.email } : {}),
        preferred_language: langOf(h.lang),
        idempotency_key: `${holdKey(h.id)}:patient`,
      },
      signal,
    );
    if (!made.ok) return { kind: 'error', code: made.code };
    return made.value.created ? { kind: 'patient', id: made.value.patient.id } : { kind: 'team' };
  }

  /** The claimed hold's booking, from the patient to the confirmation; every answer it gives settles the claim. */
  async function book(c: ConversationRow, h: HoldRecord, signal: AbortSignal): Promise<Answer> {
    const pms = deps.connectors.forRole('pms');
    if (!pms) return toTeam(c, h, 'failed', 'no_pms');
    const who = await patientFor(pms, h, signal);
    if (who.kind === 'error') return toTeam(c, h, 'failed', who.code);
    if (who.kind === 'team') return toTeam(c, h, 'needs_team', null);

    const rules = getSchedulingRules(db, log);
    const minutes = rules.types.find((t) => t.type === h.type)?.minutes ?? 15;
    const [free, providers] = await Promise.all([
      freeWithoutHolds(deps, { from: h.date, to: h.date, provider_id: h.provider_id, min_minutes: minutes, except_hold: h.id }, signal),
      pms.call('list_providers', {}, signal),
    ]);
    if (!free.ok) return toTeam(c, h, 'failed', free.code);
    if (!providers.ok) return toTeam(c, h, 'failed', providers.code);
    const fits = allowedInterval(free.value.free, h, { rules, profile: getPracticeProfile(db, log), providers: providers.value.providers, now: clockNow() });
    const at = (a: Pick<Appointment, 'date' | 'start' | 'end' | 'provider_id'>): boolean => a.date === h.date && a.start === h.start && a.end === h.end && a.provider_id === h.provider_id;
    let operatory: string;
    if (fits) {
      operatory = fits.operatory_id;
    } else {
      // The time is gone. Only this patient's own visit there (a YES retried after a booking whose answer was lost) is
      // still theirs, and is booked again under the same key, which Dentrix answers with its first result.
      const listed = await pms.call('list_appointments', { from: h.date, to: h.date, patient_id: who.id, statuses: ['scheduled', 'confirmed'] }, signal);
      if (!listed.ok) return toTeam(c, h, 'failed', listed.code);
      const own = listed.value.appointments.find((a) => at(a) && a.type === h.type);
      if (!own) return taken(h);
      operatory = own.operatory_id;
    }

    const booked = await pms.call(
      'book_appointment',
      {
        patient_id: who.id,
        provider_id: h.provider_id,
        operatory_id: operatory,
        date: h.date,
        start: h.start,
        end: h.end,
        type: h.type,
        booked_by: 'online',
        idempotency_key: holdKey(h.id),
      },
      signal,
    );
    if (!booked.ok) {
      if (booked.code !== 'conflict') return toTeam(c, h, 'failed', booked.code);
      // A refusal is a taken time only when a re-read says so (PM consult 48): still free, it was about the patient.
      const again = await freeWithoutHolds(deps, { from: h.date, to: h.date, provider_id: h.provider_id, min_minutes: minutes, except_hold: h.id }, signal);
      if (!again.ok) return toTeam(c, h, 'failed', again.code);
      const stillFree = allowedInterval(again.value.free, h, { rules, profile: getPracticeProfile(db, log), providers: providers.value.providers, now: clockNow() });
      return stillFree ? toTeam(c, h, 'needs_team', 'refused') : taken(h);
    }
    const appointmentId = booked.value.appointment.id;
    // Dentrix answers a replayed key with its first answer whatever happened since: booked only when live, theirs, there.
    const seen = await pms.call('get_appointments', { ids: [appointmentId] }, signal);
    if (!seen.ok) return toTeam(c, h, 'failed', seen.code);
    const visit = seen.value.appointments.find((a) => a.id === appointmentId);
    if (!visit || visit.patient_id !== who.id || !LIVE.has(visit.status) || !at(visit)) return toTeam(c, h, 'failed', 'not_confirmed');

    db.transaction(() => {
      close(h, 'booked', appointmentId);
      const seenEvent = db
        .prepare("SELECT 1 FROM conversation_events WHERE conversation_id = ? AND type = 'visit_booked' AND json_extract(detail, '$.appointment_id') = ?")
        .get(c.id, appointmentId);
      if (!seenEvent) addEvent(db, c.id, 'visit_booked', { appointment_id: appointmentId, rescheduled: false, via: VIA }, SYSTEM);
      countSite(db, h.page_id ?? 0, 'bookings');
    }).immediate();
    return { reply: say(h, 'BOOKED'), detail: { hold_id: h.id, result: 'booked', appointment_id: appointmentId } };
  }

  return {
    key: KEY,
    async respond(c, texts, o) {
      if (c.kind !== 'patient' || c.channel !== 'sms') return { handled: false };
      const hold = holdForThread(db, c);
      if (!hold) return { handled: false };
      const reads = texts.map((t) => readReply(t));
      const answer = reads[0];
      if (answer === undefined || answer === null || reads.some((x) => x !== answer)) return { handled: false };
      const done = (a: Answer) => ({ handled: true as const, reply: a.reply, detail: a.detail });
      const closed = (state: string) => done({ reply: Object.hasOwn(CLOSED, state) ? say(hold, CLOSED[state] as BookingTextKey) : null, detail: { hold_id: hold.id, result: 'closed', state } });

      if (o.dryRun) {
        const pending = hold.state === 'pending' && Date.parse(hold.expires_at) > clockNow().getTime();
        if (!pending) return closed(hold.state === 'pending' ? 'expired' : hold.state);
        return done({ reply: say(hold, answer === 'yes' ? 'BOOKED' : 'RELEASED'), detail: { hold_id: hold.id, result: answer === 'yes' ? 'booked' : 'declined', dry_run: true } });
      }

      // One immediate transaction, with no await inside: the claim, or the hold's state as it now stands.
      const claim = db
        .transaction((): string => {
          const at = clockNow().toISOString();
          if (answer === 'no') {
            const n = db.prepare("UPDATE booking_holds SET state = 'declined', closed_at = ? WHERE id = ? AND state = 'pending' AND expires_at > ?").run(at, hold.id, at).changes;
            if (n === 1) return 'released';
          } else {
            const n = db.prepare("UPDATE booking_holds SET state = 'claimed' WHERE id = ? AND state = 'pending' AND expires_at > ?").run(hold.id, at).changes;
            if (n === 1) return 'mine';
          }
          const cur = holdById(db, hold.id) as HoldRecord;
          // Past its time and not yet swept: it expires now, and nothing more is ever sent for it.
          if (cur.state === 'pending') {
            db.prepare("UPDATE booking_holds SET state = 'expired', closed_at = ? WHERE id = ? AND state = 'pending'").run(at, hold.id);
            return 'expired';
          }
          return cur.state;
        })
        .immediate();
      log.info({ hold_id: hold.id, state: claim }, 'booking hold');
      if (claim === 'released') return done({ reply: say(hold, 'RELEASED'), detail: { hold_id: hold.id, result: 'declined' } });
      // Another YES is booking it now: that one answers, this one says nothing.
      if (claim === 'claimed') return done({ reply: null, detail: { hold_id: hold.id, result: 'busy' } });
      if (claim !== 'mine') return closed(claim);

      let settled = false;
      try {
        const answered = await book(c, { ...hold, state: 'claimed' }, o.signal);
        settled = true;
        return done(answered);
      } catch (err) {
        log.warn({ hold_id: hold.id, err_class: classOf(err) }, 'booking hold failed');
        throw err;
      } finally {
        if (!settled) release(hold);
      }
    },
  };
}
