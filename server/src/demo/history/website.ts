import { fillTemplate } from '../../lib/template.js';
import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import type { LocalDate } from '../../lib/time.js';
import { episodesPart } from './episodes.js';
import { freshLeadsOf } from './ads.js';
import { pickWeighted, numbersOf, personOf, replay } from './growth.js';
import {
  ASSISTANT,
  Acts,
  MINUTE_MS,
  firstReplyMinutes,
  hoursOn,
  instantAt,
  minuteIn,
  routesOf,
  sortByTime,
  staffFor,
  type BookingRoute,
} from './plan.js';
import { inboundText, replyText } from './texts.js';
import type { HistoryAction, HistoryCampaign, HistoryContext, HistoryForm, HistoryPage, HistoryPart } from './types.js';

// The website part (FD-102): what the site's visitors did on a practice day. Its chats, online bookings and forms are the
// day's own conversations, so the Website stats page (`site_daily`) counts exactly what the inbox holds.
//
// - A chat is one of FD-78's webchat episodes (the `episodes` part, replayed: the same episode ids, so the writer fills each row's
//   conversation). An online booking is one of the day's routes that FD-78 sends to `episodes` with `booked_by = 'online'`:
//   the booked hold the page left behind. Neither opens a thread of its own.
// - A form is this part's own episode, on an invented number (ruling 8): the sender's text, the answer, the reply, and the thread resolved.
// - A chat, a booking or a form gets an attribution only when its visitor arrived with utm, about half of them (ruling 6, as
//   `site/chat.ts`, `booking/holds.ts` and `forms/submit.ts` record it). With no `ads` connector nothing carries utm.
// - `site_daily` is written at the day's last minute: one row for page 0 (the whole site) and one for each page with activity.


/** Visitors per chat, and views per visitor: the site's own ratios (a chat comes after about 30 visits). */
const VISITORS_PER_CHAT = 30;
const VISITOR_SPREAD = 0.2;
const VIEWS_PER_VISITOR = 2.4;
/** The share of visitors who arrived with utm parameters. */
const UTM_SHARE = 0.5;
/** A page's visitors, against its views: a visitor looks at about two pages of the site's seven. */
const PAGE_VISITOR_SHARE = 0.7;

type Row = Extract<HistoryAction, { kind: 'row' }>;
interface Utm {
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
}
interface Visitor {
  utm: Utm | null;
  page: HistoryPage | null;
}

/** The campaigns whose visitors land on the site that day: not lead-form ones (those bring ad leads), spending that day, with a code. */
function siteCampaigns(ctx: HistoryContext, day: LocalDate): { campaign: HistoryCampaign; cents: number }[] {
  const ads = ctx.growth?.ads;
  if (!ads) return [];
  const out: { campaign: HistoryCampaign; cents: number }[] = [];
  for (const campaign of ads.campaigns) {
    const cents = ads.spend[day]?.[campaign.id] ?? 0;
    if (campaign.type !== 'lead_form' && campaign.code !== null && campaign.utm_source !== null && campaign.utm_medium !== null && cents > 0) out.push({ campaign, cents });
  }
  return out;
}

/**
 * Who a visitor was: the utm they arrived with, or none, and the page they were on. One visitor per conversation: its
 * chat, hold and form all read it, so they agree. Drawn from the episode's own seed, never from the day's sequence.
 */
function visitorOf(ctx: HistoryContext, day: LocalDate, episode: string): Visitor {
  const pages = ctx.growth?.pages ?? [];
  const rng = createRandom(deriveSeed(ctx.seed, 'visitor', episode));
  const arrived = rng.chance(UTM_SHARE);
  const picked = arrived ? pickWeighted(rng, siteCampaigns(ctx, day), (c) => c.cents) : null;
  if (picked !== null) {
    const landing = pages.find((p) => p.path === picked.campaign.path) ?? null;
    return {
      utm: { utm_source: picked.campaign.utm_source as string, utm_medium: picked.campaign.utm_medium as string, utm_campaign: picked.campaign.code as string },
      page: landing ?? pickWeighted(rng, pages, (p) => p.weight),
    };
  }
  return { utm: null, page: pickWeighted(rng, pages, (p) => p.weight) };
}

/** `total` split over the weights by largest remainder: the parts are whole numbers and add up to `total`. */
function apportion(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] as number) + 1;
    left -= 1;
  }
  return out;
}

const WEBCHAT = 'webchat';
const firstThread = (list: readonly HistoryAction[]): (HistoryAction & { kind: 'open' | 'inbound' }) | null => {
  const a = list.find((x) => x.kind === 'open' || x.kind === 'inbound');
  return a && (a.kind === 'open' || a.kind === 'inbound') ? (a as HistoryAction & { kind: 'open' | 'inbound' }) : null;
};

/** The id a hold carries in its link: invented, `bh_` and 22 characters as the live ones, and the same for the same booking. */
function publicIdOf(seed: number, appointment: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = 'bh_';
  for (let i = 0; i < 22; i++) out += alphabet[deriveSeed('hold', seed, appointment, i) % 64];
  return out;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The booked hold an online booking left, on its own episode; its personal fields are gone, as FD-69's sweep leaves a hold a day after it closes. */
function holdActions(ctx: HistoryContext, day: LocalDate, id: string, list: readonly HistoryAction[], route: BookingRoute): HistoryAction[] {
  const b = route.booking;
  const first = firstThread(list);
  if (first === null) return [];
  const created = Date.parse(b.created_at);
  const rng = createRandom(deriveSeed(ctx.seed, 'hold', b.appointment_id));
  // On a text thread the page held the time and texted the number: the hold is the thread's first action. On a chat or an email thread it
  // is made a few minutes before the booking, after the thread began (which is at least six minutes before it)
  const heldAt = first.kind === 'open' ? first.at.getTime() : created - minuteIn(rng, 1, 5) * MINUTE_MS;
  const visitor = visitorOf(ctx, day, id);
  const source = first.channel === WEBCHAT ? 'chat' : rng.chance(0.75) ? 'site' : 'embed';
  const out: HistoryAction[] = [
    {
      at: new Date(heldAt),
      episode: id,
      kind: 'row',
      table: 'booking_holds',
      values: {
        public_id: publicIdOf(ctx.seed, b.appointment_id),
        state: 'booked',
        source,
        type: b.type,
        date: b.date,
        start: b.start,
        end: b.end,
        provider_id: b.provider_id,
        lang: route.patient.lang,
        phone: null,
        first_name: null,
        last_name: null,
        date_of_birth: null,
        email: null,
        ip_mark: null,
        page_id: visitor.page?.id ?? null,
        appointment_id: b.appointment_id,
        created_at: iso(heldAt),
        expires_at: iso(heldAt + 10 * MINUTE_MS),
        closed_at: b.created_at,
      },
    },
  ];
  if (visitor.utm !== null) {
    out.push({
      at: new Date(heldAt + 1000),
      episode: id,
      kind: 'row',
      table: 'attributions',
      values: { source: 'booking', page_id: visitor.page?.id ?? null, ...visitor.utm },
    });
  }
  return out;
}

/** The scenario a form's sender writes about, when the install has it. */
const FORM_SCENARIO: Readonly<Record<string, string>> = { 'new-patient': 'new_patient_intake', invisalign: 'new_patient_intake', 'insurance-check': 'insurance_question', 'records-request': 'records_request' };

/** One form, on an invented number: the submission, the text it is answered with, the sender's reply, an answer, and the thread resolved. */
function formEpisode(ctx: HistoryContext, day: LocalDate, id: string, number: string, form: HistoryForm, rng: Random): HistoryAction[] | null {
  const hours = hoursOn(ctx.profile, day);
  const team = form.reply === 'team';
  const who = team ? staffFor(ctx, form.team_key, rng) : null;
  if (team && (who === null || hours === null)) return null;
  const a = new Acts(id);
  // The number's own invented person, as every lead and form on it shows them
  const person = personOf(ctx, number);
  const first = person.first;
  const name = `${first} ${person.last.slice(0, 1)}.`;
  const visitor = visitorOf(ctx, day, id);
  const scenario = ctx.scenarios.find((s) => s.key === FORM_SCENARIO[form.key] && s.policy === 'auto')?.key ?? null;
  const th = { channel: 'sms' as const, address: number, patient_id: null };
  const text = fillTemplate(form.first_text, { first_name: first, practice: ctx.profile.name });
  const asks = inboundText(rng, scenario, 'en');

  // A team's text comes inside the first-reply promise, in open hours, and its answer inside the next one; the assistant's within a minute.
  const wait = team ? firstReplyMinutes('normal', form.team_key) - 1 : 0;
  const t0 = team && hours !== null ? instantAt(day, minuteIn(rng, hours.open, hours.close - 110), rng.int(0, 59)).getTime() : instantAt(day, minuteIn(rng, 420, 1260), rng.int(0, 59)).getTime();
  a.add(t0, { kind: 'open', ...th });
  a.add(t0, { kind: 'form', form_id: form.id, name, page_id: visitor.page?.id ?? null, utm: visitor.utm, status: team ? 'with_team' : 'texted' });
  const sentAt = team ? t0 + minuteIn(rng, 1, wait) * MINUTE_MS + rng.int(0, 59) * 1000 : t0 + rng.int(5, 55) * 1000;
  a.add(sentAt, { kind: 'outbound', author: team && who !== null ? { kind: 'staff', id: who.staff } : ASSISTANT, text });
  a.add(sentAt, { kind: 'answered' });

  const repliedAt = sentAt + minuteIn(rng, 5, 40) * MINUTE_MS + rng.int(0, 59) * 1000;
  let last: number;
  if (team && who !== null) {
    a.add(repliedAt, { kind: 'inbound', ...th, text: asks });
    last = repliedAt + minuteIn(rng, 1, wait) * MINUTE_MS;
    a.add(last, { kind: 'outbound', author: { kind: 'staff', id: who.staff }, text: replyText(rng, 'staff', 'en') });
  } else {
    last = exchange(a, repliedAt, th, asks, scenario, rng);
  }
  a.add(last + minuteIn(rng, 1, 5) * MINUTE_MS, { kind: 'resolve', actor: team && who !== null ? { kind: 'staff', id: who.staff } : ASSISTANT });
  return a.list;
}

/** The sender's reply and the assistant's answer (FD-78's exchange, with the turn the assistant took). */
function exchange(a: Acts, at: number, th: { channel: 'sms'; address: string; patient_id: null }, text: string, scenario: string | null, rng: Random): number {
  a.add(at, { kind: 'inbound', ...th, text });
  const latency = rng.int(1200, 9000);
  a.add(at + 1000, { kind: 'turn', scenario_key: scenario, outcome: 'replied', latency_ms: latency });
  const answered = at + 1000 + latency;
  a.add(answered, { kind: 'outbound', author: ASSISTANT, text: replyText(rng, 'answer', 'en') });
  return answered;
}

function plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[] {
  const g = ctx.growth;
  // No seeded site (the default rig, whose Dentrix-only mocks leave FD-79's reads as FD-78 wrote them): no visitors to show
  if (g === undefined || g.pages.length === 0) return [];
  const out: HistoryAction[] = [];
  const pageOf = new Map<number, { chats: number; bookings: number; forms: number }>();
  const bump = (page: HistoryPage | null, what: 'chats' | 'bookings' | 'forms'): void => {
    if (page === null) return;
    const row = pageOf.get(page.id) ?? { chats: 0, bookings: 0, forms: 0 };
    row[what] += 1;
    pageOf.set(page.id, row);
  };
  let chats = 0;
  let bookings = 0;
  let forms = 0;

  // The day's episodes of FD-78's conversations part, by id
  const episodes = new Map<string, HistoryAction[]>();
  for (const a of replay(ctx, day, episodesPart)) episodes.set(a.episode, [...(episodes.get(a.episode) ?? []), a]);

  // Chats: every webchat episode, with its attribution when the visitor arrived with utm
  for (const [id, list] of [...episodes].sort(([x], [y]) => x.localeCompare(y))) {
    const first = firstThread(list);
    if (first === null || first.channel !== WEBCHAT) continue;
    chats += 1;
    const visitor = visitorOf(ctx, day, id);
    bump(visitor.page, 'chats');
    if (visitor.utm !== null) {
      out.push({ at: new Date(first.at.getTime() + 1000), episode: id, kind: 'row', table: 'attributions', values: { source: 'chat', page_id: visitor.page?.id ?? null, ...visitor.utm } });
    }
  }

  // Online bookings: each leaves its booked hold on the episode FD-78 wrote for it
  for (const route of routesOf(ctx).byDay.get(day) ?? []) {
    if (route.part !== 'episodes' || route.booking.booked_by !== 'online') continue;
    const found = [...episodes].find(([, list]) => list.some((a) => a.kind === 'event' && a.type === 'visit_booked' && a.detail.appointment_id === route.booking.appointment_id));
    if (found === undefined) continue;
    const [id, list] = found;
    const rows = holdActions(ctx, day, id, list, route);
    if (rows.length === 0) continue;
    out.push(...rows);
    bookings += 1;
    bump(visitorOf(ctx, day, id).page, 'bookings');
  }

  // Forms: on the invented numbers the day has (ruling 8); a team form needs staff, so a closed day takes assistant forms only
  const open = hoursOn(ctx.profile, day) !== null;
  const eligible = g.forms.filter((f) => open || f.reply === 'assistant');
  const numbers = numbersOf(ctx, freshLeadsOf(ctx)).forms.get(day) ?? [];
  let k = 0;
  for (const number of numbers) {
    if (eligible.length === 0) break;
    const form = rng.pick(eligible);
    const id = `form:${day}:${String(k).padStart(2, '0')}`;
    const list = formEpisode(ctx, day, id, number, form, rng);
    if (list === null) continue;
    k += 1;
    out.push(...list);
    forms += 1;
    bump(visitorOf(ctx, day, id).page, 'forms');
  }

  // The day's counts, at its last minute: page 0 the sums, each page with activity its own
  const visitors = Math.round(VISITORS_PER_CHAT * chats * (1 - VISITOR_SPREAD + 2 * VISITOR_SPREAD * rng.next()));
  const views = Math.round(visitors * VIEWS_PER_VISITOR);
  const shares = apportion(views, g.pages.map((p) => p.weight));
  const end = instantAt(day, 23 * 60 + 59);
  const site = (page: number, v: { views: number; visitors: number; chats: number; bookings: number; forms: number }): Row => ({
    at: end,
    episode: `site:${day}`,
    kind: 'row',
    table: 'site_daily',
    values: { day, page_id: page, ...v },
  });
  out.push(site(0, { views, visitors, chats, bookings, forms }));
  g.pages.forEach((p, i) => {
    const own = pageOf.get(p.id) ?? { chats: 0, bookings: 0, forms: 0 };
    const seen = shares[i] as number;
    if (seen === 0 && own.chats + own.bookings + own.forms === 0) return;
    out.push(site(p.id, { views: seen, visitors: Math.min(visitors, Math.round(seen * PAGE_VISITOR_SHARE)), ...own }));
  });
  return sortByTime(out);
}

export const websitePart: HistoryPart = { key: 'website', plan };
