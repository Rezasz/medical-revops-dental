import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ADS_TOOLS, AdCampaignId, AdLead, AdLocale, MAX_AD_CAMPAIGNS, type AdCampaign, type AdPlatform, type AdType } from '../../integrations/contracts/ads.js';
import { E164 } from '../../integrations/contracts/mockProvider.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext, MockModule } from '../app.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';
import { enqueueEvent, listAdsOutbox, MESSAGING_RETRY_DELAYS_MS, startDelivery, type AdsOutboxEntry } from '../messaging/outbox.js';
import { campaignIdOf, seedCampaigns, statsRows, type MockCampaign } from './generate.js';

// The mock ad platforms (FD-73, spec §6.2 role `ads`): one ad account across Google Ads, Meta, TikTok and YouTube, as an
// MCP server at /mcp/ads behind MOCK_ADS_TOKEN. It lists the campaigns, their daily stats and the lead-form leads, and
// creates and switches campaigns, each write once per idempotency key. No tool takes a person, a list or a file.
// `storeAdLead` is how a lead arrives (the simulator's form): it stores the lead and queues its `ad.lead` event, which
// the module's delivery posts to the app's connector webhook signed with MOCK_ADS_WEBHOOK_SECRET, retried on the outbox's
// schedule. Reset reseeds the seven campaigns and forgets every created campaign, every switch, every key, every lead
// and every queued event.

export const AD_CAMPAIGN_KIND = 'ads.campaign';
export const AD_LEAD_KIND = 'ads.lead';
const KEY_KIND = 'ads.key';
const META_KIND = 'ads.meta';
const COUNTER = 'counter';
const POLL_MS = 1000;
/**
 * A lead still queued this long after the platform took it is never posted (FD-146): the app would text it as a
 * webhook lead, at any hour, however late. The reconcile finds it late instead, and opens its request for staff.
 */
const AD_LEAD_EXPIRE_MS = 10 * 60_000;

/** Writes the seven campaigns in one transaction; runs on first boot and after every reset. */
function seedAds(ctx: MockContext): void {
  const campaigns = seedCampaigns(ctx.env.MOCKS_SEED, ctx.today(), ctx.env.MOCKS_TIME_ZONE);
  ctx.store.transaction(() => {
    for (const c of campaigns) ctx.store.put<MockCampaign>(AD_CAMPAIGN_KIND, c.id, c);
    ctx.store.put(META_KIND, COUNTER, { n: campaigns.length });
  });
}

const publicOf = ({ history: _history, ...c }: MockCampaign): AdCampaign => c;

type Args<N extends keyof typeof ADS_TOOLS> = z.output<(typeof ADS_TOOLS)[N]['input']>;
type WriteTool = 'create_campaign' | 'set_campaign_status';

interface StoredKey {
  input: string;
  result: { campaign: AdCampaign };
}

/** The tool and its parsed input without the key, keys sorted: two requests are the same when this is. */
function requestOf(tool: WriteTool, args: Args<WriteTool>): string {
  const { idempotency_key: _key, ...rest } = args;
  return JSON.stringify([tool, Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1))]);
}

/** Runs `write` once per idempotency key: the same key and request answer the first result; another request is a conflict. */
function once(ctx: MockContext, tool: WriteTool, args: Args<WriteTool>, write: () => { campaign: AdCampaign }): { campaign: AdCampaign } {
  return ctx.store.transaction(() => {
    const input = requestOf(tool, args);
    const seen = ctx.store.get<StoredKey>(KEY_KIND, args.idempotency_key);
    if (seen) {
      if (seen.input !== input) throw new MockToolError('conflict', 'the idempotency key belongs to another request');
      return seen.result;
    }
    const result = write();
    ctx.store.put<StoredKey>(KEY_KIND, args.idempotency_key, { input, result });
    return result;
  });
}

const handlers = {
  list_campaigns(_args: Args<'list_campaigns'>, ctx: MockContext) {
    return { campaigns: ctx.store.list<MockCampaign>(AD_CAMPAIGN_KIND).map(publicOf) };
  },

  campaign_stats(args: Args<'campaign_stats'>, ctx: MockContext) {
    const campaigns = ctx.store.list<MockCampaign>(AD_CAMPAIGN_KIND);
    return { rows: statsRows(ctx.env.MOCKS_SEED, campaigns, args.from, args.to, ctx.today(), ctx.env.MOCKS_TIME_ZONE) };
  },

  list_leads(args: Args<'list_leads'>, ctx: MockContext) {
    const since = Date.parse(args.since);
    const leads = ctx.store
      .list<AdLead>(AD_LEAD_KIND)
      .filter((l) => Date.parse(l.created_at) >= since)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1))
      .slice(0, args.limit ?? 200);
    return { leads };
  },

  create_campaign(args: Args<'create_campaign'>, ctx: MockContext) {
    return once(ctx, 'create_campaign', args, () => {
      const all = ctx.store.list<MockCampaign>(AD_CAMPAIGN_KIND);
      if (all.length >= MAX_AD_CAMPAIGNS) throw new MockToolError('conflict', 'the account holds at most 50 campaigns');
      const n = (ctx.store.get<{ n: number }>(META_KIND, COUNTER)?.n ?? all.length) + 1;
      const c: MockCampaign = {
        id: campaignIdOf(n),
        platform: args.platform,
        type: args.type,
        name: args.name,
        status: 'on',
        daily_budget_cents: args.daily_budget_cents,
        final_url: args.final_url,
        created_at: nowIso(),
        history: [{ date: ctx.today(), status: 'on' }],
      };
      ctx.store.put<MockCampaign>(AD_CAMPAIGN_KIND, c.id, c);
      ctx.store.put(META_KIND, COUNTER, { n });
      return { campaign: publicOf(c) };
    });
  },

  set_campaign_status(args: Args<'set_campaign_status'>, ctx: MockContext) {
    return once(ctx, 'set_campaign_status', args, () => {
      const c = ctx.store.get<MockCampaign>(AD_CAMPAIGN_KIND, args.campaign_id);
      if (!c) throw new MockToolError('not_found', 'campaign not found');
      if (c.status === args.status) return { campaign: publicOf(c) };
      // The day's last switch holds for the whole day; the days before keep what they had.
      const today = ctx.today();
      const next: MockCampaign = { ...c, status: args.status, history: [...c.history.filter((h) => h.date !== today), { date: today, status: args.status }] };
      ctx.store.put<MockCampaign>(AD_CAMPAIGN_KIND, c.id, next);
      return { campaign: publicOf(next) };
    });
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof ADS_TOOLS>(name: N): MockTool {
  const def = ADS_TOOLS[name];
  const run = handlers[name] as (args: Args<N>, ctx: MockContext) => unknown;
  return {
    name,
    description: def.description,
    input: def.input,
    // Held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

const TOOLS: readonly MockTool[] = (Object.keys(handlers) as (keyof typeof handlers)[]).map((name) => toMockTool(name));

/** What a lead form sends (the simulator's Ad lead form posts this): invented people only. */
export const SimulatedAdLead = z.strictObject({
  campaign_id: AdCampaignId,
  first_name: z.string().trim().min(1).max(40),
  last_name: z.string().trim().min(1).max(40).optional(),
  phone: E164.optional(),
  email: z.email().max(254).optional(),
  message: z.string().trim().min(1).max(300).optional(),
  locale: AdLocale,
});
export type SimulatedAdLead = z.input<typeof SimulatedAdLead>;

export class UnknownCampaignError extends Error {
  override name = 'UnknownCampaignError';
}

/** The simulator names each platform as its own ads manager does; the mocks keep their own copy of the app's labels. */
export const AD_PLATFORM_NAMES: Record<AdPlatform, string> = { google: 'Google Ads', meta: 'Meta', tiktok: 'TikTok', youtube: 'YouTube' };

/** Throws MockToolError('unavailable') when the campaigns were never seeded (the ads module is not loaded). */
function requireSeeded(ctx: MockContext): void {
  if (ctx.store.get(META_KIND, COUNTER) === null) throw new MockToolError('unavailable', 'the ad campaigns have not been seeded');
}

/**
 * Stores a lead on its campaign's platform, created now, queues its `ad.lead` event for the app in the same
 * transaction, and returns it. Throws a ZodError on input the form does not take and UnknownCampaignError for a
 * campaign the account does not hold.
 */
export function storeAdLead(ctx: MockContext, input: SimulatedAdLead): AdLead {
  const form = SimulatedAdLead.parse(input);
  return ctx.store.transaction(() => {
    requireSeeded(ctx);
    const campaign = ctx.store.get<MockCampaign>(AD_CAMPAIGN_KIND, form.campaign_id);
    if (!campaign) throw new UnknownCampaignError('the campaign is not on the account');
    const lead = AdLead.parse({ id: `lead_${randomBytes(12).toString('hex')}`, platform: campaign.platform, created_at: nowIso(), ...form });
    ctx.store.put<AdLead>(AD_LEAD_KIND, lead.id, lead);
    enqueueEvent(ctx, 'ads', { type: 'ad.lead', lead });
    return lead;
  });
}

export interface SimAdsView {
  campaigns: { id: string; platform: AdPlatform; platform_name: string; type: AdType; name: string; status: 'on' | 'off' }[];
  leads: {
    id: string;
    campaign_id: string;
    campaign_name: string;
    platform_name: string;
    first_name: string;
    last_name: string | null;
    created_at: string;
    /** Where its `ad.lead` event is: waiting or being retried, accepted by the app, or given up on. */
    delivery: AdsOutboxEntry['state'];
  }[];
}

/** The simulator's Ad lead tab: every campaign to send a lead on, and the newest leads with their delivery. */
export function simAdsView(ctx: MockContext, limit: number): SimAdsView {
  requireSeeded(ctx);
  const campaigns = ctx.store.list<MockCampaign>(AD_CAMPAIGN_KIND).sort((a, b) => a.id.localeCompare(b.id));
  const names = new Map(campaigns.map((c) => [c.id, c.name]));
  const delivery = new Map(listAdsOutbox(ctx).map((e) => [e.event.lead.id, e.state]));
  const leads = ctx.store
    .list<AdLead>(AD_LEAD_KIND)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
    .slice(0, limit)
    .map((l) => ({
      id: l.id,
      campaign_id: l.campaign_id,
      campaign_name: names.get(l.campaign_id) ?? l.campaign_id,
      platform_name: AD_PLATFORM_NAMES[l.platform],
      first_name: l.first_name,
      last_name: l.last_name ?? null,
      created_at: l.created_at,
      delivery: delivery.get(l.id) ?? 'pending',
    }));
  return {
    campaigns: campaigns.map((c) => ({ id: c.id, platform: c.platform, platform_name: AD_PLATFORM_NAMES[c.platform], type: c.type, name: c.name, status: c.status })),
    leads,
  };
}

/** `retryDelaysMs` and `pollMs` are options so a test need not wait seconds. */
export function createAdsModule(opts: { retryDelaysMs?: readonly number[]; pollMs?: number } = {}): MockModule {
  return {
    name: 'ads',
    secrets: ['MOCK_ADS_WEBHOOK_SECRET'],
    seed: seedAds,
    register(app, ctx) {
      // A store that already holds the campaigns keeps what it has; reset reseeds it.
      if (ctx.store.get(META_KIND, COUNTER) === null) seedAds(ctx);
      mountMcpServer(app, ctx, { path: '/mcp/ads', name: 'ads', token: ctx.token('ads'), tools: TOOLS });
      const delivery = startDelivery(ctx, {
        channels: ['ads'],
        retryDelaysMs: opts.retryDelaysMs ?? MESSAGING_RETRY_DELAYS_MS,
        pollMs: opts.pollMs ?? POLL_MS,
        webhookSecret: () => ctx.secret('MOCK_ADS_WEBHOOK_SECRET'),
        path: (channel) => `connectors/${channel}/mock`,
        expireAfterMs: AD_LEAD_EXPIRE_MS,
      });
      app.addHook('onClose', async () => {
        await delivery.stop();
      });
    },
  };
}

export const adsModule: MockModule = createAdsModule();
