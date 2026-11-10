import { randomBytes } from 'node:crypto';
import type { SendResult, WaSender } from '../contracts.js';
import { getLead, insertMessage, setAttention } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { anyPhone } from '../lib/phone.js';
import type { WaSocket } from './socket.js';
import { realNowMs } from '../lib/clock.js';

/** Ids of messages this app sent, so the fromMe echo is not mistaken for the admin typing. */
export interface SentIds {
  add(id: string): void;
  has(id: string): boolean;
  delete(id: string): void;
}

export function createSentIds(max = 5_000): SentIds {
  const ids = new Set<string>();
  return {
    add(id) {
      ids.add(id);
      if (ids.size > max) ids.delete(ids.values().next().value as string);
    },
    has: (id) => ids.has(id),
    delete: (id) => void ids.delete(id),
  };
}

export interface WaSenderOpts {
  /** The connected business socket, or null. Agent sockets are never reachable from here. */
  businessSocket(): WaSocket | null;
  sentIds: SentIds;
  /** Typing time before each message, uniform in [min, max] ms. */
  typingMs?: [number, number];
  maxPerMinute?: number;
  minChatGapMs?: number;
  /** Queued sends beyond this fail with rate_limited instead of waiting for ever. */
  maxQueue?: number;
  random?: () => number;
}

export interface InternalSender extends WaSender {
  /** Rejects everything still queued (shutdown). */
  stop(): void;
}

const MINUTE_MS = 60_000;

export function createWaSender(deps: AppDeps, status: WaSender['status'], opts: WaSenderOpts): InternalSender {
  const [typingMin, typingMax] = opts.typingMs ?? [1_000, 3_000];
  const maxPerMinute = opts.maxPerMinute ?? 20;
  const minChatGapMs = opts.minChatGapMs ?? 3_000;
  // 100 queued messages is 5 minutes of backlog at 20/min: anything older is stale for a lead.
  const maxQueue = opts.maxQueue ?? 100;
  const random = opts.random ?? Math.random;

  const sentAt: number[] = [];
  const lastToChat = new Map<string, number>();
  let tail: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let stopped = false;

  const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

  /** Milliseconds until a send to this chat respects both limits (0 = now). */
  function waitFor(phone: string, now: number): number {
    while (sentAt.length > 0 && now - (sentAt[0] as number) >= MINUTE_MS) sentAt.shift();
    const global = sentAt.length >= maxPerMinute ? MINUTE_MS - (now - (sentAt[sentAt.length - maxPerMinute] as number)) : 0;
    const last = lastToChat.get(phone);
    const chat = last === undefined ? 0 : minChatGapMs - (now - last);
    return Math.max(global, chat, 0);
  }

  /** One send at a time, in order: the limits are only sound if nothing else can slip in between. */
  async function deliver(phone: string, text: string): Promise<SendResult> {
    for (let wait = waitFor(phone, realNowMs()); wait > 0; wait = waitFor(phone, realNowMs())) {
      await sleep(wait);
      if (stopped) return { ok: false, error: 'send_failed' };
    }
    const socket = opts.businessSocket();
    if (!socket) return { ok: false, error: 'not_linked' };
    const id = `LD${randomBytes(10).toString('hex').toUpperCase()}`;
    // Registered before the send: Baileys emits our own message to listeners before sendMessage resolves.
    opts.sentIds.add(id);
    try {
      await socket.sendTyping(phone);
      await sleep(typingMin + random() * (typingMax - typingMin));
      if (stopped) throw new Error('stopped');
      const at = realNowMs();
      await socket.sendText(phone, text, id);
      sentAt.push(at);
      lastToChat.set(phone, at);
      if (lastToChat.size > 10_000) lastToChat.delete(lastToChat.keys().next().value as string);
      return { ok: true, wa_message_id: id };
    } catch (err) {
      // The id stays: a send that throws (a timeout) may still have reached WhatsApp, and its echo must then be known
      // as ours, not read as someone typing on the business phone (which pauses the assistant).
      deps.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'whatsapp send failed');
      return { ok: false, error: 'send_failed' };
    }
  }

  function enqueue(phone: string, text: string): Promise<SendResult> {
    if (stopped) return Promise.resolve({ ok: false, error: 'send_failed' });
    if (queued >= maxQueue) return Promise.resolve({ ok: false, error: 'rate_limited' });
    queued += 1;
    const job = tail.then(() => deliver(phone, text)).finally(() => {
      queued -= 1;
    });
    tail = job.catch(() => {});
    return job;
  }

  function hasEarlierOut(phone: string): boolean {
    return (
      deps.db
        .prepare(
          `SELECT 1 FROM messages m JOIN leads l ON l.id = m.lead_id
           WHERE l.phone = ? AND m.direction = 'out' AND m.agent_id IS NULL LIMIT 1`,
        )
        .get(phone) !== undefined
    );
  }

  const sender: InternalSender = {
    status,

    async isOnWhatsApp(phone) {
      const socket = opts.businessSocket();
      if (!socket) throw new Error('not_linked');
      return socket.isOnWhatsApp(phone);
    },

    async sendToLead(leadId, text, author) {
      if (!opts.businessSocket()) return { ok: false, error: 'not_linked' };
      const lead = getLead(deps.db, leadId);
      // A demo lead's number is made up: nothing ever goes to it.
      if (!lead || lead.demo) return { ok: false, error: 'send_failed' };
      if (!hasEarlierOut(lead.phone)) {
        let onWa: boolean;
        try {
          onWa = await sender.isOnWhatsApp(lead.phone);
        } catch {
          return { ok: false, error: 'send_failed' };
        }
        if (!onWa) {
          setAttention(deps.db, leadId, 'not_on_whatsapp: this number is not registered on WhatsApp');
          return { ok: false, error: 'not_on_whatsapp' };
        }
      }
      const res = await enqueue(lead.phone, text);
      if (res.ok) insertMessage(deps.db, { lead_id: leadId, direction: 'out', author, text, wa_message_id: res.wa_message_id });
      return res;
    },

    async sendToNumber(phone, text) {
      if (!opts.businessSocket()) return { ok: false, error: 'not_linked' };
      const e164 = anyPhone(phone);
      if (!e164) return { ok: false, error: 'send_failed' };
      return enqueue(e164, text);
    },

    stop() {
      stopped = true;
    },
  };
  return sender;
}
