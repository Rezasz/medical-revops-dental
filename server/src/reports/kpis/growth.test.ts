import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDeps, testCadence, type TestDeps } from '../../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { archiveWorkflow, insertWorkflow } from '../../workflows/store.js';
import { makeRange, parseReportRange } from '../range.js';
import { contentPerWeek, rating, reviewReplyTime, reviewRequests, visibility, websiteConversion } from './growth.js';

// Friday 2026-11-13 12:00 in Phoenix. Authors and patients are invented.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const iso = (date: string, time: string): string => phx(date, time).toISOString();
const NOW = phx('2026-11-13', '12:00');
const signal = new AbortController().signal;
const HOUR = 3_600_000;
const NO_DATA_NOW = { state: 'unavailable', reason: 'no_data', detail: 'Nothing to count yet' };

let made: ReturnType<typeof makeDeps>;
let deps: TestDeps;
beforeEach(() => {
  setClockForTests(() => NOW.getTime());
  made = makeDeps();
  deps = made.deps;
});
afterEach(() => {
  made.tmp.cleanup();
  setClockForTests(null);
});

/** A connector row for a role, as the integrations store keeps it. */
function connect(role: string): void {
  const stamp = '2026-11-01T00:00:00.000Z';
  deps.db.prepare("INSERT INTO integrations (kind, provider, role, name, enabled, created_at, updated_at) VALUES ('connector', 'mock', ?, ?, 1, ?, ?)").run(role, `Invented ${role}`, stamp, stamp);
}

describe('growth KPIs', () => {
  it('rating, reply time, requests, visitors to bookings, posts a week, visibility', async () => {
    const r = parseReportRange({ range: '7d' }, '2026-11-13')!;
    const stamp = '2026-11-01T00:00:00.000Z';

    // ───── rating and the reply time: both read the reputation summary ─────
    const noReviewSite = { state: 'unavailable', reason: 'no_connector', detail: 'Connect a review site to see this' };
    expect(await rating.compute(deps, r, NOW, signal)).toEqual(noReviewSite);
    expect(await reviewReplyTime.compute(deps, r, NOW, signal)).toEqual(noReviewSite);
    connect('reviews');
    // connected and nothing read yet: no data, not zero
    expect(await rating.compute(deps, r, NOW, signal)).toEqual(NO_DATA_NOW);
    expect(await reviewReplyTime.compute(deps, r, NOW, signal)).toEqual(NO_DATA_NOW);

    const platform = (key: string, rated: number, count: number): void => {
      deps.db.prepare('INSERT INTO review_platforms (key, name, connected, rating, review_count, synced_at) VALUES (?, ?, 1, ?, ?, ?)').run(key, key, rated, count, stamp);
    };
    platform('google', 4.6, 50);
    platform('yelp', 4, 10);
    let k = 0;
    const review = (posted: string, repliedAfterHours: number | null): void => {
      k += 1;
      const at = new Date(posted);
      deps.db
        .prepare("INSERT INTO reviews (platform, external_id, author, rating, body, posted_at, replied_at, synced_at, topics) VALUES ('google', ?, 'Invented Author', 5, 'Invented words', ?, ?, ?, '[]')")
        .run(`ext_${k}`, posted, repliedAfterHours === null ? null : new Date(at.getTime() + repliedAfterHours * HOUR).toISOString(), stamp);
    };
    // judged: the last 30 days' reviews at least a day old. Three replied within a day, one in 30 hours, one never.
    review(iso('2026-11-05', '09:00'), 2);
    review(iso('2026-11-06', '09:00'), 23);
    review(iso('2026-11-07', '09:00'), 24);
    review(iso('2026-11-08', '09:00'), 30);
    review(iso('2026-11-09', '09:00'), null);
    // not judged: two hours old, and 40 days old
    review(iso('2026-11-13', '10:00'), null);
    review(iso('2026-10-04', '09:00'), null);
    // (4.6 × 50 + 4 × 10) ÷ 60, to a tenth; the 60 reviews are the sample
    expect(await rating.compute(deps, r, NOW, signal)).toEqual({
      state: 'ok',
      value: 4.5,
      unit: 'rating',
      numerator: null,
      denominator: null,
      previous: null,
      parts: [{ label: 'Reviews', value: 60, unit: 'count' }],
    });
    // 3 of the 5 judged: the summary's own whole percent
    expect(await reviewReplyTime.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 60, unit: 'pct', numerator: null, denominator: null, previous: null });
    // fewer than 5 reviews behind a rating is too few to say
    deps.db.prepare("UPDATE review_platforms SET review_count = 3 WHERE key = 'google'").run();
    deps.db.prepare("UPDATE review_platforms SET review_count = 1 WHERE key = 'yelp'").run();
    expect(await rating.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 4 so far' });

    // ───── review requests: the review workflows' texts, and the goals they reached ─────
    const workflow = (key: string, kind: 'recall' | 'review'): number =>
      insertWorkflow(deps.db, { key, name: key, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' }).id;
    const reviewA = workflow('review_a', 'review');
    const reviewB = workflow('review_b', 'review');
    const gone = workflow('review_gone', 'review');
    const recall = workflow('recall_x', 'recall');
    archiveWorkflow(deps.db, 'review_gone');
    let run = 0;
    const sent = (wf: number, date: string): void => {
      run += 1;
      const when = iso(date, '10:00');
      const id = Number(
        deps.db
          .prepare(
            `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, created_at, updated_at, state, exit_reason, ended_at)
             VALUES (?, 'patient', ?, ?, ?, '2026-11-01', ?, ?, 'exited', 'replied', ?)`,
          )
          .run(wf, `p_${run}`, `p_${run}`, `due:${run}`, when, when, when).lastInsertRowid,
      );
      deps.db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, 's1', 1, 1, 'message', 'sms', ?, 'sent', ?)").run(id, `wf:${id}:s1:1`, when);
    };
    const left = (wf: number, date: string): void => {
      run += 1;
      const when = iso(date, '11:00');
      deps.db
        .prepare(
          `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, created_at, updated_at, state, exit_reason, goal, goal_ref, goal_at, ended_at)
           VALUES (?, 'patient', ?, ?, ?, '2026-11-01', ?, ?, 'exited', 'review_left', 'review_left', ?, ?, ?)`,
        )
        .run(wf, `p_${run}`, `p_${run}`, `due:${run}`, when, when, `rev_${run}`, when, when);
    };
    // 2026-11-07 to 2026-11-13: A sent 8 and B sent 4, and 3 and 1 left a review
    for (let i = 0; i < 8; i += 1) sent(reviewA, `2026-11-0${7 + (i % 3)}`);
    for (let i = 0; i < 4; i += 1) sent(reviewB, '2026-11-12');
    left(reviewA, '2026-11-09');
    left(reviewA, '2026-11-10');
    left(reviewA, '2026-11-11');
    left(reviewB, '2026-11-12');
    // an archived review workflow and a recall workflow are not review requests
    for (let i = 0; i < 10; i += 1) sent(gone, '2026-11-09');
    for (let i = 0; i < 20; i += 1) sent(recall, '2026-11-09');
    left(gone, '2026-11-09');
    left(recall, '2026-11-09');
    // the week before: A sent 2 and B sent 4, one review left
    sent(reviewA, '2026-11-02');
    sent(reviewA, '2026-11-03');
    for (let i = 0; i < 4; i += 1) sent(reviewB, '2026-11-01');
    left(reviewA, '2026-11-03');
    expect(await reviewRequests.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 12, unit: 'count', numerator: null, denominator: null, previous: null, parts: [{ label: 'Reviews left', value: 4, unit: 'count' }] });
    // the week before is the same count with this week taken off
    expect(await reviewRequests.compute(deps, makeRange(r.prev_from, r.prev_to), NOW, signal)).toMatchObject({ state: 'ok', value: 6, parts: [{ label: 'Reviews left', value: 1, unit: 'count' }] });
    // a range with none is 0, a value
    expect(await reviewRequests.compute(deps, makeRange('2026-09-01', '2026-09-07'), NOW, signal)).toMatchObject({ state: 'ok', value: 0, parts: [{ label: 'Reviews left', value: 0, unit: 'count' }] });

    // ───── the site: bookings out of visitors over the last 30 days ─────
    const day = (date: string, visitors: number, bookings: number): void => {
      deps.db.prepare('INSERT INTO site_daily (day, page_id, views, visitors, bookings) VALUES (?, 0, ?, ?, ?)').run(date, visitors * 2, visitors, bookings);
    };
    expect(await websiteConversion.compute(deps, r, NOW, signal)).toEqual(NO_DATA_NOW);
    day('2026-10-14', 1000, 100); // 30 days ago is the day before the window's first
    day('2026-10-15', 50, 2);
    day('2026-11-05', 100, 5);
    day('2026-11-13', 50, 2);
    expect(await websiteConversion.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 4.5, unit: 'pct', numerator: 9, denominator: 200, previous: null });
    // FD-67's rate stops at 100 %, with the counts raw
    deps.db.prepare('DELETE FROM site_daily').run();
    day('2026-11-13', 10, 12);
    expect(await websiteConversion.compute(deps, r, NOW, signal)).toMatchObject({ state: 'ok', value: 100, numerator: 12, denominator: 10 });
    deps.db.prepare('DELETE FROM site_daily').run();
    day('2026-11-13', 4, 1);
    expect(await websiteConversion.compute(deps, r, NOW, signal)).toEqual({ state: 'unavailable', reason: 'too_few', detail: 'Only 4 so far' });

    // ───── posts a week: published posts whose item went out in the range, over its weeks ─────
    expect(await contentPerWeek.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 0, unit: 'count', numerator: null, denominator: null, previous: null });
    let item = 0;
    const post = (publishedAt: string | null, accounts: [string, string][]): void => {
      item += 1;
      deps.db
        .prepare("INSERT INTO content_items (id, type, title, body, status, source, published_at, created_at, updated_at) VALUES (?, 'social_post', 'Invented title', 'Invented body', 'published', 'staff', ?, ?, ?)")
        .run(item, publishedAt, stamp, stamp);
      for (const [account, state] of accounts) deps.db.prepare('INSERT INTO social_posts (item_id, account_id, state, updated_at) VALUES (?, ?, ?, ?)').run(item, account, state, stamp);
    };
    post(iso('2026-11-07', '00:00'), [['acc_a', 'published']]); // the range's first instant
    post(iso('2026-11-09', '09:00'), [['acc_a', 'published'], ['acc_b', 'published']]); // one item on two accounts: two posts
    post(iso('2026-11-12', '09:00'), [['acc_a', 'published'], ['acc_b', 'failed']]); // a failed attempt is not a post
    post(iso('2026-11-13', '08:00'), [['acc_a', 'posting']]); // still going out
    post(iso('2026-11-06', '23:59'), [['acc_a', 'published']]); // the day before the range
    post(iso('2026-11-14', '00:00'), [['acc_a', 'published']]); // the range's end
    post(null, [['acc_a', 'published']]); // no publication time
    // 4 posts in a week of 7 days
    expect(await contentPerWeek.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 4, unit: 'count', numerator: null, denominator: null, previous: null });
    // 30 days is 30/7 weeks, and holds the post of the 6th as well: 5 posts over 4.2857 weeks
    const thirty = await contentPerWeek.compute(deps, makeRange('2026-10-15', '2026-11-13'), NOW, signal);
    expect(thirty).toMatchObject({ state: 'ok', unit: 'count' });
    expect(thirty.state === 'ok' && thirty.value).toBeCloseTo(1.1667, 3);

    // ───── visibility: the latest share of AI answers, with the Google position beside it ─────
    const noTracking = { state: 'unavailable', reason: 'no_connector', detail: 'Connect visibility tracking to see this' };
    expect(await visibility.compute(deps, r, NOW, signal)).toEqual(noTracking);
    connect('visibility');
    // connected, never synced
    expect(await visibility.compute(deps, r, NOW, signal)).toEqual(NO_DATA_NOW);
    deps.db.prepare("UPDATE visibility_sync SET as_of = '2026-11-09' WHERE id = 1").run();
    deps.db.prepare("INSERT INTO visibility_scores (metric, date, value) VALUES ('ai_share', '2026-11-02', 20), ('ai_share', '2026-11-09', 37.5), ('google_position', '2026-11-09', 4.2)").run();
    expect(await visibility.compute(deps, r, NOW, signal)).toEqual({
      state: 'ok',
      value: 37.5,
      unit: 'pct',
      numerator: null,
      denominator: null,
      previous: null,
      parts: [{ label: 'Google position', value: 4.2, unit: 'count' }],
    });
    // no question is ranked: the share stands alone
    deps.db.prepare("DELETE FROM visibility_scores WHERE metric = 'google_position'").run();
    expect(await visibility.compute(deps, r, NOW, signal)).toEqual({ state: 'ok', value: 37.5, unit: 'pct', numerator: null, denominator: null, previous: null });
    // no share on the sync day is no data
    deps.db.prepare("DELETE FROM visibility_scores WHERE metric = 'ai_share' AND date = '2026-11-09'").run();
    expect(await visibility.compute(deps, r, NOW, signal)).toEqual(NO_DATA_NOW);
  });
});
