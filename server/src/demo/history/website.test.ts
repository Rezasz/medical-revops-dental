import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { weekdayOf, type LocalDate } from '../../lib/time.js';
import { executeDay } from './execute.js';
import { byEpisode, planDay, threadOf, windowDays } from './fake-context.js';
import { growthContext, growthDb } from './fake-growth.js';
import { episodesPart } from './episodes.js';
import { dayNumber, minuteOfDay, practiceDay, routesOf } from './plan.js';
import type { TmpDb } from '../../../test/helpers.js';
import type { HistoryAction, HistoryContext } from './types.js';
import { websitePart } from './website.js';

// The website part (FD-102 Part 2) over a context of invented data. Every bound is a literal of this test, never read from the
// part: changing a number there must fail these. The expected side of each count is written by FD-78's own planner (the
// `episodes` part and `routesOf`), not by this part.

type Row = Extract<HistoryAction, { kind: 'row' }>;
const rows = (list: readonly HistoryAction[], table: string): Row[] => list.filter((a): a is Row => a.kind === 'row' && a.table === table);
const isWeekday = (d: LocalDate): boolean => weekdayOf(d) !== 'sat' && weekdayOf(d) !== 'sun';
const between = (value: number, low: number, high: number, what: string): void => {
  expect(value, `${what} = ${value}`).toBeGreaterThanOrEqual(low);
  expect(value, `${what} = ${value}`).toBeLessThanOrEqual(high);
};

// One context with plenty of free numbers (120), planned for the whole window by the website part
const ctx = growthContext({ free: 120 });
const days = windowDays(ctx);
const planned = days.map((day) => ({ day, actions: planDay(ctx, day, websitePart) }));
const all = planned.flatMap((d) => d.actions);
/** What FD-78's `episodes` part plans for a day: the expected side of the counts. */
const episodesOn = (c: HistoryContext, day: LocalDate): Map<string, HistoryAction[]> => byEpisode(planDay(c, day, episodesPart));
const siteRows = (day: LocalDate): Row[] => rows(planned.find((p) => p.day === day)?.actions ?? [], 'site_daily');

// The writer's own database for the "flagged" title: the website's rows need the conversations the episodes make, so a day's
// actions are the `episodes` part's and the website's, merged by time as `planDay` merges them.
let db: { tmp: TmpDb; ctx: HistoryContext } | null = null;
const ran: { site: number; holds: number; attributions: number; days: LocalDate[] } = { site: 0, holds: 0, attributions: 0, days: [] };
beforeAll(() => {
  db = growthDb(growthContext({ free: 120 }));
  const c = db.ctx;
  // The first 14 days: both weekends, and enough chats and bookings for utm and holds to show
  for (const day of windowDays(c).slice(0, 14)) {
    const actions = [...planDay(c, day, episodesPart), ...planDay(c, day, websitePart)].sort((a, b) => a.at.getTime() - b.at.getTime());
    const counts = db.tmp.db.transaction(() => executeDay(db!.tmp.db, c, day, actions)).immediate();
    ran.site += counts.site_daily;
    ran.holds += counts.booking_holds;
    ran.attributions += counts.attributions;
    ran.days.push(day);
  }
}, 60_000);
afterAll(() => db?.tmp.cleanup());

describe('the website planner', () => {
  it('deterministic and flagged', () => {
    // The same context planned again, by a fresh object (no cache), gives the same actions
    const again = growthContext({ free: 120 });
    for (const day of [days[0], days[40], days[90]] as LocalDate[]) expect(planDay(again, day, websitePart), day).toEqual(planDay(ctx, day, websitePart));
    // Planning one day alone gives what planning the days before it gave
    const alone = growthContext({ free: 120 });
    expect(planDay(alone, days[60] as LocalDate, websitePart)).toEqual(planned[60]?.actions);

    // Written by the real writer, every row of the website's tables is flagged, and the thread it names is a flagged one
    const { db: real } = (db as NonNullable<typeof db>).tmp;
    const n = (sql: string): number => real.prepare(sql).pluck().get() as number;
    expect(ran.site, 'site_daily rows written').toBeGreaterThan(14 * 4);
    expect(ran.holds, 'holds written').toBeGreaterThan(0);
    expect(ran.attributions, 'attributions written').toBeGreaterThan(0);
    for (const t of ['site_daily', 'booking_holds', 'attributions', 'web_requests', 'form_submissions']) {
      expect(n(`SELECT COUNT(*) FROM ${t}`), `${t} rows`).toBeGreaterThan(0);
      expect(n(`SELECT COUNT(*) FROM ${t} WHERE demo = 0`), `${t} unflagged`).toBe(0);
    }
    expect(n('SELECT COUNT(*) FROM booking_holds h JOIN conversations c ON c.id = h.conversation_id WHERE c.demo = 1')).toBe(n('SELECT COUNT(*) FROM booking_holds'));
    expect(n('SELECT COUNT(*) FROM attributions a JOIN conversations c ON c.id = a.conversation_id WHERE c.demo = 1')).toBe(n('SELECT COUNT(*) FROM attributions'));
    // Each planned row is in a table the writer flags
    for (const a of all) if (a.kind === 'row') expect(['site_daily', 'attributions', 'booking_holds']).toContain(a.table);
  });

  it("site_daily's chats, bookings and forms are the day's chat episodes, online bookings and forms, with page 0 the sum", () => {
    let chatsTotal = 0;
    let visitorsTotal = 0;
    let viewsTotal = 0;
    for (const { day, actions } of planned) {
      const sites = rows(actions, 'site_daily');
      expect(sites.length, `${day} site_daily rows`).toBeGreaterThan(0);
      const whole = sites.find((r) => r.values.page_id === 0) as Row;
      const pages = sites.filter((r) => r.values.page_id !== 0);
      // one row per page, page 0 first, at the day's last minute
      expect(new Set(sites.map((r) => r.values.page_id)).size).toBe(sites.length);
      expect(sites[0]).toBe(whole);
      for (const r of sites) {
        expect(r.values.day).toBe(day);
        expect(practiceDay(r.at)).toBe(day);
        expect(minuteOfDay(r.at)).toBe(23 * 60 + 59);
      }
      // The expected counts: FD-78's webchat episodes, its online routes, and the form actions
      const eps = episodesOn(ctx, day);
      const chats = [...eps.values()].filter((list) => threadOf(list)?.channel === 'webchat').length;
      const bookings = (routesOf(ctx).byDay.get(day) ?? []).filter((r) => r.part === 'episodes' && r.booking.booked_by === 'online').length;
      const forms = actions.filter((a) => a.kind === 'form').length;
      expect({ chats: whole.values.chats, bookings: whole.values.bookings, forms: whole.values.forms }, day).toEqual({ chats, bookings, forms });
      // page 0 is the sum of the pages, in every count
      for (const key of ['chats', 'bookings', 'forms']) expect(pages.reduce((s, r) => s + (r.values[key] as number), 0), `${day} ${key}`).toBe(whole.values[key]);
      expect(pages.reduce((s, r) => s + (r.values.views as number), 0), `${day} views`).toBe(whole.values.views);
      for (const r of pages) expect(r.values.visitors as number, `${day} page visitors`).toBeLessThanOrEqual(whole.values.visitors as number);
      chatsTotal += chats;
      visitorsTotal += whole.values.visitors as number;
      viewsTotal += whole.values.views as number;
      // A day's visitors are 30 a chat, give or take a fifth
      between(whole.values.visitors as number, Math.floor(chats * 24), Math.ceil(chats * 36), `${day} visitors for ${chats} chats`);
    }
    expect(chatsTotal).toBeGreaterThan(300);
    between(visitorsTotal / chatsTotal, 28, 32, 'visitors per chat');
    between(viewsTotal / visitorsTotal, 2.35, 2.45, 'views per visitor');
    // Chats follow the day: more on a weekday than a Sunday
    const perDay = (want: (d: LocalDate) => boolean): number => {
      const ds = days.filter(want);
      return ds.reduce((s, d) => s + (siteRows(d)[0]?.values.chats as number), 0) / ds.length;
    };
    expect(perDay(isWeekday)).toBeGreaterThan(perDay((d) => weekdayOf(d) === 'sun'));

    // With no seeded site (the default rig) or no growth reads at all, the part plans nothing
    const bare = growthContext({ free: 120, pages: false });
    const day = days[30] as LocalDate;
    expect(planDay(bare, day, websitePart)).toEqual([]);
    // With no growth reads at all the part plans nothing
    expect(planDay({ ...ctx, growth: undefined }, day, websitePart)).toEqual([]);
  });

  it('every online booking has its booked hold on its own conversation, and an attribution only with utm', () => {
    const online = routesOf(ctx).all.filter((r) => r.part === 'episodes' && r.booking.booked_by === 'online');
    expect(online.length).toBeGreaterThan(20);
    const campaigns = new Map((ctx.growth?.ads?.campaigns ?? []).map((c) => [c.code, c]));
    let withUtm = 0;
    let holdsOn = 0;
    for (const route of online) {
      const b = route.booking;
      const eps = episodesOn(ctx, route.day);
      const [id, list] = [...eps].find(([, l]) => l.some((a) => a.kind === 'event' && a.type === 'visit_booked' && a.detail.appointment_id === b.appointment_id)) as [string, HistoryAction[]];
      const mine = planned.find((p) => p.day === route.day)?.actions.filter((a) => a.episode === id) ?? [];
      // one booked hold, on FD-78's own episode (the writer fills its conversation), with the booking's fields
      const holds = rows(mine, 'booking_holds');
      expect(holds, b.appointment_id).toHaveLength(1);
      const h = (holds[0] as Row).values;
      expect(h).toMatchObject({ state: 'booked', type: b.type, date: b.date, start: b.start, end: b.end, provider_id: b.provider_id, appointment_id: b.appointment_id, closed_at: b.created_at, lang: route.patient.lang });
      expect(h).not.toHaveProperty('conversation_id');
      // created at the hold time, closed at the booking, expiring 10 minutes after creation; personal fields gone
      const created = Date.parse(h.created_at as string);
      expect(Date.parse(h.expires_at as string) - created).toBe(10 * 60_000);
      expect(created).toBeLessThan(Date.parse(b.created_at));
      expect(Date.parse(b.created_at) - created).toBeLessThanOrEqual(10 * 60_000);
      for (const key of ['phone', 'first_name', 'last_name', 'date_of_birth', 'email', 'ip_mark']) expect(h[key], key).toBeNull();
      expect(String(h.public_id)).toMatch(/^bh_[A-Za-z0-9_-]{22}$/);
      // the source: chat on a webchat thread, site or embed on any other
      const thread = threadOf(list);
      if (thread?.channel === 'webchat') expect(h.source).toBe('chat');
      else expect(h.source).toMatch(/^(site|embed)$/);
      // the hold falls after its thread begins, so the conversation exists when the row is written
      const first = list.find((a) => a.kind === 'open' || a.kind === 'inbound') as HistoryAction;
      expect(Date.parse(h.created_at as string)).toBeGreaterThanOrEqual(first.at.getTime());
      holdsOn += 1;
      // an attribution only with utm, `booking` source, written after the hold, from one of that day's campaigns
      const attributions = rows(mine, 'attributions').filter((r) => r.values.source === 'booking');
      expect(attributions.length).toBeLessThanOrEqual(1);
      if (attributions[0]) {
        withUtm += 1;
        const v = attributions[0].values;
        expect(attributions[0].at.getTime()).toBeGreaterThan(Date.parse(h.created_at as string));
        expect(Date.parse(h.closed_at as string)).toBeGreaterThan(attributions[0].at.getTime());
        const campaign = campaigns.get(v.utm_campaign as string);
        expect(campaign, `campaign of ${String(v.utm_campaign)}`).toBeDefined();
        expect(v).toMatchObject({ utm_source: campaign?.utm_source, utm_medium: campaign?.utm_medium });
        // a campaign that spent that day, and not a lead-form one
        expect(campaign?.type).not.toBe('lead_form');
        expect(ctx.growth?.ads?.spend[route.day]?.[campaign?.id as string] ?? 0).toBeGreaterThan(0);
      }
    }
    expect(holdsOn).toBe(online.length);
    // about half of the visitors arrive with utm, over chats, holds and forms together
    const attributions = all.filter((a) => a.kind === 'row' && a.table === 'attributions');
    const conversions = all.filter((a) => (a.kind === 'row' && a.table === 'booking_holds') || a.kind === 'form').length + planned.reduce((s, p) => s + (siteRows(p.day)[0]?.values.chats as number), 0);
    // (a form's attribution is the utm its `form` action carries: the writer makes the row)
    const formsWithUtm = all.filter((a) => a.kind === 'form' && a.utm !== null).length;
    between((attributions.length + formsWithUtm) / conversions, 0.4, 0.6, 'conversions with utm');
    expect(withUtm).toBeGreaterThan(0);
    // a chat's attribution is `chat` with no ref of its own, on one of FD-78's chat episodes; with no ads connector nothing carries utm
    for (const a of attributions) expect(['chat', 'booking']).toContain((a as Row).values.source);
    const none = growthContext({ free: 120, ads: false });
    for (const day of days.slice(0, 20)) expect(rows(planDay(none, day, websitePart), 'attributions'), day).toEqual([]);
    expect(rows(planDay(none, days[5] as LocalDate, websitePart), 'site_daily').length).toBeGreaterThan(0);
  });

  it('each form is texted or with the team, its request answered and its thread resolved', () => {
    const FREE = new Set(ctx.freeNumbers);
    const FIRST_REPLY = { front_office: 15, billing: 15, clinical: 30 } as const;
    const forms = new Map<string, HistoryAction[]>();
    for (const a of all) if (a.episode.startsWith('form:')) forms.set(a.episode, [...(forms.get(a.episode) ?? []), a]);
    expect(forms.size).toBeGreaterThan(100);
    const perDay = new Map<LocalDate, number>();
    const uses = new Map<string, number[]>();
    let team = 0;
    for (const [id, list] of forms) {
      const day = id.slice(5, 15) as LocalDate;
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
      // an invented number, on its own sms thread that the episode opens first
      const open = list[0] as Extract<HistoryAction, { kind: 'open' }>;
      expect(open.kind).toBe('open');
      expect(open).toMatchObject({ channel: 'sms', patient_id: null });
      expect(FREE.has(open.address), 'a free number').toBe(true);
      const index = ctx.freeNumbers.indexOf(open.address);
      expect((dayNumber(day) + index) % 3, 'the forms\' index class').toBe(2);
      uses.set(open.address, [...(uses.get(open.address) ?? []), dayNumber(day)]);
      const form = list.find((a) => a.kind === 'form') as Extract<HistoryAction, { kind: 'form' }>;
      const def = ctx.growth?.forms.find((f) => f.id === form.form_id);
      expect(def, 'an enabled form').toBeDefined();
      expect(form.status).toBe(def?.reply === 'team' ? 'with_team' : 'texted');
      expect(form.name).toMatch(/^[A-Z][a-z]+ [A-Z]\.$/);
      // the text: the form's first text with the sender's first name, by the assistant within a minute, or by a staff member inside the promise
      const text = list.find((a) => a.kind === 'outbound') as Extract<HistoryAction, { kind: 'outbound' }>;
      expect(text.text).toContain(form.name.split(' ')[0]);
      expect(text.text).not.toContain('{');
      const lag = (text.at.getTime() - form.at.getTime()) / 1000;
      if (def?.reply === 'team') {
        team += 1;
        expect(text.author.kind).toBe('staff');
        between(lag, 60, FIRST_REPLY[def.team_key as keyof typeof FIRST_REPLY] * 60 - 1, `${id} team text lag s`);
        for (const a of list.filter((x) => x.kind === 'outbound')) {
          const m = minuteOfDay(a.at);
          expect(isWeekday(day) && m >= 7 * 60 + 30 && m < 16 * 60 + 30, `${id} staff message at minute ${m}`).toBe(true);
        }
      } else {
        expect(text.author.kind).toBe('assistant');
        between(lag, 5, 60, `${id} assistant text lag s`);
      }
      // the request answered when the text went out, then the sender's reply, an answer, and the thread resolved last, the same day
      const answered = list.findIndex((a) => a.kind === 'answered');
      expect(list[answered]?.at.getTime()).toBe(text.at.getTime());
      const reply = list.findIndex((a) => a.kind === 'inbound');
      expect(reply).toBeGreaterThan(answered);
      const resolve = list.findIndex((a) => a.kind === 'resolve');
      expect(resolve, 'the thread is resolved').toBe(list.length - 1);
      expect(list.filter((a) => a.kind === 'outbound').length, 'a text and an answer').toBe(2);
      const answer = list.filter((a) => a.kind === 'outbound')[1] as Extract<HistoryAction, { kind: 'outbound' }>;
      expect(answer.author.kind).toBe(def?.reply === 'team' ? 'staff' : 'assistant');
      expect((list[resolve] as Extract<HistoryAction, { kind: 'resolve' }>).actor.kind).toBe(def?.reply === 'team' ? 'staff' : 'assistant');
      for (const a of list) expect(practiceDay(a.at), id).toBe(day);
    }
    expect(team).toBeGreaterThan(20);
    // 1 to 3 on a weekday, 0 or 1 on a weekend day
    for (const d of days) {
      const n = perDay.get(d) ?? 0;
      if (isWeekday(d)) between(n, 1, 3, `forms on ${d}`);
      else between(n, 0, 1, `forms on ${d}`);
    }
    // a number opens at most one form thread in 14 days (the ads part's own test holds the leads to the same); a day with no number free drops its forms
    for (const [number, list] of uses) for (let i = 1; i < list.length; i++) expect((list[i] as number) - (list[i - 1] as number), number).toBeGreaterThanOrEqual(14);
    const few = growthContext({ free: 6 });
    const dropped = windowDays(few).reduce((s, d) => s + planDay(few, d, websitePart).filter((a) => a.kind === 'form').length, 0);
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThan(forms.size / 2);
  });
});
