import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDeps } from '../../../test/helpers.js';
import { adsOverview, monthWindow } from '../../ads/overview.js';
import { PRACTICE_TIME_ZONE, type DemoHistoryView } from '../../contracts.js';
import { addEvent, recordInbound, updateConversation } from '../../conversations/core.js';
import type { Db } from '../../db/core.js';
import { now } from '../../lib/clock.js';
import { addDays, localParts, type LocalDate } from '../../lib/time.js';
import { reputationSummary } from '../../reputation/store.js';
import { siteStats } from '../../site/store.js';
import { needFacts, todayFor } from '../../today/queries.js';
import { leadNotBooked } from '../../workflows/audiences/leadNotBooked.js';
import { openHistoryRig, plannedHistory, SEED, type HistoryRig, type Planned } from '../../../test/history-rig.js';
import { generateHistory } from './run.js';
import type { HistoryAction } from './types.js';

// Parity for the Growth surfaces (FD-102 Part 2): Website stats and Paid ads read the history as they read live rows. Every expected
// number comes from the plan's own actions (`plannedHistory`) and the mock's own stats, worked out here and never by asking the
// reader under test. One 91-day run on the growth rig, in a hook, so a test is not a run slower than the 7.5 s a new test may take.

const DAYS = 91;
const SYSTEM = { kind: 'system' } as const;
const OWNER = { kind: 'owner' } as const;
/** Three live threads waiting on staff, as Demo 2 shows "3 items need you"; the same ones as FD-78's Needs run. */
const LIVE_PHONES = ['+16025550191', '+16025550192', '+16025550193'];
const dayOf = (at: Date): LocalDate => localParts(at, PRACTICE_TIME_ZONE).date;

/** What a run must leave as it found it, read from the rows. */
function untouched(db: Db): { reputation: ReturnType<typeof reputationSummary>; reviews: string; open_ops: number; checks: number; drafts: number; approvals: number } {
  const n = (sql: string): number => db.prepare(sql).pluck().get() as number;
  const tables = ['reviews', 'review_posts', 'review_links'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all());
  return {
    reputation: reputationSummary(db, now()),
    reviews: JSON.stringify([...tables, n("SELECT COUNT(*) FROM audit_log WHERE action LIKE 'review.%'")]),
    open_ops: n("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND status != 'resolved'"),
    checks: n('SELECT COUNT(*) FROM exception_checks'),
    drafts: n("SELECT COUNT(*) FROM conversation_messages WHERE kind = 'draft' AND draft_state = 'pending'"),
    // The approval queues are exceptions of their own (`exc_content`, `exc_review_replies`): FD-70's sync opens its own for the recent reviews
    approvals: n("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_type LIKE 'exc_%'"),
  };
}

let rig: HistoryRig;
let run: {
  deps: TestDeps;
  db: Db;
  plan: Planned;
  view: DemoHistoryView;
  before: ReturnType<typeof untouched> & { today: Awaited<ReturnType<typeof todayFor>>; facts: ReturnType<typeof needFacts> };
  cleanup(): Promise<void>;
};
beforeAll(async () => {
  rig = await openHistoryRig({ growth: true });
  const f = rig.fresh();
  const { db } = f.deps;
  // Three live threads wait on staff before the run: what history must leave as it found
  for (const phone of LIVE_PHONES) {
    const id = recordInbound(db, { channel: 'sms', address: phone, body: 'Hello' }).conversation.id;
    addEvent(db, id, 'handoff', { team: 'front_office', via: 'hours_faq' }, { kind: 'assistant' });
    updateConversation(db, id, { team_id: db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get() as number }, { kind: 'assistant' });
  }
  const before = { ...untouched(db), today: await todayFor(f.deps, OWNER), facts: needFacts(db, now()) };
  const view = await generateHistory(f.deps, { seed: SEED, days: DAYS, actor: SYSTEM });
  expect([view.state, view.error_class]).toEqual(['done', null]);
  run = { deps: f.deps, db, plan: await plannedHistory(f.deps, DAYS), view, before, cleanup: f.cleanup };
}, 120_000);
afterAll(async () => {
  await run?.cleanup();
  await rig?.close();
});

/** Each episode's actions, in plan order. */
const episodesOf = (actions: readonly HistoryAction[]): Map<string, HistoryAction[]> => {
  const out = new Map<string, HistoryAction[]>();
  for (const a of actions) out.set(a.episode, [...(out.get(a.episode) ?? []), a]);
  return out;
};

describe('the growth surfaces, read back', () => {
  it("siteStats' chats, bookings and forms equal the history's conversations", () => {
    const { db, plan } = run;
    // The stats read today and the 29 practice days before it; the rig's clock is Tuesday 10:00, so the history's last 29 days
    const today = dayOf(now());
    const from = addDays(today, -29);
    const stats = siteStats(db, now());
    expect(stats.days).toBe(30);

    // The plan's own conversations: a chat is a webchat episode that began in the window, a booking is a booked hold, a form is a form
    const eps = episodesOf(plan.actions);
    const inside = (d: LocalDate): boolean => d >= from && d <= today;
    let chats = 0;
    for (const [id, list] of eps) {
      const first = list.find((a) => a.kind === 'open' || a.kind === 'inbound');
      if (first === undefined || (first.kind !== 'open' && first.kind !== 'inbound') || first.channel !== 'webchat') continue;
      if (inside(dayOf(first.at))) chats += 1;
      expect(id.startsWith('ep:'), 'webchat conversations are the conversations part\'s').toBe(true);
    }
    const bookings = plan.actions.filter((a) => a.kind === 'row' && a.table === 'booking_holds' && inside(dayOf(a.at))).length;
    const forms = plan.actions.filter((a) => a.kind === 'form' && inside(dayOf(a.at))).length;
    expect(chats, 'webchat conversations in the window').toBeGreaterThan(100);
    expect(bookings).toBeGreaterThan(0);
    expect(forms).toBeGreaterThan(0);
    expect({ chats: stats.chats, bookings: stats.bookings, forms: stats.forms }).toEqual({ chats, bookings, forms });

    // The conversations the run wrote say the same: the flagged webchat threads that began in the window
    const written = db.prepare("SELECT created_at FROM conversations WHERE demo = 1 AND channel = 'webchat'").all() as { created_at: string }[];
    expect(written.filter((r) => inside(dayOf(new Date(r.created_at)))).length).toBe(stats.chats);
    // and the site's trend: a day's visitors are 30 a chat, give or take a fifth, as the plan's chats for that day
    const perDay = new Map<LocalDate, number>();
    for (const r of written) perDay.set(dayOf(new Date(r.created_at)), (perDay.get(dayOf(new Date(r.created_at))) ?? 0) + 1);
    for (const t of stats.trend) {
      const c = perDay.get(t.day) ?? 0;
      if (t.day > today || c === 0) continue;
      expect(t.visitors, `${t.day} visitors for ${c} chats`).toBeGreaterThanOrEqual(Math.floor(c * 24));
      expect(t.visitors, `${t.day} visitors for ${c} chats`).toBeLessThanOrEqual(Math.ceil(c * 36));
    }
  });

  it("AdsOverview's leads, booked and cost per booked follow the mock's spend and the history's bookings", async () => {
    const { deps, plan } = run;
    const ads = plan.ctx.growth?.ads;
    expect(ads, 'the ad account was read').not.toBeNull();
    const campaigns = ads?.campaigns ?? [];
    const idOf = new Map<string, string>();
    for (const c of campaigns) {
      idOf.set(c.id, c.id);
      if (c.code !== null) idOf.set(c.code, c.id);
    }
    const patientOf = new Map(plan.ctx.bookings.map((b) => [b.appointment_id, b.patient_id]));

    // The plan's attributions, each with its campaign, its thread and its time; and the visits booked on each thread
    interface Attr {
      campaign: string;
      thread: string;
      at: number;
      appointment: string | null;
    }
    const attrs: Attr[] = [];
    const visits = new Map<string, { at: number; appointment: string }[]>();
    const holdOf = new Map<string, string>();
    const closedAt = new Map<string, number>();
    for (const a of plan.actions) {
      if (a.kind !== 'row' || a.table !== 'booking_holds') continue;
      holdOf.set(a.episode, a.values.appointment_id as string);
      closedAt.set(a.values.appointment_id as string, Date.parse(a.values.closed_at as string));
    }
    for (const a of plan.actions) {
      const thread = plan.threadOf.get(a.episode);
      if (thread === undefined) continue;
      if (a.kind === 'event' && a.type === 'visit_booked') visits.set(thread, [...(visits.get(thread) ?? []), { at: a.at.getTime(), appointment: a.detail.appointment_id as string }]);
      const base = { thread, at: a.at.getTime(), appointment: null };
      if (a.kind === 'ad_lead') attrs.push({ ...base, campaign: idOf.get(a.lead.campaign_id) as string });
      else if (a.kind === 'form' && a.utm !== null) attrs.push({ ...base, campaign: idOf.get(a.utm.utm_campaign) as string });
      else if (a.kind === 'row' && a.table === 'attributions') attrs.push({ ...base, campaign: idOf.get(a.values.utm_campaign as string) as string, appointment: a.values.source === 'booking' ? (holdOf.get(a.episode) ?? null) : null });
    }
    expect(attrs.length).toBeGreaterThan(100);
    expect(attrs.every((x) => x.campaign !== undefined)).toBe(true);

    const signal = new AbortController().signal;
    const checked: Record<string, { leads: number; booked: number; spend: number }> = {};
    for (const month of ['2026-10', '2026-11']) {
      const win = monthWindow(month, now());
      const [from, to] = [win.from.getTime(), win.to.getTime()];
      // spend: the mock's own stats for the month, up to today
      const stats = await deps.connectors.forRole('ads')?.call('campaign_stats', { from: win.firstDay, to: win.lastDay }, signal);
      expect(stats?.ok).toBe(true);
      const spend = stats?.ok ? stats.value.rows.reduce((s, r) => s + r.spend_cents, 0) : 0;
      expect(spend, `${month} spend`).toBeGreaterThan(0);

      // leads: each campaign's distinct conversations attributed in the month
      const leadsBy = new Map<string, Set<string>>();
      for (const x of attrs) if (x.at >= from && x.at < to) leadsBy.set(x.campaign, (leadsBy.get(x.campaign) ?? new Set()).add(x.thread));
      const leads = [...leadsBy.values()].reduce((s, set) => s + set.size, 0);

      // booked: per appointment the latest attribution at or before its booking, then the mirror decides it stands; patients are distinct
      const won = new Map<string, { campaign: string; at: number; booked: number }>();
      for (const x of attrs) {
        const booking = x.appointment !== null ? { appointment: x.appointment, at: closedAt.get(x.appointment) as number } : (visits.get(x.thread) ?? []).find((v) => v.at >= x.at && v.at <= x.at + 30 * 86_400_000);
        if (booking === undefined || booking.at < x.at) continue;
        const had = won.get(booking.appointment);
        if (had === undefined || x.at >= had.at) won.set(booking.appointment, { campaign: x.campaign, at: x.at, booked: booking.at });
      }
      const patients = new Set<string>();
      for (const [appointment, w] of won) if (w.booked >= from && w.booked < to && plan.ctx.growth?.standing.has(appointment)) patients.add(patientOf.get(appointment) as string);
      const booked = patients.size;
      expect(leads, `${month} leads`).toBeGreaterThan(0);
      expect(booked, `${month} booked`).toBeGreaterThan(0);

      const overview = await adsOverview(deps, { month }, now(), signal);
      expect(overview.error).toBeNull();
      expect(overview.tiles).toEqual({ spend_cents: spend, leads, booked, cost_per_booked_cents: Math.round(spend / booked) });
      checked[month] = { leads, booked, spend };
    }
    expect(Object.keys(checked)).toHaveLength(2);
  });

  it("after a run, the speed-to-lead follow-up's audience holds no history thread", () => {
    const { db, plan } = run;
    // The lead threads the history made in the audience's own 14 days: there are some, so the audience read below is not vacuous
    const anchor = now();
    const since = new Date(anchor.getTime() - 14 * 86_400_000);
    const leadThreads = new Set<string>();
    for (const a of plan.actions) {
      if ((a.kind === 'ad_lead' || a.kind === 'form') && a.at >= since) leadThreads.add(plan.threadOf.get(a.episode) as string);
    }
    expect(leadThreads.size, 'history lead threads in the last 14 days').toBeGreaterThan(3);
    const flagged = db.prepare("SELECT channel || ':' || address AS thread, status, patient_id FROM conversations WHERE demo = 1 AND channel = 'sms'").all() as { thread: string; status: string; patient_id: string | null }[];
    const written = flagged.filter((c) => leadThreads.has(c.thread));
    expect(written.length).toBe(leadThreads.size);
    // The audience, read at the anchor as the engine reads it: none of them is a member
    const members = leadNotBooked.members(db, { within_days: 14 }, anchor);
    const demo = new Set((db.prepare('SELECT id FROM conversations WHERE demo = 1').pluck().all() as number[]).map(Number));
    expect(members.filter((m) => demo.has(m.conversation_id as number))).toEqual([]);
    // ...because every thread of an invented person ends resolved (a patient's is left out of the audience by its link, and FD-78's own waiting threads may be open)
    const people = written.filter((c) => c.patient_id === null);
    expect(people.length).toBeGreaterThan(3);
    expect(people.filter((c) => c.status !== 'resolved')).toEqual([]);
  });

  it("ReputationSummary's replied within 24 h is the synced share, between 60 and 95 %, the same before and after a run", () => {
    const { db, before } = run;
    const after = reputationSummary(db, now());
    // The share is what FD-70's sync stored from the reviews mock (the practice's own replies, 2 to 30 hours after posting), never history's
    const t = now().getTime();
    const day = 86_400_000;
    const judged = db.prepare('SELECT posted_at, replied_at, reply_by FROM reviews WHERE posted_at > ? AND posted_at <= ?').all(new Date(t - 30 * day).toISOString(), new Date(t - day).toISOString()) as { posted_at: string; replied_at: string | null; reply_by: string | null }[];
    expect(judged.length, 'reviews judged').toBeGreaterThan(0);
    const fast = judged.filter((r) => r.replied_at !== null && Date.parse(r.replied_at) - Date.parse(r.posted_at) <= day);
    expect(fast.every((r) => r.reply_by === 'platform'), 'every reply within 24 h was synced from the platform').toBe(true);
    expect(after.replied_24h_pct).toBe(Math.round((fast.length / judged.length) * 100));
    expect(after.replied_24h_pct as number).toBeGreaterThanOrEqual(60);
    expect(after.replied_24h_pct as number).toBeLessThanOrEqual(95);
    // The same before and after: the whole summary, and every row of the review tables, are as the template left them
    expect(after).toEqual(before.reputation);
    expect(untouched(db).reviews).toBe(before.reviews);
    // Not vacuous: the run did write the reputation part's follow-up beside them, and the content and social rows
    const n = (sql: string): number => db.prepare(sql).pluck().get() as number;
    expect(n("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND demo = 1 AND ops_type = 'review_followup'"), 'review follow-ups written').toBe(1);
    expect(n('SELECT COUNT(*) FROM content_items WHERE demo = 1'), 'content written').toBeGreaterThan(20);
  });

  it("Today's Needs a person is unchanged", async () => {
    const { deps, db, before } = run;
    expect(before.today.needs.total).toBeGreaterThanOrEqual(3);
    const after = await todayFor(deps, OWNER);
    expect(after.needs).toEqual(before.today.needs);
    expect(needFacts(db, now())).toEqual(before.facts);
    // Not vacuous: the run wrote social threads, a follow-up item and content in review, none of which asks a person
    const n = (sql: string): number => db.prepare(sql).pluck().get() as number;
    expect(n("SELECT COUNT(*) FROM conversations WHERE demo = 1 AND channel = 'social'"), 'social threads written').toBeGreaterThan(10);
    expect(n("SELECT COUNT(*) FROM content_items WHERE demo = 1 AND status = 'in_review'"), 'content in review').toBeGreaterThan(0);
    expect(n("SELECT COUNT(*) FROM conversations WHERE demo = 1 AND channel = 'social' AND status != 'resolved'"), 'social threads left open').toBe(0);
    expect(untouched(db).drafts, 'drafts waiting for staff').toBe(before.drafts);
  });

  it('a run opens no exception and leaves no operations item open', () => {
    const { db, before } = run;
    const after = untouched(db);
    expect(after.open_ops, 'open operations items').toBe(before.open_ops);
    expect(after.checks, 'exception checks').toBe(before.checks);
    // The operations items history wrote: the callbacks' (FD-78) and the review follow-up's, every one resolved; no approval or exception item among them
    const items = db.prepare("SELECT ops_type, status FROM conversations WHERE kind = 'operations' AND demo = 1").all() as { ops_type: string; status: string }[];
    expect(items.some((i) => i.ops_type === 'review_followup'), 'the follow-up item is there').toBe(true);
    expect(items.filter((i) => i.status !== 'resolved')).toEqual([]);
    expect(new Set(items.map((i) => i.ops_type))).toEqual(new Set(['callback', 'review_followup']));
    // Content in review opens no approval item (ruling 5): the queues hold what the template left, and none is flagged
    expect(after.approvals, 'approval and exception items').toBe(before.approvals);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_type LIKE 'exc_%' AND demo = 1").pluck().get()).toBe(0);
  });
});
