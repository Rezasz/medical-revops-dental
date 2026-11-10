import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { EmailSendRequest, type EmailSendResponse } from '../../integrations/contracts/mockProvider.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { enqueueEvent, newId, refuse, saveMessage } from './outbox.js';

/** Addresses at this domain are accepted by the provider and then bounce. */
const BOUNCE_DOMAIN = '@bounce.example.com';

const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1);

const messageIdFor = (address: string): string => `<${randomBytes(12).toString('hex')}@${domainOf(address)}>`;

const SimulateEmail = EmailSendRequest.pick({ from: true, to: true, subject: true, text: true, in_reply_to: true });

/**
 * A patient's email arrives at the practice's address. Only records it and queues the webhook; the input is checked
 * first and a `ZodError` is thrown before anything is queued (see `simulateInboundSms`).
 */
export function simulateInboundEmail(
  ctx: MockContext,
  raw: { from: string; to: string; subject: string; text: string; in_reply_to?: string },
): { id: string; message_id: string } {
  const input = SimulateEmail.parse(raw);
  const id = newId('eml');
  const message_id = messageIdFor(input.from);
  const at = nowIso();
  ctx.store.transaction(() => {
    saveMessage(ctx, {
      id,
      channel: 'email',
      direction: 'inbound',
      from: input.from,
      to: input.to,
      subject: input.subject,
      body: input.text,
      message_id,
      in_reply_to: input.in_reply_to ?? null,
      client_ref: null,
      status: 'received',
      at,
    });
    enqueueEvent(ctx, 'email', {
      type: 'email.inbound',
      id,
      message_id,
      in_reply_to: input.in_reply_to ?? null,
      from: input.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      received_at: at,
    });
  });
  return { id, message_id };
}

/** `POST /email/v1/messages` and `GET /email/v1/account`, behind the email API key. */
export function registerEmailApi(app: FastifyInstance, ctx: MockContext, kick: () => void): void {
  void app.register(async (scope) => {
    scope.addHook('onRequest', bearerGuard(ctx.secret('MOCK_EMAIL_API_KEY')));

    scope.get('/email/v1/account', async () => ({ ok: true }));

    scope.post('/email/v1/messages', async (req, reply) => {
      const parsed = EmailSendRequest.safeParse(req.body);
      if (!parsed.success) return refuse(reply, parsed.error);
      const { from, to, subject, text, in_reply_to, client_ref } = parsed.data;
      const id = newId('eml');
      const message_id = messageIdFor(from);
      const at = nowIso();
      const bounces = to.toLowerCase().endsWith(BOUNCE_DOMAIN);
      ctx.store.transaction(() => {
        saveMessage(ctx, {
          id,
          channel: 'email',
          direction: 'outbound',
          from,
          to,
          subject,
          body: text,
          message_id,
          in_reply_to: in_reply_to ?? null,
          client_ref: client_ref ?? null,
          status: bounces ? 'bounced' : 'delivered',
          at,
        });
        enqueueEvent(ctx, 'email', { type: 'email.status', id, status: 'sent', at });
        enqueueEvent(ctx, 'email', { type: 'email.status', id, status: bounces ? 'bounced' : 'delivered', at });
      });
      kick();
      const response: EmailSendResponse = { id, message_id };
      return reply.code(202).send(response);
    });
  });
}
