import type { FastifyInstance, FastifyReply } from 'fastify';
import type { MockContext } from '../app.js';
import { bearerGuard, MockToolError } from '../mcp.js';
import { refuse } from '../messaging/outbox.js';
import { NoSuchPostError, NotConnectedError, SimulatedComment, SimulatedMessage, simulateComment, simulateMessage, simSocialView } from '../social/module.js';
import { SOCIAL_PAGE } from './socialPage.js';

// The Social tab and the routes behind it (FD-77). The page carries no secret; everything under /sim/api/social needs
// the simulator token. The routes call the social networks' own functions in this process; the social module's poll
// delivers the webhook. Nothing here reads the store at registration, because the simulator is also loaded without
// the social module. This file never imports routes.ts, so it keeps its own copy of the page headers.

const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
const RECENT_POSTS = 10;

function sendPage(reply: FastifyReply, html: string): FastifyReply {
  return reply
    .header('content-security-policy', CONTENT_SECURITY_POLICY)
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8')
    .send(html);
}

/** The simulator's answer to a refused write: a code only, never what was sent. */
function refusal(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof NotConnectedError) return reply.code(409).send({ error: 'not_connected' });
  if (err instanceof NoSuchPostError) return reply.code(404).send({ error: 'not_found' });
  if (err instanceof MockToolError) return reply.code(503).send({ error: 'unavailable' });
  throw err;
}

export function registerSimSocial(app: FastifyInstance, ctx: MockContext): void {
  app.get('/sim/social', async (_req, reply) => sendPage(reply, SOCIAL_PAGE));

  void app.register(
    async (api) => {
      api.addHook('onRequest', bearerGuard(ctx.secret('MOCKS_SIMULATOR_TOKEN')));

      api.get('/', async (_req, reply) => {
        try {
          return simSocialView(ctx, RECENT_POSTS);
        } catch (err) {
          return refusal(reply, err);
        }
      });

      api.post('/comments', async (req, reply) => {
        const body = SimulatedComment.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          return reply.code(201).send({ id: simulateComment(ctx, body.data).id });
        } catch (err) {
          return refusal(reply, err);
        }
      });

      api.post('/messages', async (req, reply) => {
        const body = SimulatedMessage.safeParse(req.body);
        if (!body.success) return refuse(reply, body.error);
        try {
          return reply.code(201).send({ id: simulateMessage(ctx, body.data).id });
        } catch (err) {
          return refusal(reply, err);
        }
      });
    },
    { prefix: '/sim/api/social' },
  );
}
