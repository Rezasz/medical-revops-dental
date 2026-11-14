import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isoWeekOf } from '../../content/auto/weeklyTip.js';
import { weekOf } from '../../content/calendar.js';
import { checkedText, hitsFor } from '../../content/core.js';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { addDays, localParts, weekdayOf, type LocalDate } from '../../lib/time.js';
import type { TmpDb } from '../../../test/helpers.js';
import { contentPart } from './content.js';
import { executeDay } from './execute.js';
import { PROFILE, planDay, windowDays } from './fake-context.js';
import { growthContext, growthDb } from './fake-growth.js';
import type { HistoryAccount, HistoryAction, HistoryAutomation, HistoryContext } from './types.js';

// The content part (FD-102 Part 3) over a context of invented data and through the real writer. Every bound is a literal of this test.
// The expected side comes from the context's own accounts and automations, FD-76's own `isoWeekOf` and `weekOf`, and FD-75's own
// content check over the rows the writer made; never from the part.

type Row = Extract<HistoryAction, { kind: 'row' }>;
const rows = (list: readonly HistoryAction[], table: string): Row[] => list.filter((a): a is Row => a.kind === 'row' && a.table === table);
const dayOf = (iso: string): LocalDate => localParts(new Date(iso), PRACTICE_TIME_ZONE).date;

// Four accounts that tell apart "routed": the first two are connected with routing on, the others lack one or the other
const ACCOUNTS: HistoryAccount[] = [
  { id: 'acct_instagram', network: 'instagram', handle: '@invented.one', connected: true, route_inbox: true },
  { id: 'acct_facebook', network: 'facebook', handle: 'invented.one', connected: true, route_inbox: true },
  { id: 'acct_google_business', network: 'google_business', handle: 'invented.one', connected: true, route_inbox: false },
  { id: 'acct_tiktok', network: 'tiktok', handle: '@invented.one', connected: false, route_inbox: true },
];
const ROUTED = ['acct_facebook', 'acct_instagram'];
const AUTOMATIONS: HistoryAutomation[] = [
  { key: 'review_to_post', sources: 9 },
  { key: 'weekly_tip', sources: 13 },
  { key: 'closure_notice', sources: 1 },
  { key: 'top_ads', sources: 2 },
];
const HOLIDAY = '2026-09-07';
const make = (o: { accounts?: HistoryAccount[]; automations?: HistoryAutomation[]; seed?: number; today?: LocalDate; days?: number } = {}): HistoryContext => {
  const c = growthContext({
    free: 40,
    accounts: o.accounts ?? ACCOUNTS,
    automations: o.automations ?? AUTOMATIONS,
    ...(o.seed !== undefined ? { seed: o.seed } : {}),
    ...(o.today !== undefined ? { today: o.today } : {}),
    ...(o.days !== undefined ? { days: o.days } : {}),
  });
  return { ...c, profile: { ...PROFILE, holidays: [HOLIDAY] } };
};
const ctx = make();
const days = windowDays(ctx);
const anchorDay = addDays(ctx.to, 1);
const all = days.flatMap((day) => planDay(ctx, day, contentPart));

// The whole window through the real writer, in a hook: the part's rows hang on no conversation, so no episode of FD-78's is needed
let db: { tmp: TmpDb; ctx: HistoryContext } | null = null;
let written = { items: 0, posts: 0, runs: 0 };
beforeAll(() => {
  db = growthDb(make());
  const real = db.tmp.db;
  for (const day of windowDays(db.ctx)) {
    const counts = real.transaction(() => executeDay(real, db!.ctx, day, planDay(db!.ctx, day, contentPart))).immediate();
    written = { items: written.items + counts.content_items, posts: written.posts + counts.social_posts, runs: written.runs + counts.content_automation_runs };
  }
}, 90_000);
afterAll(() => db?.tmp.cleanup());

interface Item {
  id: number;
  type: string;
  status: string;
  source: string;
  source_ref: string | null;
  channels: string;
  featured_patient_id: string | null;
  consent_state: string | null;
  consent_requested_at: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  created_at: string;
  title: string;
  body: string;
  visual: string | null;
}
const itemsOf = (): Item[] => (db as NonNullable<typeof db>).tmp.db.prepare('SELECT * FROM content_items ORDER BY id').all() as Item[];

describe('the content planner', () => {
  it('deterministic and flagged', () => {
    const again = make();
    for (const day of [days[0], days[30], days[70], days[90]] as LocalDate[]) expect(planDay(again, day, contentPart), day).toEqual(planDay(ctx, day, contentPart));
    expect(all.length, 'the plan is not empty').toBeGreaterThan(40);
    // Every row the plan holds is in a table the writer flags, and the real writer flagged them all
    for (const a of all) {
      expect(a.kind).toBe('row');
      expect(['content_items', 'social_posts', 'content_automation_runs']).toContain((a as Row).table);
    }
    const real = (db as NonNullable<typeof db>).tmp.db;
    const n = (sql: string): number => real.prepare(sql).pluck().get() as number;
    expect(written.items, 'items written').toBe(rows(all, 'content_items').length);
    expect(written.posts, 'social posts written').toBe(rows(all, 'social_posts').length);
    expect(written.runs, 'automation runs written').toBe(rows(all, 'content_automation_runs').length);
    for (const t of ['content_items', 'social_posts', 'content_automation_runs']) {
      expect(n(`SELECT COUNT(*) FROM ${t}`), `${t} rows`).toBeGreaterThan(0);
      expect(n(`SELECT COUNT(*) FROM ${t} WHERE demo = 0`), `${t} unflagged`).toBe(0);
    }
    // No conversation, approval item or audit row came with them
    expect(n('SELECT COUNT(*) FROM conversations'), 'conversations').toBe(0);
    expect(n('SELECT COUNT(*) FROM audit_log'), 'audit rows').toBe(0);
    // Every text is clean by FD-75's own content check (the check that a send for approval and a publish run)
    for (const i of itemsOf()) expect(hitsFor(real, checkedText(i), i.featured_patient_id), `item ${i.id} (${i.type}, ${i.status})`).toEqual([]);
  });

  it('a window that starts on a weekend plans without a missing day', () => {
    // 28 days from Saturday 2026-10-17 to Friday 2026-11-13: the week of Monday 2026-10-12 holds only a Saturday and a Sunday of the window
    const FIRST_SATURDAY = '2026-10-17';
    const LONE_WEEK = '2026-10-12';
    // Seed 7 ranks that partial week first for 'ad-week' (found by trying seeds 1 to 7); the review ranking takes all five weeks of this window
    const cases: [string, HistoryAutomation[], string][] = [
      ['review', [{ key: 'review_to_post', sources: 9 }], 'review_to_post'],
      ['ad', [{ key: 'top_ads', sources: 2 }], 'top_ads'],
    ];
    for (const [what, automations, automation] of cases) {
      const c = make({ seed: 7, today: '2026-11-14', days: 28, automations });
      expect([c.from, c.to, weekdayOf(c.from), weekdayOf(c.to)], `${what}: the window`).toEqual([FIRST_SATURDAY, '2026-11-13', 'sat', 'fri']);
      let planned: HistoryAction[] = [];
      expect(() => {
        planned = windowDays(c).flatMap((day) => planDay(c, day, contentPart));
      }, `${what}: planning`).not.toThrow();
      const items = rows(planned, 'content_items');
      expect(items.length, `${what}: items planned`).toBeGreaterThan(0);
      for (const r of items) {
        const day = dayOf(r.values.created_at as string);
        expect(Number.isNaN(Date.parse(r.values.created_at as string)), `${what}: a real instant`).toBe(false);
        expect(day >= c.from && day <= c.to, `${what}: ${day} is inside the window`).toBe(true);
        expect(weekOf(day), `${what}: ${day} is not in the week that has no weekday of the window`).not.toBe(LONE_WEEK);
      }
      // The partial week got none of its automation's posts; other weeks still got theirs
      const runs = rows(planned, 'content_automation_runs').filter((r) => r.values.automation === automation);
      expect(runs.length, `${what}: runs of ${automation}`).toBeGreaterThan(0);
      for (const r of runs) expect(weekOf(dayOf(r.at.toISOString())), `${what}: week of a ${automation} run`).not.toBe(LONE_WEEK);
      // A week the window has no weekday of is not ranked, so no lead-form campaign loses its top-ad post to it: one run each, as the full window's rule has it
      if (automation === 'top_ads') expect(runs.map((r) => (r.values as { source_ref: string }).source_ref).sort(), `${what}: top-ad refs`).toEqual(['ad:ad_0004', 'ad:ad_0005']);
    }
  });

  it('content in every status, with one needing consent', () => {
    const items = itemsOf();
    const by = (status: string): Item[] => items.filter((i) => i.status === status);
    for (const status of ['drafting', 'in_review', 'approved', 'scheduled', 'published']) expect(by(status).length, `${status} items`).toBeGreaterThan(0);
    // One needs consent: a mirror patient is featured, the state is `needed`, and no request was made
    const consent = by('needs_consent');
    expect(consent).toHaveLength(1);
    expect(ctx.patients.map((p) => p.id)).toContain(consent[0]?.featured_patient_id);
    expect(consent[0]).toMatchObject({ consent_state: 'needed', consent_requested_at: null, type: 'social_post' });
    // No other item names a patient, and none holds a consent request
    expect(items.filter((i) => i.status !== 'needs_consent' && i.featured_patient_id !== null)).toEqual([]);
    expect(items.filter((i) => i.consent_requested_at !== null)).toEqual([]);
    // Only the drafts, in review, approved, scheduled and published are written; a time sits only where it belongs
    expect(items.filter((i) => (i.status === 'published') !== (i.published_at !== null))).toEqual([]);
    expect(items.filter((i) => (i.status === 'scheduled') !== (i.scheduled_for !== null))).toEqual([]);
    // No approval item opened for the ones in review (ruling 5), so nothing is left open for a person
    expect((db as NonNullable<typeof db>).tmp.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'").pluck().get()).toBe(0);
    // Items in review and drafting are the latest ones: made in the window's last 10 days
    for (const i of [...by('drafting'), ...by('in_review'), ...by('approved'), ...consent]) expect(dayOf(i.created_at) >= addDays(ctx.to, -9), `${i.status} item made ${dayOf(i.created_at)}`).toBe(true);
  });

  it('2 to 3 published posts a week with their social posts, and 7 scheduled over the next 7 days', () => {
    const items = itemsOf();
    const real = (db as NonNullable<typeof db>).tmp.db;
    const published = items.filter((i) => i.status === 'published');
    // Per calendar week (Monday on) fully inside the window: 2 or 3
    const perWeek = new Map<LocalDate, number>();
    for (const i of published) {
      const week = weekOf(dayOf(i.published_at as string));
      perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
    }
    const full = [...new Set(days.map((d) => weekOf(d)))].filter((w) => w >= ctx.from && addDays(w, 6) <= ctx.to);
    expect(full.length, 'full weeks in the window').toBeGreaterThanOrEqual(12);
    for (const w of full) {
      expect(perWeek.get(w) ?? 0, `published in the week of ${w}`).toBeGreaterThanOrEqual(2);
      expect(perWeek.get(w) ?? 0, `published in the week of ${w}`).toBeLessThanOrEqual(3);
    }
    for (const [w, n] of perWeek) expect(n, `published in the week of ${w}`).toBeLessThanOrEqual(3);
    expect(published.length, 'published posts').toBeGreaterThanOrEqual(2 * full.length);
    // Each one is a social post, on a weekday, published after it was made, inside the window
    for (const i of published) {
      expect(i.type).toBe('social_post');
      expect(['sat', 'sun']).not.toContain(weekdayOf(dayOf(i.published_at as string)));
      expect(Date.parse(i.published_at as string)).toBeGreaterThan(Date.parse(i.created_at));
      const d = dayOf(i.published_at as string);
      expect(d >= ctx.from && d <= ctx.to).toBe(true);
    }

    // One published social post per routed account (connected, routing on), with an id and a url the social mock never issues
    for (const i of published) {
      const posts = real.prepare('SELECT account_id, state, post_id, url, attempts, error_code, updated_at FROM social_posts WHERE item_id = ? ORDER BY account_id').all(i.id) as Record<string, unknown>[];
      expect(posts.map((p) => p.account_id), `accounts of item ${i.id}`).toEqual(ROUTED);
      for (const p of posts) {
        expect(p).toMatchObject({ state: 'published', error_code: null });
        expect(p.post_id).toMatch(/^hist_[a-z0-9]{8,}$/);
        expect(p.url).toContain(p.post_id as string);
        expect(p.post_id).not.toMatch(/^post_\d+$/);
      }
      expect(new Set(posts.map((p) => p.post_id)).size, 'a post id per account').toBe(posts.length);
      // The channels name the networks of those accounts
      expect(JSON.parse(i.channels) as string[]).toEqual(['instagram', 'facebook']);
    }
    // Ids are unique across the window
    expect(real.prepare('SELECT COUNT(DISTINCT post_id) FROM social_posts').pluck().get()).toBe(real.prepare('SELECT COUNT(*) FROM social_posts').pluck().get());

    // Seven scheduled: one a day on the seven days after the anchor, in the future, made on the window's last days, and not yet posted
    const scheduled = items.filter((i) => i.status === 'scheduled');
    expect(scheduled).toHaveLength(7);
    expect(scheduled.map((i) => dayOf(i.scheduled_for as string)).sort()).toEqual(Array.from({ length: 7 }, (_, k) => addDays(anchorDay, k + 1)));
    for (const i of scheduled) {
      expect(Date.parse(i.scheduled_for as string), 'scheduled after the anchor').toBeGreaterThan(ctx.anchor.getTime());
      expect(dayOf(i.created_at) >= addDays(ctx.to, -6), `scheduled item made ${dayOf(i.created_at)}`).toBe(true);
      expect(real.prepare('SELECT COUNT(*) FROM social_posts WHERE item_id = ?').pluck().get(i.id), 'posts of a scheduled item').toBe(0);
    }
  });

  it('automation runs only for automations whose sources exist', () => {
    const real = (db as NonNullable<typeof db>).tmp.db;
    const runs = real.prepare('SELECT automation, source_ref, item_id, created_at FROM content_automation_runs ORDER BY created_at').all() as { automation: string; source_ref: string; item_id: number | null; created_at: string }[];
    expect(new Set(runs.map((r) => r.automation))).toEqual(new Set(['review_to_post', 'weekly_tip', 'closure_notice', 'top_ads']));
    // Each run has its item, made by the automation's source and ref
    const byId = new Map(itemsOf().map((i) => [i.id, i]));
    const sourceOf: Record<string, string> = { review_to_post: 'review', weekly_tip: 'tip', closure_notice: 'closure', top_ads: 'top_ad' };
    for (const r of runs) {
      const item = byId.get(r.item_id as number);
      expect(item, `${r.automation} ${r.source_ref} has its item`).toBeDefined();
      expect([item?.source, item?.source_ref]).toEqual([sourceOf[r.automation], r.source_ref.replace(/^(week|closure|ad|review):/, '')]);
    }
    // The refs are FD-76's own: a week's label for the tip, the first date for a closure, the campaign for a top ad
    const tips = runs.filter((r) => r.automation === 'weekly_tip');
    expect(tips.length, 'weekly tips').toBeGreaterThanOrEqual(12);
    expect(tips.length, 'weekly tips (one a Monday in the window)').toBeLessThanOrEqual(13);
    for (const r of tips) {
      const monday = dayOf(r.created_at);
      expect(weekdayOf(monday)).toBe('mon');
      const { year, week } = isoWeekOf(monday);
      expect(r.source_ref).toBe(`week:${year}-W${String(week).padStart(2, '0')}`);
    }
    expect(runs.filter((r) => r.automation === 'closure_notice').map((r) => [r.source_ref, dayOf(r.created_at)])).toEqual([[`closure:${HOLIDAY}`, addDays(HOLIDAY, -7)]]);
    expect(runs.filter((r) => r.automation === 'top_ads').map((r) => r.source_ref).sort()).toEqual(['ad:ad_0004', 'ad:ad_0005']);
    const reviews = runs.filter((r) => r.automation === 'review_to_post');
    expect(reviews.length, 'review posts').toBeGreaterThan(0);
    expect(reviews.length, 'review posts (the automation had 9 sources)').toBeLessThanOrEqual(9);

    // With only some automations having a source, only those have runs; with none, none do
    const some = make({ automations: [{ key: 'weekly_tip', sources: 13 }] });
    const keys = (c: HistoryContext): Set<string> => new Set(windowDays(c).flatMap((d) => rows(planDay(c, d, contentPart), 'content_automation_runs').map((r) => r.values.automation as string)));
    expect(keys(some)).toEqual(new Set(['weekly_tip']));
    expect(keys(make({ automations: [] }))).toEqual(new Set());
    // ...and with no routed account the part writes nothing at all (no post, no automation run, and no draft: the default rig is left as FD-78 wrote it)
    for (const accounts of [[], ACCOUNTS.filter((a) => !ROUTED.includes(a.id))]) {
      const none = make({ accounts });
      expect(windowDays(none).flatMap((d) => planDay(none, d, contentPart))).toEqual([]);
    }
  });
});
