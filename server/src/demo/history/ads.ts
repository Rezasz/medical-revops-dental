import { greetingName, speedToLeadText } from '../../ads/texts.js';
import type { AdLead } from '../../integrations/contracts/ads.js';
import { deriveSeed, type Random } from '../../lib/random.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { numbersOf, personOf, pickWeighted } from './growth.js';
import { ASSISTANT, Acts, MINUTE_MS, exchange, instantAt, minuteIn, routesOf, sortByTime, type BookingRoute } from './plan.js';
import { inboundText, replyText, type Lang } from './texts.js';
import type { HistoryAction, HistoryCampaign, HistoryContext, HistoryPart } from './types.js';

// The ads part (FD-102): the leads the paid campaigns brought. A lead is FD-73's `receiveAdLead` on the lead's own text thread,
// then the assistant's speed-to-lead text 5 to 40 seconds later (the text `sendSpeedToLead` sends), then the lead's request answered.
//
// The leads come from the two lead-form campaigns only, about 1 per $60 of their spend (growth.ts `leadPlan`). 30 % of them book,
// and the booked lead rides a booking FD-78 already made (ruling 3): the assistant's booking on the patient's own text thread, which
// `routesOf` sends to `episodes`. The lead's intake runs on that thread, at least 15 minutes before the booking, so FD-78's booking
// episode continues on the same conversation and its `visit_booked` is the event FD-73's `bookedByCampaign` counts. History writes
// no booking here. A lead that does not book is an invented person on a free number (ruling 8): the person replies the same day,
// the assistant answers, and the thread is resolved, so the live speed-to-lead follow-up finds no thread left to text (ruling 13).
// The other campaigns bring site visitors, which the website part writes. With no ad account nothing is written.


const MESSAGES: Record<Lang, readonly string[]> = {
  en: ['I would like to book a first visit.', 'Do you have any openings this week?', 'I saw your ad and would like more information.'],
  es: ['Quisiera agendar una primera visita.', '¿Tienen citas disponibles esta semana?', 'Vi su anuncio y quisiera más información.'],
};

/** What a lead answers when it is not a question: not now. */
const NOT_NOW: Record<Lang, readonly string[]> = {
  en: ['Not right now, thank you.', 'Maybe later, thanks.', 'I will reach out when I am ready.'],
  es: ['Ahora no, gracias.', 'Quizás más adelante, gracias.', 'Les escribo cuando esté listo.'],
};

/** The share of the leads that answer with a question; the rest say not now. */
const QUESTION_SHARE = 0.7;
const DAY_MINUTES = 24 * 60;

/** The lead-form campaign a lead came through: by its share of that day's lead-form spend; with none spent that day, any lead-form campaign. */
function campaignOf(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryCampaign | null {
  const ads = ctx.growth?.ads;
  if (!ads) return null;
  const lead = ads.campaigns.filter((c) => c.type === 'lead_form');
  const spent = pickWeighted(rng, lead, (c) => ads.spend[day]?.[c.id] ?? 0);
  return spent ?? (lead.length > 0 ? rng.pick(lead) : null);
}

/** The platform's lead id: invented, in its own form (`lead_` and letters or digits), and the same for the same lead. */
function leadId(ctx: HistoryContext, ...key: string[]): string {
  return `lead_h${deriveSeed(ctx.seed, 'lead', ...key).toString(36).padStart(7, '0')}${deriveSeed(ctx.seed, 'leadb', ...key).toString(36).padStart(7, '0')}`;
}

/** About one lead per this much of the lead-form campaigns' spend (ruling 4). */
const LEAD_COST_CENTS = 6000;
/** The share of the window's leads that book. */
const LEAD_BOOK_SHARE = 0.3;
/** A booked lead arrives at least this long before its booking, so the booking's own episode (6 to 12 minutes) comes after it. */
const LEAD_MIN_LEAD_MINUTES = 15;

export interface LeadPlan {
  /** the window's lead-form spend in cents, and what it supplies: leads, booked leads and the bookings eligible to be one */
  spend: number;
  leads: number;
  booked: number;
  eligible: number;
  /** by practice day: the bookings that get a lead (in booking order) and the leads that do not book */
  byDay: Map<LocalDate, { booked: BookingRoute[]; fresh: number }>;
}

const BOOKED_ORDER: Readonly<Record<string, number>> = { new_patient_exam: 0, emergency: 1 };

/** Lead-form spend by practice day, in cents, from the campaigns the context holds. */
export function leadFormSpend(ctx: HistoryContext): Map<LocalDate, number> {
  const out = new Map<LocalDate, number>();
  const ads = ctx.growth?.ads;
  if (!ads) return out;
  const lead = new Set(ads.campaigns.filter((c) => c.type === 'lead_form').map((c) => c.id));
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) {
    let sum = 0;
    for (const [id, cents] of Object.entries(ads.spend[d] ?? {})) if (lead.has(id)) sum += cents;
    out.set(d, sum);
  }
  return out;
}

const leadPlans = new WeakMap<HistoryContext, LeadPlan>();

/**
 * The window's ad leads. They follow the lead-form spend, about 1 per $60, and 30 % of them book: `round(0.30 × L)` booked
 * leads, each riding a booking FD-78's routes send to `episodes` that the assistant made on the patient's own text thread and
 * Dentrix still holds (ruling 3: history writes no booking of its own). Short of such bookings the booked leads follow the
 * supply, `L = round(E / 0.30)`, and the leads that do not book are cut back day by day in proportion to spend (ruling 4).
 */
export function leadPlan(ctx: HistoryContext): LeadPlan {
  const hit = leadPlans.get(ctx);
  if (hit) return hit;
  const byDay = new Map<LocalDate, { booked: BookingRoute[]; fresh: number }>();
  const plan: LeadPlan = { spend: 0, leads: 0, booked: 0, eligible: 0, byDay };
  leadPlans.set(ctx, plan);
  const ads = ctx.growth?.ads;
  if (!ads) return plan;

  const spend = leadFormSpend(ctx);
  const total = [...spend.values()].reduce((a, b) => a + b, 0);
  plan.spend = total;
  if (total <= 0) return plan;

  const standing = ctx.growth?.standing ?? new Set<string>();
  const eligible = routesOf(ctx)
    .all.filter(
      (r) =>
        r.part === 'episodes' &&
        r.booking.booked_by === 'assistant' &&
        r.thread.channel === 'sms' &&
        standing.has(r.booking.appointment_id) &&
        Date.parse(r.booking.created_at) - instantAt(r.day, 0).getTime() >= LEAD_MIN_LEAD_MINUTES * MINUTE_MS,
    )
    .sort(
      (a, b) =>
        (BOOKED_ORDER[a.booking.type] ?? 2) - (BOOKED_ORDER[b.booking.type] ?? 2) ||
        deriveSeed(ctx.seed, 'adlead', a.booking.appointment_id) - deriveSeed(ctx.seed, 'adlead', b.booking.appointment_id) ||
        a.booking.appointment_id.localeCompare(b.booking.appointment_id),
    );
  plan.eligible = eligible.length;

  let leads = Math.round(total / LEAD_COST_CENTS);
  let booked = Math.round(LEAD_BOOK_SHARE * leads);
  if (eligible.length < booked) {
    booked = eligible.length;
    leads = Math.round(eligible.length / LEAD_BOOK_SHARE);
  }
  plan.leads = leads;
  plan.booked = booked;

  const fresh = Math.max(0, leads - booked);
  let running = 0;
  let given = 0;
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) {
    running += spend.get(d) ?? 0;
    // A running sum, so the window's leads that do not book add up to exactly `fresh`
    const upTo = Math.round((fresh * running) / total);
    byDay.set(d, { booked: [], fresh: upTo - given });
    given = upTo;
  }
  for (const r of eligible.slice(0, booked).sort((a, b) => a.booking.created_at.localeCompare(b.booking.created_at) || a.booking.appointment_id.localeCompare(b.booking.appointment_id))) {
    byDay.get(r.day)?.booked.push(r);
  }
  return plan;
}

/** The leads that do not book on a day: the demand for invented numbers the website part shares (see `numbersOf`). */
export const freshLeadsOf = (ctx: HistoryContext) => (day: LocalDate): number => leadPlan(ctx).byDay.get(day)?.fresh ?? 0;

const iso = (ms: number): string => new Date(ms).toISOString();

/** A booked lead: the patient's own thread, opened at the lead and left to FD-78's booking episode to resolve. */
function bookedLead(ctx: HistoryContext, day: LocalDate, n: number, r: BookingRoute, campaign: HistoryCampaign, rng: Random): HistoryAction[] {
  const a = new Acts(`ad:${day}:${String(n).padStart(3, '0')}`);
  const created = Date.parse(r.booking.created_at);
  const room = Math.floor((created - instantAt(day, 0).getTime()) / MINUTE_MS);
  // 15 to 180 minutes before the booking, and never before the day's start
  const at = created - minuteIn(rng, 15, Math.min(180, room)) * MINUTE_MS;
  const lang = r.patient.lang;
  const lead: AdLead = {
    id: leadId(ctx, r.booking.appointment_id),
    campaign_id: campaign.id,
    platform: campaign.platform,
    created_at: iso(at),
    first_name: r.patient.first_name,
    phone: r.thread.address,
    locale: lang,
  };
  textedLead(ctx, a, at, r.thread, lead, rng);
  return a.list;
}

/** The lead's intake and the assistant's text, 5 to 40 seconds after it: the four steps both kinds of lead start with. */
function textedLead(ctx: HistoryContext, a: Acts, at: number, th: { address: string; patient_id: string | null }, lead: AdLead, rng: Random): number {
  const thread = { channel: 'sms' as const, address: th.address, patient_id: th.patient_id };
  a.add(at, { kind: 'open', ...thread });
  a.add(at, { kind: 'ad_lead', lead });
  const texted = at + rng.int(5, 40) * 1000;
  a.add(texted, { kind: 'outbound', author: ASSISTANT, text: speedToLeadText(lead.locale, greetingName(lead.first_name), ctx.profile.name) });
  a.add(texted, { kind: 'answered', lead_texted: true });
  return texted;
}

/** A lead that does not book: a person on a free number, who replies the same day, with the thread resolved before the day ends. */
function freshLead(ctx: HistoryContext, day: LocalDate, n: number, number: string, campaign: HistoryCampaign, rng: Random): HistoryAction[] {
  const a = new Acts(`ad:${day}:${String(n).padStart(3, '0')}`);
  const person = personOf(ctx, number);
  const lang = person.lang;
  const at = instantAt(day, minuteIn(rng, 8 * 60, 21 * 60), rng.int(0, 59)).getTime();
  const lead: AdLead = {
    id: leadId(ctx, day, String(n)),
    campaign_id: campaign.id,
    platform: campaign.platform,
    created_at: iso(at),
    first_name: person.first,
    last_name: person.last,
    phone: number,
    ...(rng.chance(0.6) ? { message: rng.pick(MESSAGES[lang]) } : {}),
    locale: lang,
  };
  const texted = textedLead(ctx, a, at, { address: number, patient_id: null }, lead, rng);
  const scenario = ctx.scenarios.find((s) => s.key === 'new_patient_intake' && s.policy === 'auto')?.key ?? null;
  const th = { channel: 'sms' as const, address: number, patient_id: null };
  const question = rng.chance(QUESTION_SHARE);
  const answered = exchange(
    a,
    texted + minuteIn(rng, 3, 90) * MINUTE_MS + rng.int(0, 59) * 1000,
    th,
    { patient: question ? inboundText(rng, scenario, lang) : rng.pick(NOT_NOW[lang]), assistant: replyText(rng, question ? 'answer' : 'followup', lang), scenario, outcome: 'replied' },
    rng,
  );
  a.add(answered + minuteIn(rng, 1, 5) * MINUTE_MS, { kind: 'resolve', actor: ASSISTANT });
  return a.list;
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  if (!ctx.growth?.ads) return [];
  const today = leadPlan(ctx).byDay.get(day);
  if (today === undefined) return [];
  const out: HistoryAction[] = [];
  let n = 0;
  for (const route of today.booked) {
    const campaign = campaignOf(ctx, day, rng);
    if (campaign !== null) out.push(...bookedLead(ctx, day, n++, route, campaign, rng));
  }
  for (const number of numbersOf(ctx, freshLeadsOf(ctx)).ads.get(day) ?? []) {
    const campaign = campaignOf(ctx, day, rng);
    if (campaign !== null) out.push(...freshLead(ctx, day, n++, number, campaign, rng));
  }
  return sortByTime(out);
}

export const adsPart: HistoryPart = { key: 'ads', plan };
