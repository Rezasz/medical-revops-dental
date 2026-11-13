import type { FastifyInstance, FastifyReply } from 'fastify';
import { SimulatedAdLead, simAdsView, storeAdLead, UnknownCampaignError } from '../ads/module.js';
import type { MockContext } from '../app.js';
import { bearerGuard, MockToolError } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { ADS_PAGE } from './adsPage.js';

// The Ad lead tab and the routes behind it (FD-73). The page carries no secret; everything under /sim/api/ads needs the
// simulator token. A lead sent here is what an ad platform's lead form would collect: the ads module stores it and its
// poll delivers the signed `ad.lead` event to the app. Nothing here reads the store at registration, because the
// simulator is also loaded without the ads module. This file never imports routes.ts, so it keeps its own copy of the
// page headers.

const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
const RECENT_LEADS = 20;

function sendPage(reply: FastifyReply, html: string): FastifyReply {
  return reply
    .header('content-security-policy', CONTENT_SECURITY_POLICY)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(html);
}

/** The simulator's answer to a refused lead: a code only, never what was sent. */
function refusal(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof UnknownCampaignError) return reply.code(404).send({ error: 'not_found' });
  if (err instanceof MockToolError) return reply.code(503).send({ error: 'unavailable' });
  throw err;
}

export function registerSimAds(app: FastifyInstance, ctx: MockContext): void {
  app.get('/sim/ads', async (_req, reply) => sendPage(reply, ADS_PAGE));

  void app.register(
    async (api) => {
      api.addHook('onRequest', bearerGuard(ctx.secret('MOCKS_SIMULATOR_TOKEN')));

      api.get('/', async (_req, reply) => {
        try {
          return simAdsView(ctx, RECENT_LEADS);
        } catch (err) {
          return refusal(reply, err);
        }
      });

      api.post('/lead', async (req, reply) => {
        const body = SimulatedAdLead.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          return reply.code(201).send({ id: storeAdLead(ctx, body.data).id });
        } catch (err) {
          return refusal(reply, err);
        }
      });
    },
    { prefix: '/sim/api/ads' },
  );
}
