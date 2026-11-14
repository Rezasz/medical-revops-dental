import type { SitePageSummary, SiteStats } from '@contracts';
import { describe, expect, it } from 'vitest';
import { WEBSITE_TABS } from './tabs';
import { fitScale, pageLine, previewFrame, publishedLine, rateText, siteHost, sortTabs, sparkPoints, statusWord, tileTexts, websiteNoticeRange } from './model';

const trend = (visitors: number[]): SiteStats['trend'] =>
  visitors.map((v, i) => ({ day: `2026-10-${String(i + 1).padStart(2, '0')}`, visitors: v, bookings: 0 }));

const STATS: SiteStats = { days: 30, visitors: 8210, views: 20123, bookings: 352, forms: 12, chats: 302, visitor_to_booking: 352 / 8210, trend: trend([1, 2, 3]) };

const page = (over: Partial<SitePageSummary> = {}): SitePageSummary => ({
  id: 4,
  key: 'home',
  path: '/',
  nav_label: 'Home',
  in_nav: true,
  state: 'published',
  published_at: '2026-11-10T17:00:00.000Z',
  published_by: null,
  views_30d: 4210,
  visitors_30d: 3000,
  conversions_30d: 129,
  conversion_rate: 0.043,
  ...over,
});

describe('website model', () => {
  it('tiles, rates and status words', () => {
    const t = tileTexts(STATS);
    expect(t.map((x) => [x.key, x.label, x.value])).toEqual([
      ['visitors', 'Visitors · 30 days', '8,210'],
      ['bookings', 'Online bookings', '352'],
      ['rate', 'Visitor → booking', '4.3%'],
      ['chats', 'Chats started', '302'],
    ]);
    // Online bookings is the gradient tile, and only it.
    expect(t.filter((x) => x.gradient).map((x) => x.key)).toEqual(['bookings']);
    // No visitors yet: the rate is null and reads as a dash, never 0% or NaN.
    expect(tileTexts({ ...STATS, visitors: 0, bookings: 0, visitor_to_booking: null }).find((x) => x.key === 'rate')?.value).toBe('—');

    expect(rateText(null)).toBe('—');
    expect(rateText(0)).toBe('0%');
    expect(rateText(0.043)).toBe('4.3%');
    expect(rateText(0.0625)).toBe('6.3%');
    expect(rateText(1)).toBe('100%');
    expect(rateText(Number.NaN)).toBe('—');

    expect(statusWord('published')).toEqual({ text: 'Published', tone: 'published' });
    expect(statusWord('draft_changes')).toEqual({ text: 'Draft changes', tone: 'draft' });
    expect(statusWord('unpublished')).toEqual({ text: 'Not published', tone: 'off' });

    expect(pageLine(page())).toBe('4,210 views · 4.3% conversion');
    expect(pageLine(page({ views_30d: 1, conversion_rate: 0 }))).toBe('1 view · 0% conversion');
    expect(pageLine(page({ views_30d: 0, conversion_rate: null }))).toBe('0 views · — conversion');

    // The eyebrow's host: only an http(s) URL gives one, so the live-site link is never another scheme.
    expect(siteHost('https://site.prima.example.test')).toBe('site.prima.example.test');
    expect(siteHost('http://localhost:3967')).toBe('localhost:3967');
    expect(siteHost('javascript:alert(1)')).toBeNull();
    expect(siteHost('not a url')).toBeNull();

    // "Published" against the server's now, in practice days.
    const now = Date.parse('2026-11-13T17:00:00.000Z');
    expect(publishedLine(page({ published_at: '2026-11-13T16:00:00.000Z' }), now)).toBe('Published today');
    expect(publishedLine(page({ published_at: '2026-11-12T17:00:00.000Z', published_by: 'Dana Reyes' }), now)).toBe('Published yesterday by Dana Reyes');
    expect(publishedLine(page({ published_at: '2026-10-22T17:00:00.000Z' }), now)).toBe('Published Oct 22');
    expect(publishedLine(page({ published_at: null, state: 'unpublished' }), now)).toBe('Not published yet');

    // The sparkline: one point per day across the width, from zero at the bottom to the busiest day at the top.
    expect(sparkPoints([0, 5, 10], 100, 20)).toBe('0,20 50,10 100,0');
    expect(sparkPoints([3, 3], 100, 20)).toBe('0,0 100,0');
    expect(sparkPoints([0, 0], 100, 20)).toBe('0,20 100,20');
    expect(sparkPoints([0, 1, 3], 90, 30)).toBe('0,30 45,20 90,0');
    expect(sparkPoints([], 100, 20)).toBe('');
  });

  it('the preview frame is the sandboxed staff preview, never the live site', () => {
    const desk = previewFrame(page(), 'desktop');
    expect(desk).toEqual({ src: '/api/site/pages/4/preview?state=published', sandbox: '', title: 'Preview of Home', width: 1200, referrerPolicy: 'no-referrer' });
    // A page with draft changes shows its draft; the frame's width is the phone's in Mobile.
    const mob = previewFrame(page({ id: 7, nav_label: 'New patients', state: 'draft_changes' }), 'mobile');
    expect(mob).toMatchObject({ src: '/api/site/pages/7/preview?state=draft', sandbox: '', title: 'Preview of New patients', width: 390 });
    for (const f of [desk, mob]) expect(f.src.startsWith('/api/site/pages/')).toBe(true);

    // 1200 px scaled down to the box, never up.
    expect(fitScale(600, 1200)).toBe(0.5);
    expect(fitScale(1600, 1200)).toBe(1);
    expect(fitScale(0, 1200)).toBe(1);
  });

  it('tabs sort by order', () => {
    const tabs = [
      { id: 'b', order: 20 },
      { id: 'a', order: 10 },
      { id: 'c', order: 15 },
    ];
    expect(sortTabs(tabs).map((t) => t.id)).toEqual(['a', 'c', 'b']);
    // The input is left as it was: the union-merged list keeps its own order.
    expect(tabs.map((t) => t.id)).toEqual(['b', 'a', 'c']);
    // FD-67's tab leads, whatever later tasks append.
    expect(sortTabs(WEBSITE_TABS)[0]).toMatchObject({ id: 'pages', label: 'Pages & editor' });
  });
});

describe('the demo note on Website stats', () => {
  it("counts the tiles' 30 days, up to now", () => {
    expect(websiteNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-10-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
