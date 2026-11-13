import type { AdCampaign, AdCampaignStatus, AdPlatform, AdStatsRow, AdType } from '../../integrations/contracts/ads.js';
import { addDays, localParts, zonedInstant, type LocalDate } from '../../lib/time.js';
import { createRandom } from '../random.js';

// The mock ad account's dataset (FD-73): seven invented campaigns across Google Ads, Meta, TikTok and YouTube, each
// landing on one of FD-67's seeded published pages with our own campaign code, and a daily model of spend, impressions
// and clicks. A day's numbers are a pure function of (mocks seed, campaign id, date) through a fresh stream, as FD-74's
// visibility readings are, so a demo-time jump reads the same as living through it. A campaign spends 85-100 % of its
// budget on a day it is on and nothing on a day it is off; its status on a day is the last switch on or before it.

/** The mocks read no app setting, so the landing pages sit on this fixed, invented origin (PM consult 51, decision 2). */
export const ADS_SITE_ORIGIN = 'https://www.atlanticdental.example';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** The stored campaign: the contract's fields, plus each switch of its status by date (the first is its creation). */
export interface MockCampaign extends AdCampaign {
  history: { date: LocalDate; status: AdCampaignStatus }[];
}

/**
 * The seven, in id order. Each path is one of FD-67's seeded published pages (`site/seed.ts`); the mocks never import
 * the app, so they are written here. `offDaysAgo` is a campaign switched off that many days before the seed's day.
 */
const SEEDED: readonly { platform: AdPlatform; type: AdType; name: string; path: string; budget: number; offDaysAgo?: number }[] = [
  { platform: 'google', type: 'search', name: 'Emergency dentist · Phoenix', path: '/emergency', budget: 8500 },
  { platform: 'google', type: 'performance_max', name: 'New patients · Phoenix', path: '/new-patients', budget: 6000 },
  { platform: 'google', type: 'local_services', name: 'Local Services · Dentist', path: '/', budget: 4000 },
  { platform: 'meta', type: 'lead_form', name: 'Invisalign consult · Phoenix 25 mi', path: '/invisalign', budget: 5500 },
  { platform: 'meta', type: 'lead_form', name: 'New patients · lead form', path: '/new-patients', budget: 2000 },
  { platform: 'tiktok', type: 'video', name: 'Smile makeover · creator video', path: '/', budget: 3500, offDaysAgo: 20 },
  { platform: 'youtube', type: 'video', name: 'Meet the team · 30 s', path: '/', budget: 1500 },
];

/** Click-through rate by type, before a day's own spread of 0.7-1.3 times. */
const CTR: Readonly<Record<AdType, number>> = {
  search: 0.05,
  performance_max: 0.02,
  local_services: 0.04,
  lead_form: 0.012,
  video: 0.006,
  social: 0.01,
};

/** FNV-1a over the parts, as a 32-bit seed for createRandom (as FD-74's visibility data). */
function hash32(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join('\u0000')) {
    h ^= ch.codePointAt(0) as number;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const campaignIdOf = (n: number): string => `ad_${String(n).padStart(4, '0')}`;

export function utmMediumOf(platform: AdPlatform, type: AdType): 'cpc' | 'paid_social' | 'video' {
  if (type === 'video') return 'video';
  return platform === 'meta' || platform === 'tiktok' ? 'paid_social' : 'cpc';
}

export function seedCampaigns(seed: number, today: LocalDate, zone: string): MockCampaign[] {
  return SEEDED.map((s, i) => {
    const rand = createRandom(hash32(seed, 'ads', 'campaign', i));
    const code = `mr_${Array.from({ length: 10 }, () => rand.pick([...BASE32])).join('')}`;
    const created = addDays(today, -(120 + rand.int(0, 60)));
    const history: MockCampaign['history'] = [{ date: created, status: 'on' }];
    if (s.offDaysAgo !== undefined) history.push({ date: addDays(today, -s.offDaysAgo), status: 'off' });
    return {
      id: campaignIdOf(i + 1),
      platform: s.platform,
      type: s.type,
      name: s.name,
      status: history.at(-1)?.status ?? 'on',
      daily_budget_cents: s.budget,
      final_url: `${ADS_SITE_ORIGIN}${s.path}?utm_source=${s.platform}&utm_medium=${utmMediumOf(s.platform, s.type)}&utm_campaign=${code}`,
      created_at: zonedInstant(created, '09:00', zone).toISOString(),
      history,
    };
  });
}

/** The campaign's status on `date`: the last switch on or before it. */
export function statusOn(c: MockCampaign, date: LocalDate): AdCampaignStatus {
  let status = c.history[0]?.status ?? c.status;
  for (const h of c.history) if (h.date <= date) status = h.status;
  return status;
}

/** One campaign's day. The draws come in the same order whatever the status, so a switch moves nothing else. */
export function statRow(seed: number, c: MockCampaign, date: LocalDate): AdStatsRow {
  const rand = createRandom(hash32(seed, 'ads', c.id, date));
  const share = 0.85 + 0.15 * rand.next();
  const cpmCents = rand.int(800, 2500);
  const ctr = CTR[c.type] * (0.7 + 0.6 * rand.next());
  if (statusOn(c, date) === 'off') return { campaign_id: c.id, date, spend_cents: 0, impressions: 0, clicks: 0 };
  const spend = Math.min(c.daily_budget_cents, Math.round(c.daily_budget_cents * share));
  const impressions = Math.max(1, Math.round((spend * 1000) / cpmCents));
  return { campaign_id: c.id, date, spend_cents: spend, impressions, clicks: Math.round(impressions * ctr) };
}

/** Rows from `from` to `to`, never after `today`, each campaign from the local date it was created; by date, then id. */
export function statsRows(seed: number, campaigns: readonly MockCampaign[], from: LocalDate, to: LocalDate, today: LocalDate, zone: string): AdStatsRow[] {
  const last = to < today ? to : today;
  const starts = new Map(campaigns.map((c) => [c.id, localParts(new Date(c.created_at), zone).date]));
  const rows: AdStatsRow[] = [];
  for (let date = from; date <= last; date = addDays(date, 1)) {
    for (const c of campaigns) if ((starts.get(c.id) ?? date) <= date) rows.push(statRow(seed, c, date));
  }
  return rows;
}
