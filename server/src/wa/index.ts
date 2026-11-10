import type { WaSender, WaSessions } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { createInbound } from './inbound.js';
import { createWaSender, createSentIds } from './sender.js';
import { createWaSessions } from './sessions.js';
import type { SocketFactory } from './socket.js';

export { POLITE_TEXT_REQUEST } from './inbound.js';

/** Test seams; production passes none. */
export interface WhatsAppOpts {
  socketFactory?: SocketFactory;
  typingMs?: [number, number];
  maxPerMinute?: number;
  minChatGapMs?: number;
  maxQueue?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  random?: () => number;
}

/**
 * The WhatsApp subsystem LD-10 wires into AppDeps. Sessions and sender share the business socket
 * and the set of ids we sent; nothing else can reach a socket's send path. Inbound goes into
 * conversations (FD-22); the channel registry's WhatsApp provider sends through the sender.
 */
export function createWhatsApp(deps: AppDeps, opts: WhatsAppOpts = {}): { sessions: WaSessions; sender: WaSender } {
  const sentIds = createSentIds();

  let baileys: SocketFactory | undefined;
  // Loaded on first use so tests and tools that never link a phone do not pull in Baileys.
  const socketFactory: SocketFactory =
    opts.socketFactory ??
    (async (args) => {
      if (!baileys) baileys = (await import('./baileys.js')).createBaileysFactory(deps.log);
      return baileys(args);
    });

  const manager = createWaSessions(deps, {
    socketFactory,
    onBusinessMessage: (msg) => inbound.handle(msg),
    ...(opts.reconnectBaseMs !== undefined && { reconnectBaseMs: opts.reconnectBaseMs }),
    ...(opts.reconnectMaxMs !== undefined && { reconnectMaxMs: opts.reconnectMaxMs }),
  });

  const sender = createWaSender(deps, () => manager.status('business'), {
    businessSocket: () => manager.businessSocket(),
    sentIds,
    ...(opts.typingMs && { typingMs: opts.typingMs }),
    ...(opts.maxPerMinute !== undefined && { maxPerMinute: opts.maxPerMinute }),
    ...(opts.minChatGapMs !== undefined && { minChatGapMs: opts.minChatGapMs }),
    ...(opts.maxQueue !== undefined && { maxQueue: opts.maxQueue }),
    ...(opts.random && { random: opts.random }),
  });

  const inbound = createInbound(deps, { sentIds, ownNumber: () => manager.status('business').linked_number });

  const sessions: WaSessions = {
    link: manager.link,
    qr: manager.qr,
    status: manager.status,
    unlink: manager.unlink,
    restoreAll: manager.restoreAll,
    async stopAll() {
      // Inbound takes nothing more and its chats settle while the socket is still open, so a text request in flight
      // ends as sent or failed rather than with the database gone (shutdown's drain comes after this).
      const settled = inbound.stop();
      sender.stop();
      await settled;
      await manager.stopAll();
    },
  };
  return { sessions, sender: { status: sender.status, isOnWhatsApp: sender.isOnWhatsApp, sendToLead: sender.sendToLead, sendToNumber: sender.sendToNumber } };
}
