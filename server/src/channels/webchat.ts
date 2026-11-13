// The website's chat channel (FD-67, D4). Sending is local: the message is already the thread's row (the gate wrote it
// before calling send), and the widget reads it by polling GET /api/public/chat/messages. So send only gives the row a
// provider id and stores nothing; every outbound webchat message still goes through FD-16's gate like any other.

import { randomUUID } from 'node:crypto';
import type { ChannelProvider } from './types.js';

/** The practice's side of a website chat: there is no number or address to send from. */
export const WEBCHAT_FROM = 'site';

export function createWebchatProvider(i: { integrationId: number }): ChannelProvider {
  return {
    channel: 'webchat',
    integrationId: i.integrationId,
    from: WEBCHAT_FROM,
    send: async () => ({ provider_message_id: `wc:${randomUUID()}` }),
  };
}
