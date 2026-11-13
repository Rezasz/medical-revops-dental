import type { MockModule } from '../app.js';
import { MESSAGING_RETRY_DELAYS_MS, startDelivery } from '../messaging/outbox.js';
import { registerVoiceAdmin } from './admin.js';
import { registerVoiceApi } from './api.js';
import { advanceCalls, saveTimings, timingsOf, type VoiceTimings } from './calls.js';

export type { VoiceTimings };
export { listVoiceOutbox, type VoiceOutboxEntry } from '../messaging/outbox.js';

/**
 * The mock voice provider (spec 6.2, 6.10): the provider's API behind its key, the admin paths behind the admin token,
 * and two jobs on one poll: running each call's due timed step, and posting its events to the app, signed with the voice
 * secret. Everything else about a call lives in the store (see `calls.ts`), so the simulator can drive it.
 * The timings and `retryDelaysMs` are options so a test need not wait seconds.
 */
export function createVoiceModule(opts: Partial<VoiceTimings> & { retryDelaysMs?: readonly number[] } = {}): MockModule {
  const { retryDelaysMs, ...overrides } = opts;
  return {
    name: 'voice',
    secrets: ['MOCK_VOICE_API_KEY', 'MOCK_VOICE_WEBHOOK_SECRET'],
    // Run after every reset, which cleared the store: the simulator reads the timings from there.
    seed(ctx) {
      saveTimings(ctx, overrides);
    },
    register(app, ctx) {
      saveTimings(ctx, overrides);
      const { pollMs } = timingsOf(ctx);
      const delivery = startDelivery(ctx, {
        channels: ['voice'],
        retryDelaysMs: retryDelaysMs ?? MESSAGING_RETRY_DELAYS_MS,
        pollMs,
        webhookSecret: () => ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'),
      });
      const timer = setInterval(() => {
        try {
          advanceCalls(ctx);
        } catch (err) {
          ctx.log.error({ errClass: err instanceof Error ? err.constructor.name : typeof err }, 'call poll failed');
        }
        // Posts what the step just queued without waiting for the delivery loop's own tick.
        delivery.kick();
      }, pollMs);
      timer.unref();
      app.addHook('onClose', async () => {
        clearInterval(timer);
        await delivery.stop();
      });

      registerVoiceApi(app, ctx, delivery.kick);
      registerVoiceAdmin(app, ctx, delivery.kick);
    },
  };
}

export const voiceModule: MockModule = createVoiceModule();
