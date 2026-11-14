import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookedByCampaign } from '../../ads/attribution.js';
import { addDays, type LocalDate } from '../../lib/time.js';
import { leadNotBooked } from '../../workflows/audiences/leadNotBooked.js';
import type { TmpDb } from '../../../test/helpers.js';
import { adsPart } from './ads.js';
import { executeDay } from './execute.js';
import { episodesPart } from './episodes.js';
import { byEpisode, planDay, threadOf, windowDays } from './fake-context.js';
import { growthContext, growthDb } from './fake-growth.js';
import { dayNumber, instantAt, minuteOfDay, practiceDay, routesOf, type BookingRoute } from './plan.js';
import type { HistoryAction, HistoryContext } from './types.js';
import { websitePart } from './website.js';

// The ads part (FD-102 Part 2) over a context of invented data, and its leads through the real writer. Every bound is a literal of
// this test, never read from the part. The expected side of each count is written by the context's own spend, FD-78's `routesOf`
// and `episodes` part, and FD-73's `bookedByCampaign` over the rows the writer made.

type Lead = Extract<HistoryAction, { kind: 'ad_lead' }>;
const between = (value: number, low: number, high: number, what: string): void => {
  expect(value, `${what} = ${value}`).toBeGreaterThanOrEqual(low);
  expect(value, `${what} = ${value}`).toBeLessThanOrEqual(high);
};

const LEAD_FORM = new Set(['ad_0004', 'ad_0005']);
/** The lead-form campaigns' spend of a day in cents, from the context's own spend table. */
const spendOn = (c: HistoryContext, day: LocalDate): number => Object.entries(c.growth?.ads?.spend[day] ?? {}).reduce((s, [id, cents]) => s + (LEAD_FORM.has(id) ? cents : 0), 0);

interface Led {
  id: string;
  list: HistoryAction[];
  lead: Lead;
  day: LocalDate;
  /** a patient's own thread: the lead is a booked one */
  patient: string | null;
}
const leadsOf = (c: HistoryContext): Led[] =>
  windowDays(c).flatMap((day) =>
    [...byEpisode(planDay(c, day, adsPart)).entries()].flatMap(([id, list]) => {
      const lead = list.find((a): a is Lead => a.kind === 'ad_lead');
      return lead ? [{ id, list, lead, day, patient: threadOf(list)?.patient_id ?? null }] : [];
    }),
  );

/** The bookings a lead may ride, by the rule of the plan (ruling 3): FD-78 sends them to `episodes`, the assistant made them on the patient's text thread, Dentrix holds them, and 15 minutes fit before them in their day. */
const eligibleOf = (c: HistoryContext): BookingRoute[] =>
  routesOf(c).all.filter(
    (r) =>
      r.part === 'episodes' &&
      r.booking.booked_by === 'assistant' &&
      r.thread.channel === 'sms' &&
      c.growth?.standing.has(r.booking.appointment_id) === true &&
      Date.parse(r.booking.created_at) - instantAt(r.day, 0).getTime() >= 15 * 60_000,
  );

// The window with plenty of free numbers: no lead is dropped for want of one
const ctx = growthContext({ free: 120 });
const days = windowDays(ctx);
const leads = leadsOf(ctx);

let db: { tmp: TmpDb; ctx: HistoryContext } | null = null;
const written: LocalDate[] = [];
beforeAll(() => {
  db = growthDb(growthContext({ free: 120 }));
  const c = db.ctx;
  const withBooked = leads.filter((l) => l.patient !== null).map((l) => l.day);
  const withFresh = leads.filter((l) => l.patient === null).map((l) => l.day);
  const chosen = [...new Set([...withBooked.slice(0, 10), ...withFresh.slice(0, 4)])].sort();
  const insert = db.tmp.db.prepare("INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'scheduled', 'assistant', ?, ?)");
  for (const day of chosen) {
    for (const b of c.bookings.filter((x) => practiceDay(new Date(x.created_at)) === day)) insert.run(b.appointment_id, b.patient_id, b.provider_id, b.date, b.start, b.end, b.type, b.created_at, b.created_at);
    const actions = [...planDay(c, day, episodesPart), ...planDay(c, day, adsPart)].sort((a, b) => a.at.getTime() - b.at.getTime());
    db.tmp.db.transaction(() => executeDay(db!.tmp.db, c, day, actions)).immediate();
    written.push(day);
  }
}, 60_000);
afterAll(() => db?.tmp.cleanup());

describe('the ads planner', () => {
  it('deterministic and flagged', () => {
    const again = growthContext({ free: 120 });
    for (const day of [days[2], days[44], days[90]] as LocalDate[]) expect(planDay(again, day, adsPart), day).toEqual(planDay(ctx, day, adsPart));
    // One day planned alone gives what the days before it gave
    const alone = growthContext({ free: 120 });
    const busy = leads.find((l) => l.patient === null)?.day as LocalDate;
    expect(planDay(alone, busy, adsPart)).toEqual(planDay(ctx, busy, adsPart));
    // Nothing is written with no ad account, and nothing with ads but no lead-form spend
    const none = growthContext({ free: 120, ads: false });
    for (const day of days) expect(planDay(none, day, adsPart), day).toEqual([]);
    expect(leadsOf({ ...ctx, growth: { ...(ctx.growth as NonNullable<typeof ctx.growth>), ads: { ...(ctx.growth?.ads as NonNullable<NonNullable<typeof ctx.growth>['ads']>), spend: {} } } })).toEqual([]);

    // Written by the real writer, each lead's rows are flagged: the lead, its attribution and its web request
    const real = (db as NonNullable<typeof db>).tmp.db;
    const n = (sql: string): number => real.prepare(sql).pluck().get() as number;
    expect(n('SELECT COUNT(*) FROM ad_leads')).toBeGreaterThan(10);
    expect(n('SELECT COUNT(*) FROM ad_leads WHERE demo = 0')).toBe(0);
    expect(n("SELECT COUNT(*) FROM attributions WHERE source = 'ad_lead'")).toBe(n('SELECT COUNT(*) FROM ad_leads'));
    expect(n("SELECT COUNT(*) FROM attributions WHERE source = 'ad_lead' AND demo = 0")).toBe(0);
    expect(n("SELECT COUNT(*) FROM web_requests WHERE kind = 'ad_lead'")).toBe(n('SELECT COUNT(*) FROM ad_leads'));
    expect(n("SELECT COUNT(*) FROM web_requests WHERE kind = 'ad_lead' AND demo = 0")).toBe(0);
    expect(n('SELECT COUNT(*) FROM conversations WHERE demo = 0')).toBe(0);
    // The lead is the platform's: its campaign is a lead-form one, and no lead is stored twice
    expect(n('SELECT COUNT(DISTINCT external_id) FROM ad_leads')).toBe(n('SELECT COUNT(*) FROM ad_leads'));
    expect(n("SELECT COUNT(*) FROM ad_leads WHERE campaign_id NOT IN ('ad_0004', 'ad_0005')")).toBe(0);
  });

  it('leads follow the lead-form spend at about 1 per $60 and 30 % book, and short of bookings the leads follow the bookings', () => {
    const total = days.reduce((s, d) => s + spendOn(ctx, d), 0);
    between(total / 91 / 100, 60, 80, 'lead-form spend a day in dollars');
    const L = Math.round(total / 6000);
    const booked = leads.filter((l) => l.patient !== null);
    expect(leads.length).toBe(L);
    expect(booked.length).toBe(Math.round(0.3 * L));
    // every lead is a lead-form campaign's, with its own platform and a platform id no other lead has
    for (const l of leads) {
      expect(LEAD_FORM.has(l.lead.lead.campaign_id), l.id).toBe(true);
      expect(l.lead.lead.platform).toBe('meta');
      expect(l.lead.lead.id).toMatch(/^lead_[A-Za-z0-9]{8,40}$/);
    }
    expect(new Set(leads.map((l) => l.lead.lead.id)).size).toBe(leads.length);
    // the leads that do not book follow the spend: through every day the running total is within one of its share of the spend so far
    const fresh = leads.filter((l) => l.patient === null);
    let spent = 0;
    let seen = 0;
    for (const d of days) {
      spent += spendOn(ctx, d);
      seen += fresh.filter((l) => l.day === d).length;
      expect(Math.abs(seen - (fresh.length * spent) / total), `fresh leads by ${d}`).toBeLessThanOrEqual(1);
    }
    // a day with no lead-form spend brings none of them
    const off = { ...ctx, growth: { ...(ctx.growth as NonNullable<typeof ctx.growth>), ads: { ...(ctx.growth?.ads as NonNullable<NonNullable<typeof ctx.growth>['ads']>), spend: Object.fromEntries(days.map((d, i) => [d, i < 30 ? {} : (ctx.growth?.ads?.spend[d] ?? {})])) } } };
    expect(leadsOf(off).filter((l) => l.patient === null && l.day < (days[30] as LocalDate))).toEqual([]);

    // The booked ones are picked new-patient exams first, then emergencies, then the rest
    const eligible = eligibleOf(ctx);
    expect(eligible.length).toBeGreaterThan(booked.length);
    const ridden = new Set(
      booked.map((l) => {
        const t = threadOf(l.list);
        return (eligible.find((r) => r.day === l.day && r.thread.address === t?.address) as BookingRoute).booking.appointment_id;
      }),
    );
    expect(ridden.size).toBe(booked.length);
    const rides = (type: string): BookingRoute[] => eligible.filter((r) => r.booking.type === type);
    const rest = eligible.filter((r) => r.booking.type !== 'new_patient_exam' && r.booking.type !== 'emergency');
    if (rest.some((r) => ridden.has(r.booking.appointment_id))) for (const r of [...rides('new_patient_exam'), ...rides('emergency')]) expect(ridden.has(r.booking.appointment_id), `${r.booking.type} before the rest`).toBe(true);
    if ([...rides('emergency'), ...rest].some((r) => ridden.has(r.booking.appointment_id))) for (const r of rides('new_patient_exam')) expect(ridden.has(r.booking.appointment_id), 'new-patient exams first').toBe(true);

    // Short of eligible bookings (E < B), the booked leads are all E and the leads are round(E / 0.3); the rest are cut back by spend
    const few = growthContext({ free: 120, bookingsPerDay: 1, standing: 12 });
    const E = eligibleOf(few).length;
    expect(E).toBeGreaterThan(3);
    expect(E).toBeLessThanOrEqual(12);
    const short = leadsOf(few);
    const shortTotal = windowDays(few).reduce((s, d) => s + spendOn(few, d), 0);
    expect(Math.round(0.3 * Math.round(shortTotal / 6000)), 'the full supply would book more than E').toBeGreaterThan(E);
    expect(short.filter((l) => l.patient !== null).length).toBe(E);
    expect(short.length).toBe(Math.round(E / 0.3));
    let s2 = 0;
    let seen2 = 0;
    const freshShort = short.filter((l) => l.patient === null);
    for (const d of windowDays(few)) {
      s2 += spendOn(few, d);
      seen2 += freshShort.filter((l) => l.day === d).length;
      expect(Math.abs(seen2 - (freshShort.length * s2) / shortTotal), `cut-back leads by ${d}`).toBeLessThanOrEqual(1);
    }
  });

  it("every booked lead is an FD-78 assistant booking on the patient's SMS thread, counted by bookedByCampaign, its lead the same day and at least 15 minutes before", () => {
    const booked = leads.filter((l) => l.patient !== null);
    expect(booked.length).toBeGreaterThan(20);
    const routes = routesOf(ctx);
    for (const l of booked) {
      const t = threadOf(l.list) as NonNullable<ReturnType<typeof threadOf>>;
      // the route FD-78 made for this booking: on this day, on this thread, and to `episodes`
      const found = routes.byDay.get(l.day)?.filter((r) => r.thread.address === t.address && r.thread.channel === 'sms' && r.thread.patient_id === t.patient_id) ?? [];
      expect(found, l.id).toHaveLength(1);
      const route = found[0] as BookingRoute;
      expect(route.part, `${l.id} rides an episodes booking`).toBe('episodes');
      expect(route.booking.booked_by).toBe('assistant');
      expect(ctx.growth?.standing.has(route.booking.appointment_id)).toBe(true);
      expect(t.channel).toBe('sms');
      expect(l.lead.lead.phone).toBe(t.address);
      // FD-78's own booking episode on that thread holds the `visit_booked`, and the lead is at least 15 minutes ahead of it, the same day
      const booking = [...byEpisode(planDay(ctx, l.day, episodesPart)).values()].find((list) => list.some((a) => a.kind === 'event' && a.type === 'visit_booked' && a.detail.appointment_id === route.booking.appointment_id)) as HistoryAction[];
      expect(booking, 'FD-78 writes the booking').toBeDefined();
      expect(threadOf(booking)).toEqual(t);
      expect(booking.some((a) => a.kind === 'resolve'), 'FD-78 resolves the thread').toBe(true);
      expect(l.list.some((a) => a.kind === 'resolve'), 'the lead does not').toBe(false);
      expect(l.list.some((a) => a.kind === 'event' && a.type === 'visit_booked'), 'the lead writes no booking').toBe(false);
      const visit = booking.find((a) => a.kind === 'event' && a.type === 'visit_booked') as HistoryAction;
      expect(visit.at.toISOString()).toBe(route.booking.created_at);
      const leadAt = Date.parse(l.lead.lead.created_at);
      expect(l.lead.at.getTime()).toBe(leadAt);
      expect(practiceDay(new Date(leadAt))).toBe(l.day);
      between((visit.at.getTime() - leadAt) / 60_000, 15, 180, `${l.id} minutes before the booking`);
      expect(leadAt).toBeGreaterThanOrEqual(instantAt(l.day, 0).getTime());
      expect(leadAt).toBeLessThan(booking[0]?.at.getTime() as number);
      // the patient is named as the mirror names them, and the language is theirs
      const patient = ctx.patients.find((p) => p.id === t.patient_id);
      expect(l.lead.lead.first_name).toBe(patient?.first_name);
      expect(l.lead.lead.locale).toBe(patient?.lang);
    }

    // Written by the writer: FD-73's bookedByCampaign counts exactly those booked leads' appointments, by their campaign
    const real = (db as NonNullable<typeof db>).tmp.db;
    const c = (db as NonNullable<typeof db>).ctx;
    const campaigns = (c.growth?.ads?.campaigns ?? []).map((x) => ({ id: x.id, final_url: `https://www.example.test${x.path}?utm_source=${x.utm_source}&utm_medium=${x.utm_medium}&utm_campaign=${x.code}` }));
    const first = written[0] as LocalDate;
    const counted = bookedByCampaign(real, campaigns, instantAt(first, 0), instantAt(addDays(written.at(-1) as LocalDate, 1), 0));
    const want = new Map<string, Set<string>>();
    for (const l of booked.filter((x) => written.includes(x.day))) {
      const t = threadOf(l.list) as NonNullable<ReturnType<typeof threadOf>>;
      const route = (routes.byDay.get(l.day) as BookingRoute[]).find((r) => r.thread.address === t.address && r.thread.channel === 'sms') as BookingRoute;
      const set = want.get(l.lead.lead.campaign_id) ?? new Set<string>();
      set.add(route.booking.appointment_id);
      want.set(l.lead.lead.campaign_id, set);
    }
    expect(want.size).toBeGreaterThan(0);
    for (const x of campaigns) expect([...(counted.get(x.id)?.appointment_ids ?? [])].sort(), x.id).toEqual([...(want.get(x.id) ?? [])].sort());
    // and, in the rows, each lead's attribution came before its booking by at least 15 minutes, on the same practice day
    const own = new Set(ctx.patients.flatMap((p) => (p.phone === null ? [] : [p.phone])));
    const rowsOf = (
      real
        .prepare(
          `SELECT a.created_at AS lead_at, e.at AS visit_at, c.address FROM attributions a JOIN conversation_events e ON e.conversation_id = a.conversation_id AND e.type = 'visit_booked'
            JOIN conversations c ON c.id = a.conversation_id WHERE a.source = 'ad_lead'`,
        )
        .all() as { lead_at: string; visit_at: string; address: string }[]
    ).filter((r) => own.has(r.address));
    expect(rowsOf.length).toBeGreaterThan(5);
    for (const r of rowsOf) {
      expect(practiceDay(new Date(r.lead_at))).toBe(practiceDay(new Date(r.visit_at)));
      expect(Date.parse(r.visit_at) - Date.parse(r.lead_at)).toBeGreaterThanOrEqual(15 * 60_000);
    }
  });

  it("each lead is texted 5 to 40 s after it arrived, its request answered, and its thread resolved by the day's end", () => {
    const SPEED = { en: "virtual assistant", es: 'asistente virtual' } as const;
    expect(leads.length).toBeGreaterThan(80);
    for (const l of leads) {
      const at = l.lead.at.getTime();
      const text = l.list.find((a) => a.kind === 'outbound') as Extract<HistoryAction, { kind: 'outbound' }>;
      between((text.at.getTime() - at) / 1000, 5, 40, `${l.id} text seconds after the lead`);
      expect(text.author.kind).toBe('assistant');
      expect(text.text).toContain(SPEED[l.lead.lead.locale]);
      expect(text.text).toContain(ctx.profile.name);
      expect(text.text).toContain('STOP');
      // the order: open, lead, text, answered; the request is answered when the text goes out, and the lead marked texted
      expect(l.list.slice(0, 4).map((a) => a.kind)).toEqual(['open', 'ad_lead', 'outbound', 'answered']);
      expect(l.list[3]).toMatchObject({ lead_texted: true });
      expect(l.list[3]?.at.getTime()).toBe(text.at.getTime());
      if (l.patient !== null) continue;
      // a lead that does not book: an invented person on a free number, whose reply is a question or "not now", answered, and resolved by the assistant the same day
      const open = l.list[0] as Extract<HistoryAction, { kind: 'open' }>;
      expect(ctx.freeNumbers).toContain(open.address);
      expect(l.lead.lead.phone).toBe(open.address);
      const reply = l.list.findIndex((a) => a.kind === 'inbound');
      expect(reply).toBe(4);
      expect(l.list.slice(4).map((a) => a.kind)).toEqual(['inbound', 'turn', 'outbound', 'resolve']);
      const last = l.list.at(-1) as Extract<HistoryAction, { kind: 'resolve' }>;
      expect(last.actor.kind).toBe('assistant');
      for (const a of l.list) expect(practiceDay(a.at), l.id).toBe(l.day);
      expect(minuteOfDay(last.at)).toBeLessThan(24 * 60 - 1);
    }
    // the same, as the writer made it: texted 5 to 40 s after it was received, the request answered, and the thread of every lead that did not book resolved
    const real = (db as NonNullable<typeof db>).tmp.db;
    const rows = real.prepare("SELECT l.state, l.received_at, l.texted_at, l.attempts, w.state AS request, w.answered_at, c.status, c.address FROM ad_leads l JOIN web_requests w ON w.id = l.web_request_id JOIN conversations c ON c.id = l.conversation_id").all() as {
      state: string;
      received_at: string;
      texted_at: string;
      attempts: number;
      request: string;
      answered_at: string;
      status: string;
      address: string;
    }[];
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows) {
      expect(r.state).toBe('texted');
      expect(r.attempts).toBe(1);
      between((Date.parse(r.texted_at) - Date.parse(r.received_at)) / 1000, 5, 40, 'written texted seconds');
      expect([r.request, r.answered_at]).toEqual(['answered', r.texted_at]);
      expect(r.status, 'every lead thread ends resolved').toBe('resolved');
    }
    // some are patients' threads (the fake mirror holds no patient to link, so the thread's address tells), some invented people's
    const own = new Set(ctx.patients.flatMap((p) => (p.phone === null ? [] : [p.phone])));
    expect(rows.some((r) => own.has(r.address))).toBe(true);
    expect(rows.some((r) => !own.has(r.address))).toBe(true);
    // so the live speed-to-lead follow-up finds none of them to text (its audience reads an open thread with no booking)
    const members = leadNotBooked.members(real, { within_days: 14 }, (db as NonNullable<typeof db>).ctx.anchor);
    expect(members).toEqual([]);

    // A number opens at most one thread of the leads and the forms in any 14 days, the leads' from the index class 1
    const uses = new Map<string, number[]>();
    for (const day of days) {
      for (const a of [...planDay(ctx, day, adsPart), ...planDay(ctx, day, websitePart)]) {
        if (a.kind !== 'open' || a.patient_id !== null || !ctx.freeNumbers.includes(a.address)) continue;
        uses.set(a.address, [...(uses.get(a.address) ?? []), dayNumber(day)]);
        if (a.episode.startsWith('ad:')) expect((dayNumber(day) + ctx.freeNumbers.indexOf(a.address)) % 3, 'the leads\' index class').toBe(1);
      }
    }
    expect(uses.size).toBeGreaterThan(5);
    for (const [number, list] of uses) for (let i = 1; i < list.length; i++) expect((list[i] as number) - (list[i - 1] as number), number).toBeGreaterThanOrEqual(14);
    // With few numbers free, leads are dropped, never a number reused inside 14 days
    const few = growthContext({ free: 8 });
    const kept = leadsOf(few).filter((l) => l.patient === null).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(leads.filter((l) => l.patient === null).length);
  });
});
