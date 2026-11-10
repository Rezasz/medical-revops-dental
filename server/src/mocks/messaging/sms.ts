import type { FastifyInstance } from 'fastify';
import { SmsSendRequest, type SmsSendResponse } from '../../integrations/contracts/mockProvider.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { enqueueEvent, newId, refuse, saveMessage } from './outbox.js';

/** Numbers ending in this are the carrier's "cannot deliver" case. */
const UNDELIVERABLE_SUFFIX = '0199';

const SimulateSms = SmsSendRequest.pick({ from: true, to: true, body: true });

/**
 * A text from a patient arrives at the practice's number. Only records it and queues the webhook: the messaging
 * module's delivery step (running with its own context) signs and posts it, so a caller needs none of its secrets.
 * The input is held to the send request's rules first and a `ZodError` is thrown before anything is queued: the app
 * refuses an event it cannot parse, and the mock would retry it five times and mark it dead.
 */
export function simulateInboundSms(ctx: MockContext, raw: { from: string; to: string; body: string }): { id: string } {
  const input = SimulateSms.parse(raw);
  const id = newId('sms');
  const at = nowIso();
  ctx.store.transaction(() => {
    saveMessage(ctx, {
      id,
      channel: 'sms',
      direction: 'inbound',
      from: input.from,
      to: input.to,
      subject: null,
      body: input.body,
      message_id: null,
      in_reply_to: null,
      client_ref: null,
      status: 'received',
      at,
    });
    enqueueEvent(ctx, 'sms', { type: 'sms.inbound', id, from: input.from, to: input.to, body: input.body, received_at: at });
  });
  return { id };
}

/** `POST /sms/v1/messages` and `GET /sms/v1/account`, behind the SMS API key. */
export function registerSmsApi(app: FastifyInstance, ctx: MockContext, kick: () => void): void {
  void app.register(async (scope) => {
    scope.addHook('onRequest', bearerGuard(ctx.secret('MOCK_SMS_API_KEY')));

    scope.get('/sms/v1/account', async () => ({ ok: true }));

    scope.post('/sms/v1/messages', async (req, reply) => {
      const parsed = SmsSendRequest.safeParse(req.body);
      if (!parsed.success) return refuse(reply, parsed.error);
      const { from, to, body, client_ref } = parsed.data;
      const id = newId('sms');
      const at = nowIso();
      ctx.store.transaction(() => {
        const undeliverable = to.endsWith(UNDELIVERABLE_SUFFIX);
        saveMessage(ctx, {
          id,
          channel: 'sms',
          direction: 'outbound',
          from,
          to,
          subject: null,
          body,
          message_id: null,
          in_reply_to: null,
          client_ref: client_ref ?? null,
          status: undeliverable ? 'failed' : 'delivered',
          at,
        });
        // A number the carrier rejects never reaches "sent".
        if (undeliverable) {
          enqueueEvent(ctx, 'sms', { type: 'sms.status', id, status: 'failed', error_code: 'undeliverable', at });
        } else {
          enqueueEvent(ctx, 'sms', { type: 'sms.status', id, status: 'sent', error_code: null, at });
          enqueueEvent(ctx, 'sms', { type: 'sms.status', id, status: 'delivered', error_code: null, at });
        }
      });
      kick();
      const response: SmsSendResponse = { id, status: 'queued' };
      return reply.code(202).send(response);
    });
  });
}
