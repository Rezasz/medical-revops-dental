import { whenLabel } from '../../actions/slots.js';
import type { ConversationActor } from '../../contracts.js';
import { deriveSeed, type Random } from '../../lib/random.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { FILLS_PER_WEEK, FILL_FILLED_SHARE } from './mix.js';
import { Acts, MINUTE_MS, hoursOn, instantAt, minuteIn, routesOf, sortByTime, textAddress, type BookingRoute } from './plan.js';
import { fillMessage, fillYes } from './texts.js';
import type { HistoryAction, HistoryBooking, HistoryContext, HistoryPart } from './types.js';

// The fills part (FD-78): cancellation fills (FD-31). A fill is one freed time offered to waitlist patients by text.
// About two a week, 60 % of them filled through an offer: those are the bookings routed here (plan.ts), each made when
// its patient said YES, with the earlier offers declined or left to expire. An unfilled fill keeps its offers closed
// and no thread. Every offer's text is the fill's own, sent by the waitlist workflow, and no patient who opted out of
// texts is offered a time.
//
// Billing's callbacks are planned with the hand-offs that book them (episodes.ts), not here.

const WORKFLOW: ConversationActor = { kind: 'workflow', key: 'waitlist_offer' };
const iso = (ms: number): string => new Date(ms).toISOString();

const slotOf = (b: Pick<HistoryBooking, 'date' | 'start' | 'end' | 'provider_id' | 'operatory_id' | 'type'>): Record<string, unknown> => ({
  date: b.date,
  start: b.start,
  end: b.end,
  provider_id: b.provider_id,
  operatory_id: b.operatory_id,
  block_id: `demo:${b.provider_id}:${b.date}`,
  block_kind: b.type === 'prophy' || b.type === 'perio_maint' ? 'hygiene' : 'restorative',
  matches_preference: false,
  type: b.type,
});

type OfferState = 'declined' | 'expired';

function fillRow(b: Pick<HistoryBooking, 'date' | 'start' | 'end' | 'provider_id' | 'type'>, state: 'filled' | 'unfilled', round: number, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    ref: `gap:${b.date}:${b.provider_id}:${b.start}`,
    appointment_id: null,
    patient_id: null,
    date: b.date,
    start: b.start,
    end: b.end,
    provider_id: b.provider_id,
    type: b.type,
    state,
    reason: null,
    round,
    retry_at: null,
    booked_appointment_id: null,
    entry_removed: state === 'filled' ? 1 : 0,
    entries: null,
    ...extra,
  };
}

/** An offer to a waitlist patient who did not take it; they are never a thread, so no conversation. */
function declinedOffer(ctx: HistoryContext, b: HistoryBooking, patientId: string, lang: string, state: OfferState, rank: number, round: number, at: number, rng: Random): Record<string, unknown> {
  return {
    entry_id: `wl_${deriveSeed(ctx.seed, 'entry', patientId, b.appointment_id).toString(16)}`,
    patient_id: patientId,
    conversation_id: null,
    round,
    rank,
    slot: JSON.stringify(slotOf(b)),
    moves: null,
    lang,
    state,
    expires_at: iso(at + 30 * MINUTE_MS),
    updated_at: iso(at + minuteIn(rng, 5, 30) * MINUTE_MS),
  };
}

function others(ctx: HistoryContext, b: HistoryBooking, count: number, rng: Random): HistoryContext['patients'] {
  const pool = ctx.patients.filter((p) => p.id !== b.patient_id && textAddress(p, 'sms') !== null);
  return pool.length === 0 ? [] : rng.shuffle(pool).slice(0, count);
}

/** The fill a booking routed here was made through: offers declined, then the patient's YES, then the booking itself. */
function filledEpisode(ctx: HistoryContext, day: LocalDate, k: number, r: BookingRoute, rng: Random): HistoryAction[] {
  const a = new Acts(`fill:${day}:${String(k).padStart(2, '0')}`);
  const b = r.booking;
  const lang = r.patient.lang;
  const created = new Date(b.created_at).getTime();
  const offerAt = created - minuteIn(rng, 8, 45) * MINUTE_MS;
  const fillAt = offerAt - minuteIn(rng, 1, 10) * MINUTE_MS;
  const earlier = others(ctx, b, rng.int(0, 2), rng);
  const round = earlier.length >= 2 ? 2 : 1;
  const label = whenLabel({ date: b.date, start: b.start }, lang);

  a.add(fillAt, { kind: 'row', table: 'waitlist_fills', values: fillRow(b, 'filled', round, { booked_appointment_id: b.appointment_id, updated_at: iso(created + 1000) }) });
  earlier.forEach((p, i) => a.add(fillAt + 5000 + i, { kind: 'row', table: 'waitlist_offers', values: declinedOffer(ctx, b, p.id, p.lang, rng.chance(0.5) ? 'declined' : 'expired', i + 1, 1, fillAt + 5000, rng) }));

  a.add(offerAt, { kind: 'open', channel: 'sms', address: r.thread.address, patient_id: r.patient.id });
  a.add(offerAt, { kind: 'outbound', author: WORKFLOW, text: fillMessage('offer', lang, label) });
  a.add(offerAt + 1000, {
    kind: 'row',
    table: 'waitlist_offers',
    values: {
      entry_id: `wl_${deriveSeed(ctx.seed, 'entry', r.patient.id, b.appointment_id).toString(16)}`,
      patient_id: r.patient.id,
      round,
      rank: earlier.length + 1,
      slot: JSON.stringify(slotOf(b)),
      moves: null,
      lang,
      state: 'accepted',
      expires_at: iso(offerAt + 30 * MINUTE_MS),
      updated_at: iso(created),
    },
  });
  a.add(created - 20_000, { kind: 'inbound', channel: 'sms', address: r.thread.address, patient_id: r.patient.id, text: fillYes(lang) });
  a.add(created, { kind: 'event', type: 'visit_booked', detail: { appointment_id: b.appointment_id, rescheduled: false, via: r.via }, actor: WORKFLOW });
  a.add(created + 2000, { kind: 'outbound', author: WORKFLOW, text: fillMessage('booked', lang, label) });
  a.add(created + minuteIn(rng, 1, 3) * MINUTE_MS, { kind: 'resolve', actor: WORKFLOW });
  return a.list;
}

/** A freed time nobody took: the fill closes unfilled, its offers declined or expired, and no thread opens. */
function unfilledEpisode(ctx: HistoryContext, day: LocalDate, k: number, hours: { open: number; close: number }, rng: Random): HistoryAction[] {
  const a = new Acts(`fill:${day}:u${String(k).padStart(2, '0')}`);
  const model = rng.pick(ctx.bookings);
  const slot = { ...model, date: addDays(day, rng.int(1, 4)) };
  const at = instantAt(day, minuteIn(rng, hours.open + 30, hours.close - 120), rng.int(0, 59)).getTime();
  const picked = others(ctx, model, rng.int(0, 2), rng);
  const reason = picked.length === 0 ? 'no_match' : rng.pick(['no_match', 'too_late', 'taken_elsewhere']);
  const closedAt = at + minuteIn(rng, 20, 90) * MINUTE_MS;
  a.add(at, { kind: 'row', table: 'waitlist_fills', values: fillRow(slot, 'unfilled', picked.length > 0 ? 1 : 0, { reason, updated_at: iso(closedAt) }) });
  picked.forEach((p, i) => a.add(at + 5000 + i, { kind: 'row', table: 'waitlist_offers', values: declinedOffer(ctx, slot, p.id, p.lang, i === 0 ? 'declined' : 'expired', i + 1, 1, at + 5000, rng) }));
  return a.list;
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  const hours = hoursOn(ctx.profile, day);
  const out: HistoryAction[] = [];
  let k = 0;
  for (const r of (routesOf(ctx).byDay.get(day) ?? []).filter((x) => x.part === 'fills')) out.push(...filledEpisode(ctx, day, k++, r, rng));
  if (hours !== null && ctx.bookings.length > 0) {
    const openDays = (['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const).filter((w) => ctx.profile.hours[w] !== null).length;
    const rate = (FILLS_PER_WEEK * (1 - FILL_FILLED_SHARE)) / Math.max(1, openDays);
    if (rng.chance(rate)) out.push(...unfilledEpisode(ctx, day, 0, hours, rng));
  }
  return sortByTime(out);
}

export const fillsPart: HistoryPart = { key: 'fills', plan };
