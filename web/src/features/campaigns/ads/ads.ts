import type { AdCampaignRow, AdPlatform, AdsApi, AdsOverview, AdType, SitePageSummary } from '@contracts';
import { ApiError } from '../../../lib/api';
import { practiceToday } from '../../../lib/format';
import { dayRange, type NoticeRange } from '../../demo/model';

// The Paid ads tab's pure parts (plan FD-73, spec §6.9): the money and speed lines, the platform chips, a campaign's lines
// and the create form's checks. The labels are the web's own copy; nothing here reads the clock.

export const AD_PLATFORM_ORDER: readonly AdPlatform[] = ['google', 'meta', 'tiktok', 'youtube'];

export const AD_PLATFORM_LABELS: Readonly<Record<AdPlatform, string>> = {
  google: 'Google Ads',
  meta: 'Meta',
  tiktok: 'TikTok',
  youtube: 'YouTube',
};

export const AD_TYPE_LABELS: Readonly<Record<AdType, string>> = {
  search: 'Search',
  performance_max: 'Performance Max',
  local_services: 'Local Services',
  lead_form: 'Lead form',
  video: 'Video',
  social: 'Social',
};

/** The types the create form offers for each platform. */
export const AD_TYPES_BY_PLATFORM: Readonly<Record<AdPlatform, readonly AdType[]>> = {
  google: ['search', 'performance_max', 'local_services'],
  meta: ['lead_form', 'social'],
  tiktok: ['video', 'social'],
  youtube: ['video'],
};

export const SPEED_NOTE = 'Speed-to-lead: every ad lead gets a text from the assistant in under 60 seconds.';
export const ADS_FOOTNOTE = 'Booked patients are matched to Dentrix appointments through our own campaign codes. No patient list ever goes to an ad platform.';
export const NOT_CONNECTED_COPY = 'Connect an ads account in Integrations.';

const DOLLARS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 });

/** Whole dollars: 620000 → "$6,200"; null (not known) → "—". */
export function money(cents: number | null): string {
  return cents === null ? '—' : DOLLARS.format(Math.round(cents / 100));
}

function seconds(s: number): string {
  if (s < 60) return `${s} s`;
  const rest = s % 60;
  return rest === 0 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 60)} min ${rest} s`;
}

/** "This month: median 8 s · none over a minute", over the month's texted ad leads. */
export function speedLine(s: AdsOverview['speed']): string {
  if (s.median_s === null) return 'This month: no ad lead has been texted yet';
  return `This month: median ${seconds(s.median_s)} · ${s.over_60 === 0 ? 'none over a minute' : `${s.over_60} over a minute`}`;
}

/** "All platforms" with every campaign, then each platform with campaigns, in a fixed order. */
export function platformChips(o: AdsOverview): { key: AdPlatform | 'all'; label: string; count: number }[] {
  const by = new Map(o.platforms.map((p) => [p.platform, p.campaigns]));
  const all = o.platforms.reduce((sum, p) => sum + p.campaigns, 0);
  return [
    { key: 'all', label: 'All platforms', count: all },
    ...AD_PLATFORM_ORDER.filter((p) => by.has(p)).map((p) => ({ key: p, label: AD_PLATFORM_LABELS[p], count: by.get(p) ?? 0 })),
  ];
}

/** The campaign cell's second line: "Search · $85/day". */
export function campaignSub(c: AdCampaignRow): string {
  return `${AD_TYPE_LABELS[c.type]} · ${money(c.daily_budget_cents)}/day`;
}

/** A phone row's head: "Google Ads · Search". */
export function compactHead(c: AdCampaignRow): string {
  return `${AD_PLATFORM_LABELS[c.platform]} · ${AD_TYPE_LABELS[c.type]}`;
}

/** A phone row's figures: "$1,912 · 27 booked". */
export function compactLine(c: AdCampaignRow): string {
  return `${money(c.spend_cents)} · ${c.booked} booked`;
}

export interface CreateForm {
  platform: AdPlatform;
  type: AdType;
  name: string;
  /** dollars a day, as typed */
  budget: string;
  landing_path: string;
}

type CreateBody = AdsApi['POST /api/ads/campaigns']['body'];

/** The form as the server takes it, or each field's fixed complaint: the server's own limits, checked first. */
export function createBody(f: CreateForm): { ok: true; body: CreateBody } | { ok: false; errors: Partial<Record<'name' | 'budget' | 'landing_path', string>> } {
  const errors: Partial<Record<'name' | 'budget' | 'landing_path', string>> = {};
  const name = f.name.trim();
  if (name.length < 3 || name.length > 80) errors.name = 'Use 3 to 80 characters.';
  const typed = f.budget.trim().replace(/^\$/, '');
  const cents = /^\d{1,3}(\.\d{1,2})?$/.test(typed) ? Math.round(Number(typed) * 100) : NaN;
  if (!(cents >= 500 && cents <= 50_000)) errors.budget = 'Use $5 to $500 a day.';
  if (f.landing_path === '') errors.landing_path = 'Choose a published page.';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, body: { platform: f.platform, type: f.type, name, daily_budget_cents: cents, landing_path: f.landing_path } };
}

export type CreateErrors = Partial<Record<'name' | 'budget' | 'landing_path', string>>;

/** The complaints left after an edit: an edited field's goes with the edit, the rest stay until the next try. */
export function afterEdit(errors: CreateErrors, patch: Partial<CreateForm>): CreateErrors {
  return Object.fromEntries(Object.entries(errors).filter(([k]) => !(k in patch)));
}

/** The website's pages that have a published version, as landing page choices. */
export function landingOptions(pages: readonly Pick<SitePageSummary, 'path' | 'nav_label' | 'state'>[]): { value: string; label: string }[] {
  return pages.filter((p) => p.state !== 'unpublished').map((p) => ({ value: p.path, label: `${p.nav_label} (${p.path})` }));
}

/** The error code alone, for the console. */
export function adsFailureCode(err: unknown): string {
  return err instanceof ApiError ? err.code : err instanceof Error ? err.name : 'unknown';
}

/** A refused ads call as a fixed sentence: never the server's words. */
export function adsErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : null;
  switch (code) {
    case 'not_published':
      return 'That page is not published on your website.';
    case 'no_connector':
      return 'Connect an ads account in Integrations first.';
    case 'conflict':
      return 'The ad account has no room for another campaign.';
    case 'not_found':
      return 'That campaign is no longer on the ad platform.';
    case 'invalid_request':
      return 'Check the fields and try again.';
    case 'forbidden':
      return 'Only an admin can change ad campaigns.';
    case 'provider_error':
      return 'The ad platform did not take it. Try again in a minute.';
    default:
      return 'Something went wrong. Try again.';
  }
}

/** The range the demo note counts on Paid ads: the practice month the overview reads, up to now. */
export const adsNoticeRange = (nowMs: number): NoticeRange => ({
  from: dayRange(`${practiceToday(new Date(nowMs)).slice(0, 7)}-01`).from,
  to: new Date(nowMs).toISOString(),
});
