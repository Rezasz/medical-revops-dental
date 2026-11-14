// The growth KPIs (FD-80): reviews, the website, posts and search visibility. Each reads the function that counts it
// (the reputation summary, the workflow results, the site's stats, the visibility scores); only the posts a week have no
// earlier function, and are counted here.

import type { Db } from '../../db/core.js';
import { reputationSummary } from '../../reputation/store.js';
import { siteStats } from '../../site/store.js';
import { listScores, visibilityConnector } from '../../visibility/store.js';
import { goalsSince, workflowSummary } from '../../workflows/live.js';
import { listWorkflows } from '../../workflows/store.js';
import type { KpiDef } from './registry.js';
import { MIN_RATIO_DENOMINATOR, noData, okValue, ratio, tooFew, unavailable } from './values.js';

const NO_REVIEW_SITE = 'Connect a review site to see this';

export const rating: KpiDef = {
  key: 'rating',
  group: 'growth',
  label: 'Average rating',
  how: 'The average star rating across the connected review sites, weighted by the number of reviews on each.',
  window: 'now',
  better: 'higher',
  noun: null,
  source: 'Mock reviews',
  async compute(deps, _r, now) {
    const s = reputationSummary(deps.db, now);
    if (!s.connector) return unavailable('no_connector', NO_REVIEW_SITE);
    if (s.average === null || s.total === 0) return noData('now');
    // the reviews behind the average are its sample
    if (s.total < MIN_RATIO_DENOMINATOR) return tooFew(s.total);
    return okValue(s.average, 'rating', { parts: [{ label: 'Reviews', value: s.total, unit: 'count' }] });
  },
};

export const reviewReplyTime: KpiDef = {
  key: 'review_reply_time',
  group: 'growth',
  label: 'Reviews replied within 24 h',
  how: "Of the last 30 days' reviews that are at least a day old, the share that got a reply within 24 hours.",
  window: 'last_30',
  better: 'higher',
  noun: null,
  source: 'Mock reviews',
  async compute(deps, _r, now) {
    const s = reputationSummary(deps.db, now);
    if (!s.connector) return unavailable('no_connector', NO_REVIEW_SITE);
    if (s.replied_24h_pct === null) return noData('last_30');
    return okValue(s.replied_24h_pct, 'pct');
  },
};

/** Review texts sent and goals reached from a time on, over the review workflows that are not archived. */
function reviewResultsSince(db: Db, since: string): { sent: number; left: number } {
  const from = new Date(since);
  let sent = 0;
  for (const row of workflowSummary(db, from)) if (row.kind === 'review') sent += row.sent;
  let left = 0;
  for (const wf of listWorkflows(db)) if (wf.kind === 'review') left += goalsSince(db, wf.id, from);
  return { sent, left };
}

export const reviewRequests: KpiDef = {
  key: 'review_requests',
  group: 'growth',
  label: 'Review requests sent',
  how: 'The review-request texts sent by the review workflows in the range. The patients who then left a review are shown beside it.',
  window: 'range',
  better: 'higher',
  noun: null,
  source: 'Workflows',
  async compute(deps, r, now) {
    // the workflow results count from a time on: a range that ended before now has the later part taken off
    const from = reviewResultsSince(deps.db, r.start);
    const after = Date.parse(r.end) > now.getTime() ? { sent: 0, left: 0 } : reviewResultsSince(deps.db, r.end);
    return okValue(from.sent - after.sent, 'count', { parts: [{ label: 'Reviews left', value: from.left - after.left, unit: 'count' }] });
  },
};

export const websiteConversion: KpiDef = {
  key: 'website_conversion',
  group: 'growth',
  label: 'Visitors to bookings',
  how: 'Bookings made on the website out of its visitors, over the last 30 days.',
  window: 'last_30',
  better: 'higher',
  noun: 'visitors',
  source: 'Website',
  async compute(deps, _r, now) {
    const s = siteStats(deps.db, now);
    const v = ratio(s.bookings, s.visitors, { window: 'last_30' });
    // the site's own rate, which stops at 100 % (a booking can come from a visitor no beacon counted); the counts stay raw
    return v.state === 'ok' && s.visitor_to_booking !== null ? { ...v, value: s.visitor_to_booking * 100 } : v;
  },
};

export const contentPerWeek: KpiDef = {
  key: 'content_per_week',
  group: 'growth',
  label: 'Posts published a week',
  how: 'Social posts published in the range, divided by the number of weeks it covers.',
  window: 'range',
  better: 'higher',
  noun: null,
  source: 'Content',
  async compute(deps, r) {
    const posts = deps.db
      .prepare(
        `SELECT COUNT(*) FROM social_posts p JOIN content_items i ON i.id = p.item_id
          WHERE p.state = 'published' AND i.published_at >= ? AND i.published_at < ?`,
      )
      .pluck()
      .get(r.start, r.end) as number;
    return okValue((posts * 7) / r.days.length, 'count');
  },
};

export const visibility: KpiDef = {
  key: 'visibility',
  group: 'growth',
  label: 'Share of AI answers',
  how: 'The share of tracked patient questions whose AI answers name the practice, from the latest visibility check. The average Google position is shown beside it.',
  window: 'now',
  better: 'higher',
  noun: null,
  source: 'Mock visibility',
  async compute(deps) {
    if (!visibilityConnector(deps.db)) return unavailable('no_connector', 'Connect visibility tracking to see this');
    const scores = listScores(deps.db);
    const share = scores.find((s) => s.key === 'ai_share')?.value ?? null;
    if (share === null) return noData('now');
    const position = scores.find((s) => s.key === 'google_position')?.value ?? null;
    return okValue(share, 'pct', position === null ? {} : { parts: [{ label: 'Google position', value: position, unit: 'count' }] });
  },
};
