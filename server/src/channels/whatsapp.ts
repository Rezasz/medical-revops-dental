// The WhatsApp channel provider (spec §6.3): the business session behind the one provider interface. Only the send gate
// calls `send`, which goes through the WhatsApp sender's sendToNumber (its queue, typing, rate limits and the ids of the
// app's own sends, so their echo is not taken for the business phone). Its address is the business number. The channel
// registry offers it only while its integration is enabled and the business session is linked.

import type { AppDeps } from '../deps.js';
import { ChannelError, type ChannelProvider } from './types.js';

/** Reads the sender from deps at send time, so it is the one main.ts wired, not the stub it replaced. */
export function createWhatsAppProvider(deps: Pick<AppDeps, 'env' | 'waSender'>, integrationId: number): ChannelProvider {
  return {
    channel: 'whatsapp',
    integrationId,
    from: deps.env.WA_BUSINESS_NUMBER,
    async send(to, content) {
      const res = await deps.waSender.sendToNumber(to, content.body);
      // Not linked, a full queue or a failed send: the gate records the message as failed.
      if (!res.ok) throw new ChannelError('unavailable');
      return { provider_message_id: res.wa_message_id };
    },
  };
}
