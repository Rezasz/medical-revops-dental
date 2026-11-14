import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BadgeResponse, PushKeyResponse, PushTestResponse } from '../contracts.js';
import { staffIdOf } from '../auth/roles.js';
import { deletePushSubscription, savePushSubscription } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { allowedEndpoint, badgeCount, pushRecipientOf, vapidKeys } from '../push/index.js';

const base64url = z.string().regex(/^[A-Za-z0-9_-]+=*$/, 'must be base64url');

const subscribeBody = z.object({
  endpoint: z.string().max(1000).refine(allowedEndpoint, 'must be a push service URL'),
  keys: z.object({ p256dh: base64url.min(40).max(200), auth: base64url.min(8).max(100) }),
});

const unsubscribeBody = z.object({ endpoint: z.string().max(1000) });

/** Names the fields only: a value that was sent is never echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** Each signed-in user manages notifications for their own devices only; the owner is always the session. */
export async function pushRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const user = { preHandler: requireUser };

  app.get('/api/push/key', user, async (): Promise<PushKeyResponse> => ({ public_key: vapidKeys(deps.db).publicKey }));

  app.post('/api/push/subscribe', { ...user, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = subscribeBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    savePushSubscription(deps.db, pushRecipientOf(req.user!), { endpoint: body.data.endpoint, ...body.data.keys });
    return { ok: true as const };
  });

  app.post('/api/push/unsubscribe', user, async (req, reply) => {
    const body = unsubscribeBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    deletePushSubscription(deps.db, pushRecipientOf(req.user!), body.data.endpoint);
    return { ok: true as const };
  });

  app.post('/api/push/test', { ...user, config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req): Promise<PushTestResponse> => {
    const sent = await deps.notifier.notify(pushRecipientOf(req.user!), {
      title: 'Medical RevOps',
      body: 'Notifications are on for this device.',
      url: '/',
      tag: 'test',
    });
    return { sent };
  });

  app.get('/api/badge', user, async (req): Promise<BadgeResponse> => ({ count: badgeCount(deps.db, staffIdOf(req.user)) }));
}
