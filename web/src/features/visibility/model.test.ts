import type { ContentItem, VisibilityScore } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { CAMPAIGN_TABS } from '../campaigns/tabs';
import {
  campaignView,
  canTrack,
  compactItems,
  deltaView,
  footerText,
  NEW_ARTICLE_HREF,
  queueHref,
  rankPill,
  scoreValue,
  sortCampaignTabs,
  sparkPath,
  tileOrder,
  visibilityErrorText,
} from './model';

// Invented data; no patient or practice detail here is real.
const score = (o: Partial<VisibilityScore> = {}): VisibilityScore => ({
  key: 'google_position',
  label: 'Average Google position',
  value: 4.2,
  unit: 'position',
  better: 'lower',
  delta_4w: -0.6,
  trend: [],
  ...o,
});

const item = (o: Partial<ContentItem> = {}): ContentItem => ({
  id: 7,
  type: 'blog_article',
  title: 'How long does Invisalign take',
  body: 'Most treatments run 12 to 18 months.',
  visual: null,
  channels: ['website'],
  tags: ['seo'],
  status: 'in_review',
  source: 'manual',
  source_ref: null,
  source_label: 'Written by the team',
  ai: false,
  featured: null,
  scheduled_for: null,
  published_at: null,
  review_note: null,
  hits: [],
  version: 1,
  updated_at: '2026-11-13T17:00:00.000Z',
  approval_id: null,
  posts: [],
  ...o,
});

describe('the SEO tab', () => {
  it('the delta colour follows better: lower for position', () => {
    // Position: lower is better, so a fall is success and a rise is danger.
    expect(deltaView(score({ delta_4w: -0.6 }))).toMatchObject({ direction: 'down', tone: 'success', text: '0.6' });
    expect(deltaView(score({ delta_4w: 1.25 }))).toMatchObject({ direction: 'up', tone: 'danger', text: '1.3' });
    // The share, the answers owned and the citations: higher is better.
    const share = { key: 'ai_share', unit: 'percent', better: 'higher' } as const;
    expect(deltaView(score({ ...share, delta_4w: 4 }))).toMatchObject({ direction: 'up', tone: 'success', text: '4 pts' });
    expect(deltaView(score({ ...share, delta_4w: -2.5 }))).toMatchObject({ direction: 'down', tone: 'danger', text: '2.5 pts' });
    const owned = { key: 'answers_owned', unit: 'count', better: 'higher' } as const;
    expect(deltaView(score({ ...owned, delta_4w: 2 }))).toMatchObject({ direction: 'up', tone: 'success', text: '2' });
    // No change and no comparison are muted, with no arrow to colour.
    expect(deltaView(score({ delta_4w: 0 }))).toMatchObject({ direction: 'flat', tone: 'muted' });
    expect(deltaView(score({ delta_4w: null }))).toMatchObject({ direction: 'none', tone: 'muted', text: '—' });
    // The words a screen reader gets say which way it moved and whether that is good.
    expect(deltaView(score({ delta_4w: -0.6 })).label).toBe('Down 0.6 in 4 weeks, better');
    expect(deltaView(score({ delta_4w: 1.25 })).label).toBe('Up 1.3 in 4 weeks, worse');
  });

  it('rank pill bands', () => {
    expect(rankPill(1)).toEqual({ label: '1', tone: 'success' });
    expect(rankPill(3)).toEqual({ label: '3', tone: 'success' });
    expect(rankPill(4)).toEqual({ label: '4', tone: 'accent' });
    expect(rankPill(10)).toEqual({ label: '10', tone: 'accent' });
    expect(rankPill(11)).toEqual({ label: '11', tone: 'muted' });
    expect(rankPill(40)).toEqual({ label: '40', tone: 'muted' });
    expect(rankPill(null)).toEqual({ label: '—', tone: 'muted' });
  });

  it('a tile shows its value with its unit, and a dash before the first sync', () => {
    expect(scoreValue(score())).toEqual({ value: '4.2', unit: 'avg. position' });
    expect(scoreValue(score({ value: 12, unit: 'percent', key: 'ai_share', better: 'higher' }))).toEqual({ value: '12%', unit: 'of AI answers' });
    expect(scoreValue(score({ value: 31.25, unit: 'percent', key: 'ai_share', better: 'higher' })).value).toBe('31.3%');
    expect(scoreValue(score({ value: 5, unit: 'count', key: 'answers_owned', better: 'higher' }))).toEqual({ value: '5', unit: 'questions' });
    expect(scoreValue(score({ value: null }))).toEqual({ value: '—', unit: 'avg. position' });
  });

  it('the sparkline is one point a week, scaled into its box, and absent without a trend', () => {
    expect(sparkPath([], 100, 20, 2)).toBeNull();
    // One point is a flat line across the box, so a first sync still draws something.
    expect(sparkPath([{ date: '2026-11-13', value: 5 }], 100, 20, 2)).toBe('M2 10 L98 10');
    // Oldest on the left; the largest value at the top (small y), the smallest at the bottom.
    const trend = [
      { date: '2026-10-30', value: 2 },
      { date: '2026-11-06', value: 6 },
      { date: '2026-11-13', value: 4 },
    ];
    expect(sparkPath(trend, 100, 20, 2)).toBe('M2 18 L50 2 L98 10');
    // A constant series sits mid-box rather than dividing by zero.
    expect(sparkPath([{ date: 'a', value: 3 }, { date: 'b', value: 3 }], 100, 20, 2)).toBe('M2 10 L98 10');
    // A week with no value is a gap: x follows the weeks since the first point, and the line lifts its pen after the hole.
    const hole = [
      { date: '2026-10-30', value: 2 },
      { date: '2026-11-06', value: 6 },
      { date: '2026-11-20', value: 4 },
    ];
    expect(sparkPath(hole, 100, 20, 2)).toBe('M2 18 L34 2 M98 10');
  });

  it('Answers owned leads the strip and the rest keep the server order', () => {
    const keys = ['google_position', 'ai_share', 'answers_owned', 'aio_citations'] as const;
    expect(tileOrder(keys.map((key) => score({ key }))).map((s) => s.key)).toEqual(['answers_owned', 'google_position', 'ai_share', 'aio_citations']);
    // Before the first sync there is nothing to lead: the list is left as it came.
    expect(tileOrder([])).toEqual([]);
  });

  it('the footer says when the data is from, and the empty states say why', () => {
    expect(footerText('2026-11-13', '2026-11-13')).toBe('Updated Nov 13 · refreshes daily');
    expect(footerText('2025-12-30', '2026-11-13')).toBe('Updated Dec 30, 2025 · refreshes daily');
    expect(footerText(null, '2026-11-13')).toBe('Not synced yet · refreshes daily');
  });

  it('the phone card lists the four values in order, each with its arrow', () => {
    const scores = [
      score(),
      score({ key: 'ai_share', label: 'Share of AI answers', value: 18, unit: 'percent', better: 'higher', delta_4w: 3 }),
      score({ key: 'answers_owned', label: 'Answers owned', value: 5, unit: 'count', better: 'higher', delta_4w: 0 }),
      score({ key: 'aio_citations', label: 'AI Overview citations', value: null, unit: 'count', better: 'higher', delta_4w: null }),
    ];
    expect(compactItems(scores).map((c) => [c.key, c.label, c.value, c.delta.direction, c.delta.tone])).toEqual([
      ['google_position', 'Avg. position', '4.2', 'down', 'success'],
      ['ai_share', 'AI share', '18%', 'up', 'success'],
      ['answers_owned', 'Answers owned', '5', 'flat', 'muted'],
      ['aio_citations', 'AIO citations', '—', 'none', 'muted'],
    ]);
  });

  it('a queue card opens its item, and New article opens the generate sheet for a blog article tagged seo', () => {
    expect(queueHref(item({ id: 31 }))).toBe('/content?item=31');
    expect(NEW_ARTICLE_HREF).toBe('/content?generate=blog_article&tags=seo');
  });

  it('a tracked question needs 3 characters once trimmed, and every refusal is one fixed sentence', () => {
    expect(canTrack('  ab ')).toBe(false);
    expect(canTrack(' abc ')).toBe(true);
    const err = (status: number, code: string) => new ApiError(status, code);
    expect(visibilityErrorText(err(429, 'refresh_limit'))).toBe('Search visibility was refreshed in the last 10 minutes. Try again soon.');
    expect(visibilityErrorText(err(409, 'exists'))).toBe('You already track that question.');
    expect(visibilityErrorText(err(409, 'questions_full'))).toBe('You track 50 questions, the most there is room for. Remove one first.');
    expect(visibilityErrorText(err(400, 'looks_personal'))).toBe('Track a public search phrase, never a patient’s name, email or phone number.');
    expect(visibilityErrorText(err(400, 'invalid_request'))).toBe('A question is 3 to 160 characters.');
    expect(visibilityErrorText(err(409, 'no_connector'))).toBe('Connect a search-visibility provider in Setup.');
    expect(visibilityErrorText(err(502, 'provider_error'))).toBe('The search-visibility provider did not answer. Try again in a moment.');
    expect(visibilityErrorText(err(403, 'forbidden'))).toBe('Only an admin can change what is tracked.');
    expect(visibilityErrorText(new Error('boom'))).toBe('That did not work. Try again.');
  });
});

describe('the Campaigns shell', () => {
  const Panel = () => null;
  const tab = (key: string, order: number, roles?: ('admin' | 'staff')[]) => ({ key, label: key, order, roles, Panel });
  // The tabs FD-72 and FD-73 add, in the plan's orders, listed out of order on purpose.
  const all = [tab('seo', 4), tab('ads', 3, ['admin']), tab('chat', 2), tab('sms', 1)];

  it('campaign tabs sort by order; /campaigns opens the first the role may see; on phones it stacks the Compacts', () => {
    expect(sortCampaignTabs(all, 'admin').map((t) => t.key)).toEqual(['sms', 'chat', 'ads', 'seo']);
    // A tab without `roles` is for both; Paid ads is the admin's here.
    expect(sortCampaignTabs(all, 'staff').map((t) => t.key)).toEqual(['sms', 'chat', 'seo']);
    expect(all.map((t) => t.key)).toEqual(['seo', 'ads', 'chat', 'sms']);

    // 768px and wider: /campaigns and an unknown tab go to the first tab the role may see; a tab the role may not see too.
    expect(campaignView(all, 'admin', undefined, true)).toEqual({ kind: 'redirect', to: '/campaigns/sms' });
    expect(campaignView(all, 'staff', 'nope', true)).toEqual({ kind: 'redirect', to: '/campaigns/sms' });
    expect(campaignView(all, 'staff', 'ads', true)).toEqual({ kind: 'redirect', to: '/campaigns/sms' });
    expect(campaignView(all, 'admin', 'ads', true)).toMatchObject({ kind: 'tab', tab: { key: 'ads' } });
    // With the tabs registered so far, /campaigns opens the first.
    expect(campaignView(CAMPAIGN_TABS, 'staff', '', true)).toEqual({ kind: 'redirect', to: '/campaigns/sms' });

    // Below 768px: /campaigns stacks every visible tab, in order; a tab's own path shows its Panel; an unknown one goes back to the stack.
    const stack = campaignView(all, 'staff', undefined, false);
    expect(stack.kind).toBe('stack');
    expect(stack.kind === 'stack' && stack.tabs.map((t) => t.key)).toEqual(['sms', 'chat', 'seo']);
    expect(campaignView(all, 'staff', 'seo', false)).toMatchObject({ kind: 'tab', tab: { key: 'seo' } });
    expect(campaignView(all, 'staff', 'ads', false)).toEqual({ kind: 'redirect', to: '/campaigns' });
    expect(campaignView([], 'admin', undefined, false)).toEqual({ kind: 'none' });
  });

  it('this task registers the SEO·GEO·AEO·AIO tab at order 4, for both roles, with its header action and phone card', () => {
    const seo = CAMPAIGN_TABS.find((t) => t.key === 'seo');
    expect(seo).toMatchObject({ label: 'SEO·GEO·AEO·AIO', order: 4 });
    expect(seo?.roles).toBeUndefined();
    expect(seo?.Panel).toBeTypeOf('function');
    expect(seo?.Actions).toBeTypeOf('function');
    expect(seo?.Compact).toBeTypeOf('function');
  });
});
