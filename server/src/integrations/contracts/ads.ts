import { z } from 'zod';
import { E164, IsoTime } from './mockProvider.js';
import type { PmsTool } from './pms.js';
import { LocalDate } from './pms.js';

/**
 * The ad platforms' role contract (FD-73, spec §6.2 role `ads`), shared by the mock platforms and the app's connector.
 * Every tool has FD-9's `PmsTool` shape, and every input is strict. No tool takes a person, a list or a file: no patient
 * list, audience or conversion ever goes to an ad platform. Leads come the other way, by the platform's webhook
 * (`AdLeadEvent`) or `list_leads`.
 */

function tool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

export const AD_PLATFORMS = ['google', 'meta', 'tiktok', 'youtube'] as const;
export const AdPlatform = z.enum(AD_PLATFORMS);
export type AdPlatform = z.infer<typeof AdPlatform>;

export const AD_TYPES = ['search', 'performance_max', 'local_services', 'lead_form', 'video', 'social'] as const;
export const AdType = z.enum(AD_TYPES);
export type AdType = z.infer<typeof AdType>;

export const AdCampaignStatus = z.enum(['on', 'off']);
export type AdCampaignStatus = z.infer<typeof AdCampaignStatus>;

export const AdCampaignId = z.string().regex(/^[a-z0-9_-]{3,40}$/);

/** At most this many campaigns on one account; list_campaigns answers them all. */
export const MAX_AD_CAMPAIGNS = 50;
/** campaign_stats answers at most this many days, both ends counted. */
export const MAX_STATS_DAYS = 93;

/** The landing page: http(s), at most 300 characters, and it carries a `utm_campaign` (our own code) for attribution. */
const FinalUrl = z
  .url({ protocol: /^https?$/ })
  .max(300)
  .refine((v) => (new URL(v).searchParams.get('utm_campaign') ?? '') !== '', { message: 'final_url must carry utm_campaign' });

const CampaignName = z.string().trim().min(3).max(80);
const DailyBudgetCents = z.number().int().min(500).max(50_000);
/** Long enough for the app's `ads:status:<campaign id>:<status>:<practice minute>`. */
const IdempotencyKey = z.string().min(1).max(128);

export const AdCampaign = z.object({
  id: AdCampaignId,
  platform: AdPlatform,
  type: AdType,
  name: z.string().min(1).max(80),
  status: AdCampaignStatus,
  daily_budget_cents: DailyBudgetCents,
  final_url: FinalUrl,
  created_at: IsoTime,
});
export type AdCampaign = z.infer<typeof AdCampaign>;

export const AdLocale = z.enum(['en', 'es']);
export type AdLocale = z.infer<typeof AdLocale>;

/** A lead from a platform's lead form. Its details are the person's own, sent to the practice; they never go back. */
export const AdLead = z.object({
  id: z.string().regex(/^lead_[A-Za-z0-9]{8,40}$/),
  campaign_id: AdCampaignId,
  platform: AdPlatform,
  created_at: IsoTime,
  first_name: z.string().min(1).max(40),
  last_name: z.string().min(1).max(40).optional(),
  phone: E164.optional(),
  email: z.email().max(254).optional(),
  message: z.string().min(1).max(300).optional(),
  locale: AdLocale,
});
export type AdLead = z.infer<typeof AdLead>;

export const AdStatsRow = z.object({
  campaign_id: AdCampaignId,
  date: LocalDate,
  spend_cents: z.number().int().min(0),
  impressions: z.number().int().min(0),
  clicks: z.number().int().min(0),
});
export type AdStatsRow = z.infer<typeof AdStatsRow>;

/** Days from `from` to `to`, both counted; 0 when `to` is before `from`. */
export function statsDays(from: string, to: string): number {
  return Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1);
}

export const ADS_TOOLS = {
  list_campaigns: tool(
    'read',
    'List every campaign on the account with its platform, type, status, daily budget and landing page.',
    z.strictObject({}),
    z.object({ campaigns: z.array(AdCampaign).max(MAX_AD_CAMPAIGNS) }),
  ),
  campaign_stats: tool(
    'read',
    "Each campaign's spend, impressions and clicks per day from `from` to `to` (at most 93 days), never after today.",
    z
      .strictObject({ from: LocalDate, to: LocalDate })
      .refine((v) => v.from <= v.to, { message: 'from must not be after to', path: ['to'] })
      .refine((v) => statsDays(v.from, v.to) <= MAX_STATS_DAYS, { message: 'at most 93 days', path: ['to'] }),
    z.object({ rows: z.array(AdStatsRow).max(MAX_AD_CAMPAIGNS * MAX_STATS_DAYS) }),
  ),
  list_leads: tool(
    'read',
    'Leads from the lead forms created at or after `since`, oldest first, at most `limit` (200).',
    z.strictObject({ since: IsoTime, limit: z.number().int().min(1).max(200).optional() }),
    z.object({ leads: z.array(AdLead).max(200) }),
  ),
  create_campaign: tool(
    'write',
    "Create a campaign, switched on. Targeting is set on the platform. The same idempotency key answers the first result.",
    z.strictObject({
      platform: AdPlatform,
      type: AdType,
      // The campaign's own name, never a person's.
      name: CampaignName,
      daily_budget_cents: DailyBudgetCents,
      final_url: FinalUrl,
      idempotency_key: IdempotencyKey,
    }),
    z.object({ campaign: AdCampaign }),
  ),
  set_campaign_status: tool(
    'write',
    'Switch a campaign on or off. The same idempotency key answers the first result.',
    z.strictObject({ campaign_id: AdCampaignId, status: AdCampaignStatus, idempotency_key: IdempotencyKey }),
    z.object({ campaign: AdCampaign }),
  ),
};

/**
 * What a platform posts to `/webhooks/connectors/ads/mock` when a lead form is sent. Unlike the review platforms' nudge
 * it carries the lead itself. `event_id` is the event's own, which the webhook remembers to answer a repeat as a duplicate.
 * Strict, its lead included: a key it does not name is refused, as at every other input of the webhook (FD-146). `AdLead`
 * itself stays open, since `list_leads` returns it and a platform's new field must not refuse a reconcile page.
 */
export const AdLeadEvent = z.strictObject({
  type: z.literal('ad.lead'),
  event_id: z.string().min(1).max(128),
  lead: z.strictObject(AdLead.shape),
});
export type AdLeadEvent = z.infer<typeof AdLeadEvent>;
