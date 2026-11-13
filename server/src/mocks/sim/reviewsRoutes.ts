import type { FastifyInstance, FastifyReply } from 'fastify';
import type { MockContext } from '../app.js';
import { bearerGuard, MockToolError } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { listMockPlatforms, NotConnectedError, recentReviews, SimulatedReview, simulateReview } from '../reviews/module.js';
import { REVIEWS_PAGE } from './reviewsPage.js';

// The Reviews tab and the routes behind it (FD-70). The page carries no secret; everything under /sim/api/reviews needs
// the simulator token. The routes call the review platforms' own functions in this process; the reviews module's poll
// delivers the webhook. Nothing here reads the store at registration, because the simulator is also loaded without
// the reviews module. This file never imports routes.ts, so it keeps its own copy of the page headers.

const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
const RECENT = 30;

function sendPage(reply: FastifyReply, html: string): FastifyReply {
  return reply
    .header('content-security-policy', CONTENT_SECURITY_POLICY)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(html);
}

export function registerSimReviews(app: FastifyInstance, ctx: MockContext): void {
  app.get('/sim/reviews', async (_req, reply) => sendPage(reply, REVIEWS_PAGE));

  void app.register(
    async (api) => {
      api.addHook('onRequest', bearerGuard(ctx.secret('MOCKS_SIMULATOR_TOKEN')));

      api.get('/', async (_req, reply) => {
        try {
          const platforms = listMockPlatforms(ctx)
            .filter((p) => p.connected)
            .map((p) => ({ key: p.key, name: p.name }));
          return { platforms, reviews: recentReviews(ctx, RECENT) };
        } catch (err) {
          if (err instanceof MockToolError) return reply.code(503).send({ error: 'unavailable' });
          throw err;
        }
      });

      api.post('/', async (req, reply) => {
        const body = SimulatedReview.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          const review = simulateReview(ctx, body.data);
          return reply.code(201).send({ id: review.id });
        } catch (err) {
          if (err instanceof NotConnectedError) return reply.code(409).send({ error: 'not_connected' });
          if (err instanceof MockToolError) return reply.code(503).send({ error: 'unavailable' });
          throw err;
        }
      });
    },
    { prefix: '/sim/api/reviews' },
  );
}
