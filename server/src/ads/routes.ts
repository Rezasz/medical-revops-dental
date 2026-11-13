// The Paid ads API (FD-73, spec §6.9). The overview: any signed-in user. Create and switch: admins. A new campaign
// lands on a published page of our own site with our own code in `utm_campaign`; the platform gets the campaign and
// nothing else. Both writes carry an idempotency key and are audited with the campaign as target and only the
// platform or the status as detail. Error bodies carry codes; logs carry ids and codes, never a campaign's name.

import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { AdCampaignId, AdCampaignStatus, AdPlatform, AdType, type AdCampaign } from '../integrations/contracts/ads.js';
import { now as clockNow } from '../lib/clock.js';
import { siteOrigin } from '../site/host.js';
import { pageByPath } from '../site/store.js';
import { bookedByCampaign } from './attribution.js';
import { adsOverview, cachedSpend, campaignRow, clearAdsCache, isAllowedMonth, monthWindow, practiceMonth } from './overview.js';

const WRITE_TIMEOUT_MS = 10_000;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

const overviewQuery = z.strictObject({ month: z.string().optional(), platform: AdPlatform.optional() });
const createBody = z.strictObject({
  platform: AdPlatform,
  type: AdType,
  name: z.string().trim().min(3).max(80),
  // $5 to $500 a day
  daily_budget_cents: z.number().int().min(500).max(50_000),
  landing_path: z.string().max(200),
});
const statusBody = z.strictObject({ status: AdCampaignStatus });

/** Our own campaign code: mr_ and 10 base32 characters (50 random bits). */
function newCode(): string {
  return `mr_${[...randomBytes(10)].map((b) => BASE32[b & 31]).join('')}`;
}

function mediumOf(platform: AdPlatform, type: string): 'video' | 'paid_social' | 'cpc' {
  if (type === 'video') return 'video';
  return platform === 'meta' || platform === 'tiktok' ? 'paid_social' : 'cpc';
}

const fieldsOf = (err: z.ZodError): string => [...new Set(err.issues.map((i) => i.path.join('.') || 'body'))].join(', ');

export async function adsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const providerError = (reply: FastifyReply, code: string): FastifyReply => reply.code(502).send({ error: 'provider_error', code });

  /** A written campaign's row: this month's own counts, and the spend the cache holds. */
  const rowOf = (c: AdCampaign) => {
    const now = clockNow();
    const month = practiceMonth(now);
    const win = monthWindow(month, now);
    return campaignRow(c, cachedSpend(db, month, c.id), bookedByCampaign(db, [c], win.from, win.to).get(c.id), true);
  };

  app.get('/api/ads/overview', { preHandler: requireUser }, async (req, reply) => {
    const q = overviewQuery.safeParse(req.query ?? {});
    const now = clockNow();
    if (!q.success || (q.data.month !== undefined && !isAllowedMonth(q.data.month, now))) return sendError(reply, 400, 'invalid_request');
    // A caller that goes away ends the platform call: nobody is left to read the answer.
    const gone = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      return await adsOverview(deps, { month: q.data.month ?? practiceMonth(now), ...(q.data.platform ? { platform: q.data.platform } : {}) }, now, gone.signal);
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  app.post('/api/ads/campaigns', { preHandler: requireAdmin }, async (req, reply) => {
    const body = createBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(reply, 400, 'invalid_request', `invalid: ${fieldsOf(body.error)}`);
    const b = body.data;
    // Only a path, and only one of our own published pages.
    const page = /^\/[A-Za-z0-9/_-]*$/.test(b.landing_path) && !b.landing_path.startsWith('//') ? pageByPath(db, b.landing_path) : null;
    if (!page) return sendError(reply, 400, 'not_published');
    const client = deps.connectors.forRole('ads');
    if (!client) return sendError(reply, 409, 'no_connector');
    const url = new URL(page.path, siteOrigin(deps.env));
    url.searchParams.set('utm_source', b.platform);
    url.searchParams.set('utm_medium', mediumOf(b.platform, b.type));
    url.searchParams.set('utm_campaign', newCode());
    const made = await client.call(
      'create_campaign',
      { platform: b.platform, type: b.type, name: b.name, daily_budget_cents: b.daily_budget_cents, final_url: url.toString(), idempotency_key: `ads:create:${randomUUID()}` },
      AbortSignal.timeout(WRITE_TIMEOUT_MS),
    );
    if (!made.ok) {
      req.log.warn({ route: 'POST /api/ads/campaigns', code: made.code }, 'ads campaign create refused');
      return made.code === 'conflict' ? sendError(reply, 409, 'conflict') : providerError(reply, made.code);
    }
    const campaign = made.value.campaign;
    clearAdsCache(db);
    recordAudit(db, { actor: auditActorOf(req.user), action: 'ads.campaign_create', target: { kind: 'ad_campaign', id: campaign.id }, detail: { platform: campaign.platform } });
    req.log.info({ campaign_id: campaign.id, platform: campaign.platform }, 'ads campaign created');
    return { campaign: rowOf(campaign) };
  });

  app.post<{ Params: { id: string } }>('/api/ads/campaigns/:id/status', { preHandler: requireAdmin }, async (req, reply) => {
    const id = AdCampaignId.safeParse(req.params.id);
    const body = statusBody.safeParse(req.body ?? {});
    if (!id.success || !body.success) return sendError(reply, 400, 'invalid_request');
    const client = deps.connectors.forRole('ads');
    if (!client) return sendError(reply, 409, 'no_connector');
    // A key per request (PM consult 52): a switch is idempotent by nature, and the connector's own retry reuses its key.
    // A key per practice minute would replay an earlier switch to the same status inside that minute instead of applying it.
    const switched = await client.call(
      'set_campaign_status',
      { campaign_id: id.data, status: body.data.status, idempotency_key: `ads:status:${id.data}:${body.data.status}:${randomUUID()}` },
      AbortSignal.timeout(WRITE_TIMEOUT_MS),
    );
    if (!switched.ok) {
      req.log.warn({ route: 'POST /api/ads/campaigns/:id/status', campaign_id: id.data, code: switched.code }, 'ads campaign switch refused');
      return switched.code === 'not_found' ? sendError(reply, 404, 'not_found') : providerError(reply, switched.code);
    }
    const campaign = switched.value.campaign;
    const row = rowOf(campaign);
    clearAdsCache(db);
    recordAudit(db, { actor: auditActorOf(req.user), action: 'ads.campaign_status', target: { kind: 'ad_campaign', id: campaign.id }, detail: { status: body.data.status } });
    req.log.info({ campaign_id: campaign.id, status: campaign.status }, 'ads campaign switched');
    return { campaign: row };
  });
}
