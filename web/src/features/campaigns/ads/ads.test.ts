import type { AdCampaignRow, AdsOverview } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/api';
import { adsErrorText, adsNoticeRange, afterEdit, campaignSub, compactHead, compactLine, createBody, landingOptions, money, platformChips, speedLine } from './ads';

const row = (over: Partial<AdCampaignRow> = {}): AdCampaignRow => ({
  id: 'ad_0001',
  platform: 'google',
  type: 'search',
  name: 'Emergency dentist · Phoenix',
  status: 'on',
  daily_budget_cents: 8500,
  final_url: 'https://www.atlanticdental.example/emergency?utm_campaign=mr_abcdefghij',
  created_at: '2026-08-01T17:00:00.000Z',
  code: 'mr_abcdefghij',
  spend_cents: 191_249,
  leads: 40,
  booked: 27,
  cost_per_booked_cents: 7083,
  ...over,
});

const overview = (platforms: AdsOverview['platforms']): AdsOverview => ({
  connected: true,
  error: null,
  month: '2026-11',
  tiles: { cost_per_booked_cents: 7083, spend_cents: 620_000, leads: 120, booked: 80 },
  platforms,
  campaigns: [],
  speed: { leads: 0, median_s: null, p90_s: null, over_60: 0 },
});

describe('the paid ads tab', () => {
  it('money, speed line and chips', () => {
    // Whole dollars, US style; nothing known is a dash.
    expect(money(620_000)).toBe('$6,200');
    expect(money(191_249)).toBe('$1,912');
    expect(money(191_250)).toBe('$1,913');
    expect(money(8500)).toBe('$85');
    expect(money(0)).toBe('$0');
    expect(money(null)).toBe('—');

    expect(speedLine({ leads: 12, median_s: 8, p90_s: 21, over_60: 0 })).toBe('This month: median 8 s · none over a minute');
    expect(speedLine({ leads: 12, median_s: 41, p90_s: 70, over_60: 1 })).toBe('This month: median 41 s · 1 over a minute');
    expect(speedLine({ leads: 12, median_s: 75, p90_s: 300, over_60: 7 })).toBe('This month: median 1 min 15 s · 7 over a minute');
    expect(speedLine({ leads: 3, median_s: 120, p90_s: 120, over_60: 3 })).toBe('This month: median 2 min · 3 over a minute');
    expect(speedLine({ leads: 0, median_s: null, p90_s: null, over_60: 0 })).toBe('This month: no ad lead has been texted yet');

    // "All platforms" first with every campaign, then each platform in a fixed order, whatever order the server sent.
    expect(
      platformChips(
        overview([
          { platform: 'youtube', campaigns: 1 },
          { platform: 'meta', campaigns: 2 },
          { platform: 'google', campaigns: 3 },
          { platform: 'tiktok', campaigns: 1 },
        ]),
      ),
    ).toEqual([
      { key: 'all', label: 'All platforms', count: 7 },
      { key: 'google', label: 'Google Ads', count: 3 },
      { key: 'meta', label: 'Meta', count: 2 },
      { key: 'tiktok', label: 'TikTok', count: 1 },
      { key: 'youtube', label: 'YouTube', count: 1 },
    ]);
    expect(platformChips(overview([]))).toEqual([{ key: 'all', label: 'All platforms', count: 0 }]);
  });

  it('a campaign reads as its platform, type, budget, spend and booked patients', () => {
    expect(campaignSub(row())).toBe('Search · $85/day');
    expect(campaignSub(row({ type: 'performance_max', daily_budget_cents: 6000 }))).toBe('Performance Max · $60/day');
    expect(compactHead(row())).toBe('Google Ads · Search');
    expect(compactHead(row({ platform: 'meta', type: 'lead_form' }))).toBe('Meta · Lead form');
    expect(compactLine(row())).toBe('$1,912 · 27 booked');
    expect(compactLine(row({ booked: 1, spend_cents: 0 }))).toBe('$0 · 1 booked');
  });

  it('the create form sends whole cents and refuses what the server would', () => {
    const ok = createBody({ platform: 'meta', type: 'lead_form', name: '  Spring whitening  ', budget: '25.50', landing_path: '/new-patients' });
    expect(ok).toEqual({ ok: true, body: { platform: 'meta', type: 'lead_form', name: 'Spring whitening', daily_budget_cents: 2550, landing_path: '/new-patients' } });
    const bad = createBody({ platform: 'google', type: 'search', name: 'ab', budget: '4.99', landing_path: '' });
    expect(bad).toEqual({ ok: false, errors: { name: 'Use 3 to 80 characters.', budget: 'Use $5 to $500 a day.', landing_path: 'Choose a published page.' } });
    expect(createBody({ platform: 'google', type: 'search', name: 'x'.repeat(81), budget: '500.01', landing_path: '/' })).toMatchObject({ ok: false, errors: { name: 'Use 3 to 80 characters.', budget: 'Use $5 to $500 a day.' } });
    expect(createBody({ platform: 'google', type: 'search', name: 'Brand', budget: '1e3', landing_path: '/' })).toMatchObject({ ok: false, errors: { budget: 'Use $5 to $500 a day.' } });
    expect(createBody({ platform: 'google', type: 'search', name: 'Brand', budget: '500', landing_path: '/' })).toMatchObject({ ok: true, body: { daily_budget_cents: 50_000 } });

    // Editing a field drops its complaint and keeps the others until the next try.
    const shown = { name: 'Use 3 to 80 characters.', budget: 'Use $5 to $500 a day.' };
    expect(afterEdit(shown, { budget: '25' })).toEqual({ name: 'Use 3 to 80 characters.' });
    expect(afterEdit(shown, { platform: 'meta', type: 'lead_form' })).toEqual(shown);
    expect(afterEdit({}, { name: 'Spring' })).toEqual({});

    // Only a page with a published version can be a landing page.
    expect(
      landingOptions([
        { path: '/', nav_label: 'Home', state: 'published' },
        { path: '/emergency', nav_label: 'Emergency', state: 'draft_changes' },
        { path: '/careers', nav_label: 'Careers', state: 'unpublished' },
      ]),
    ).toEqual([
      { value: '/', label: 'Home (/)' },
      { value: '/emergency', label: 'Emergency (/emergency)' },
    ]);

    // A refusal reads as a fixed sentence, never the server's words.
    expect(adsErrorText(new ApiError(400, 'not_published'))).toBe('That page is not published on your website.');
    expect(adsErrorText(new ApiError(409, 'no_connector'))).toBe('Connect an ads account in Integrations first.');
    expect(adsErrorText(new ApiError(409, 'conflict'))).toBe('The ad account has no room for another campaign.');
    expect(adsErrorText(new ApiError(502, 'provider_error', 'Wren Ashby +16025550131'))).toBe('The ad platform did not take it. Try again in a minute.');
    expect(adsErrorText(new Error('boom'))).toBe('Something went wrong. Try again.');
  });
});

describe('the demo note on Paid ads', () => {
  it("counts the practice month the overview reads: from the month's first practice midnight, up to now", () => {
    // Phoenix keeps UTC-7 all year, so its midnight is 07:00 UTC
    expect(adsNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-11-01T07:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
    // 05:00 UTC on Dec 1 is still Nov 30 in Phoenix: the month is November
    expect(adsNoticeRange(Date.parse('2026-12-01T05:00:00.000Z'))).toEqual({ from: '2026-11-01T07:00:00.000Z', to: '2026-12-01T05:00:00.000Z' });
  });
});
