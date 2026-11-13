import { EmailSendRequest, SmsSendRequest } from '../../integrations/contracts/mockProvider.js';
import type { MockModule } from '../app.js';
import { bearerGuard } from '../mcp.js';
import { registerEmailApi, simulateInboundEmail } from './email.js';
import { MESSAGING_RETRY_DELAYS_MS, refuse, startDelivery, type MessagingChannel } from './outbox.js';
import { registerSmsApi, simulateInboundSms } from './sms.js';

export { simulateInboundEmail, simulateInboundSms };
export { MESSAGING_RETRY_DELAYS_MS, listMockMessages, listOutbox, type MockMessage, type OutboxEntry } from './outbox.js';

const SimulateSms = SmsSendRequest.pick({ from: true, to: true, body: true });
const SimulateEmail = EmailSendRequest.pick({ from: true, to: true, subject: true, text: true, in_reply_to: true });

const WEBHOOK_SECRETS: Record<MessagingChannel, string> = { sms: 'MOCK_SMS_WEBHOOK_SECRET', email: 'MOCK_EMAIL_WEBHOOK_SECRET' };

/**
 * The mock SMS and email providers (spec 6.2, 6.3): send APIs behind API keys, an account check, simulator endpoints
 * behind the admin token, and a delivery step that posts inbound messages and statuses to the app, signed.
 * `retryDelaysMs` and `pollMs` exist so a test need not wait seconds for a retry.
 */
export function createMessagingModule(opts: { retryDelaysMs?: readonly number[]; pollMs?: number } = {}): MockModule {
  return {
    name: 'messaging',
    secrets: ['MOCK_SMS_API_KEY', 'MOCK_SMS_WEBHOOK_SECRET', 'MOCK_EMAIL_API_KEY', 'MOCK_EMAIL_WEBHOOK_SECRET'],
    register(app, ctx) {
      const delivery = startDelivery(ctx, {
        channels: ['sms', 'email'],
        retryDelaysMs: opts.retryDelaysMs ?? MESSAGING_RETRY_DELAYS_MS,
        pollMs: opts.pollMs ?? 100,
        webhookSecret: (channel) => ctx.secret(WEBHOOK_SECRETS[channel]),
      });
      app.addHook('onClose', async () => {
        await delivery.stop();
      });

      registerSmsApi(app, ctx, delivery.kick);
      registerEmailApi(app, ctx, delivery.kick);

      // The simulator's way in for app tests and scripted demos; the core guard covers /admin/clock and /admin/reset only.
      void app.register(async (admin) => {
        admin.addHook('onRequest', bearerGuard(ctx.env.MOCKS_ADMIN_TOKEN));
        admin.post('/admin/messaging/sms', async (req, reply) => {
          const parsed = SimulateSms.safeParse(req.body);
          if (!parsed.success) return refuse(reply, parsed.error);
          const result = simulateInboundSms(ctx, parsed.data);
          delivery.kick();
          return result;
        });
        admin.post('/admin/messaging/email', async (req, reply) => {
          const parsed = SimulateEmail.safeParse(req.body);
          if (!parsed.success) return refuse(reply, parsed.error);
          const result = simulateInboundEmail(ctx, parsed.data);
          delivery.kick();
          return result;
        });
      });
    },
  };
}

export const messagingModule: MockModule = createMessagingModule();
