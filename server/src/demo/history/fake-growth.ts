import { seedAgent, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { createTeam, setTeamMembers } from '../../conversations/teams.js';
import { seedForms } from '../../forms/seed.js';
import { createIntegration } from '../../integrations/store.js';
import { deriveSeed } from '../../lib/random.js';
import { addDays } from '../../lib/time.js';
import { fakeContext, windowDays, type FakeOptions } from './fake-context.js';
import type { HistoryAccount, HistoryAds, HistoryAutomation, HistoryCampaign, HistoryContext, HistoryForm, HistoryGrowth, HistoryPage, HistoryReview } from './types.js';

// The Growth parts' test context (FD-102), invented like fake-context.ts: the seeded site's seven pages, the five seeded forms, and an
// ad account of the mock's seven campaigns with a daily spend, each campaign spending 85-100 % of its budget on a day it is on.
// Not part of the build: `fake-*.ts` is left out of tsconfig.build.json.

export const PAGES: HistoryPage[] = [
  { id: 1, path: '/', weight: 5 },
  { id: 2, path: '/new-patients', weight: 4 },
  { id: 3, path: '/emergency', weight: 3 },
  { id: 4, path: '/invisalign', weight: 3 },
  { id: 5, path: '/insurance', weight: 2 },
  { id: 6, path: '/team', weight: 1 },
  { id: 7, path: '/contact', weight: 2 },
];

const ACK = 'Hi {first_name}, thanks for reaching out to {practice}! ';
export const FORMS: HistoryForm[] = [
  { id: 1, key: 'new-patient', reply: 'assistant', team_key: 'front_office', first_text: `${ACK}We'd love to see you. What days and times work best for your first visit? Reply STOP to opt out.` },
  { id: 2, key: 'contact', reply: 'assistant', team_key: 'front_office', first_text: `${ACK}We got your message. How can we help? Reply STOP to opt out.` },
  { id: 3, key: 'invisalign', reply: 'assistant', team_key: 'front_office', first_text: `${ACK}Happy to set up an Invisalign consult. What days and times suit you? Reply STOP to opt out.` },
  { id: 4, key: 'insurance-check', reply: 'team', team_key: 'billing', first_text: `${ACK}Our billing team will check your plan and text you back. Reply STOP to opt out.` },
  { id: 5, key: 'records-request', reply: 'team', team_key: 'front_office', first_text: `${ACK}Our front office will follow up about your records. Reply STOP to opt out.` },
];

/** The mock account's seven campaigns, with the budget each spends a day in cents (the sixth is switched off 20 days before the window's end). */
const CAMPAIGNS: { campaign: HistoryCampaign; budget: number; offDaysAgo?: number }[] = [
  { campaign: { id: 'ad_0001', platform: 'google', type: 'search', code: 'mr_searcha01', utm_source: 'google', utm_medium: 'cpc', path: '/emergency' }, budget: 8500 },
  { campaign: { id: 'ad_0002', platform: 'google', type: 'performance_max', code: 'mr_pmaxb002', utm_source: 'google', utm_medium: 'cpc', path: '/new-patients' }, budget: 6000 },
  { campaign: { id: 'ad_0003', platform: 'google', type: 'local_services', code: 'mr_localc003', utm_source: 'google', utm_medium: 'cpc', path: '/' }, budget: 4000 },
  { campaign: { id: 'ad_0004', platform: 'meta', type: 'lead_form', code: 'mr_formd0004', utm_source: 'meta', utm_medium: 'paid_social', path: '/invisalign' }, budget: 5500 },
  { campaign: { id: 'ad_0005', platform: 'meta', type: 'lead_form', code: 'mr_forme0005', utm_source: 'meta', utm_medium: 'paid_social', path: '/new-patients' }, budget: 2000 },
  { campaign: { id: 'ad_0006', platform: 'tiktok', type: 'video', code: 'mr_videof006', utm_source: 'tiktok', utm_medium: 'video', path: '/' }, budget: 3500, offDaysAgo: 20 },
  { campaign: { id: 'ad_0007', platform: 'youtube', type: 'video', code: 'mr_videog007', utm_source: 'youtube', utm_medium: 'video', path: '/' }, budget: 1500 },
];

export interface GrowthOptions {
  pages?: boolean;
  forms?: boolean;
  ads?: boolean;
  /** which bookings Dentrix still holds: all of them, or only the first n by creation */
  standing?: 'all' | number;
  /** the reviews rated 3 stars or lower, newest first, as the reputation part reads them (none by default) */
  reviews?: HistoryReview[];
  /** the social accounts (none by default) and the automations that have a source (none by default) */
  accounts?: HistoryAccount[];
  automations?: HistoryAutomation[];
}

export function growthOf(ctx: HistoryContext, o: GrowthOptions = {}): HistoryGrowth {
  const spend: HistoryAds['spend'] = {};
  for (const day of windowDays(ctx)) {
    spend[day] = {};
    for (const { campaign, budget, offDaysAgo } of CAMPAIGNS) {
      if (offDaysAgo !== undefined && day > addDays(ctx.to, -offDaysAgo)) continue;
      const u = deriveSeed('fake-spend', ctx.seed, day, campaign.id) / 4_294_967_296;
      (spend[day] as Record<string, number>)[campaign.id] = Math.round(budget * (0.85 + 0.15 * u));
    }
  }
  const ordered = [...ctx.bookings].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.appointment_id.localeCompare(b.appointment_id));
  const standing = new Set((o.standing === undefined || o.standing === 'all' ? ordered : ordered.slice(0, o.standing)).map((b) => b.appointment_id));
  return {
    pages: o.pages === false ? [] : PAGES,
    forms: o.forms === false ? [] : FORMS,
    ads: o.ads === false ? null : { connector_id: 1, campaigns: CAMPAIGNS.map((c) => c.campaign), spend },
    low_reviews: o.reviews ?? [],
    social_accounts: o.accounts ?? [],
    automations: o.automations ?? [],
    standing,
  };
}

/** A fake context with the Growth reads, as `{ ...fakeContext(), growth }`. `free` is the invented numbers left unheld. */
export function growthContext(o: FakeOptions & GrowthOptions = {}): HistoryContext {
  const { pages, forms, ads, standing, reviews, accounts, automations, ...fake } = o;
  const ctx = fakeContext(fake);
  const grown: GrowthOptions = { ...(pages !== undefined ? { pages } : {}), ...(forms !== undefined ? { forms } : {}), ...(ads !== undefined ? { ads } : {}), ...(standing !== undefined ? { standing } : {}) };
  if (reviews !== undefined) grown.reviews = reviews;
  if (accounts !== undefined) grown.accounts = accounts;
  if (automations !== undefined) grown.automations = automations;
  return { ...ctx, growth: growthOf(ctx, grown) };
}

/**
 * A real database the writer can run a fake context's days on: the three teams with invented staff (the ids the fake context names),
 * the seeded forms, and an `ads` connector row. The context it hands back names that connector. Call cleanup() when done.
 */
export function growthDb(ctx: HistoryContext): { tmp: TmpDb; ctx: HistoryContext } {
  const tmp = tmpDb();
  const { db } = tmp;
  const staff = [1, 2, 3, 4, 5].map((i) => seedAgent(db, { first_name: `Quill${i}`, last_name: 'Invented' }).id);
  for (const t of ctx.teams) {
    const team = createTeam(db, { key: t.key, name: t.key });
    setTeamMembers(db, team.id, t.staff_ids.map((id, i) => ({ staff_id: staff[id - 1] as number, is_lead: i === 0 })));
  }
  seedForms(db);
  const connector = createIntegration(db, { kind: 'connector', provider: 'mcp', role: 'ads', name: 'Ads (test)', config: { url: 'http://127.0.0.1:9/mcp/ads' } }).id;
  const growth = ctx.growth as HistoryGrowth;
  return {
    tmp,
    ctx: {
      ...ctx,
      growth: {
        ...growth,
        forms: growth.forms.map((f) => ({ ...f, id: (db.prepare('SELECT id FROM site_forms WHERE key = ?').pluck().get(f.key) as number | undefined) ?? f.id })),
        ads: growth.ads === null ? null : { ...growth.ads, connector_id: connector },
      },
    },
  };
}
