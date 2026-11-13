import { randomBytes } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook, type MockWebhookEvent } from '../../integrations/contracts/mockProvider.js';
import type { AdLeadEvent } from '../../integrations/contracts/ads.js';
import type { MockVoiceEvent } from '../../integrations/contracts/mockVoice.js';
import type { ReviewsWebhookEvent } from '../../integrations/contracts/reviews.js';
import type { SocialWebhookEvent } from '../../integrations/contracts/social.js';
import { realNowMs } from '../../lib/clock.js';
import type { MockContext } from '../app.js';

export type MessagingChannel = 'sms' | 'email';
/** The channels the outbox carries: the messaging ones, the voice provider's call events, the review platforms' (FD-70), the social networks' (FD-77) and the ad platforms' leads (FD-73). */
export type OutboxChannel = MessagingChannel | 'voice' | 'reviews' | 'social' | 'ads';

export const MESSAGE_KIND = 'messaging.message';
export const OUTBOX_KIND = 'messaging.outbox';
const SEQ_KIND = 'messaging.seq';

/** One message the mock provider has seen, in either direction, as the simulator page lists it. */
export interface MockMessage {
  id: string;
  channel: MessagingChannel;
  direction: 'outbound' | 'inbound';
  from: string;
  to: string;
  /** Email only. */
  subject: string | null;
  /** The SMS text, or the email's plain text. */
  body: string;
  /** Email only: the RFC 5322 Message-ID. */
  message_id: string | null;
  in_reply_to: string | null;
  client_ref: string | null;
  /** Outbound: where the provider took it (`failed` and `bounced` for the special addresses). Inbound: `received`. */
  status: string;
  at: string;
  /** Orders messages: newer is higher. */
  seq: number;
}

export type EventInput = MockWebhookEvent extends infer E ? (E extends unknown ? Omit<E, 'event_id'> : never) : never;

export type VoiceEventInput = MockVoiceEvent extends infer E ? (E extends unknown ? Omit<E, 'event_id'> : never) : never;

export type ReviewsEventInput = Omit<ReviewsWebhookEvent, 'event_id'>;

export type SocialEventInput = Omit<SocialWebhookEvent, 'event_id'>;

export type AdsEventInput = Omit<AdLeadEvent, 'event_id'>;

/** An event waiting for, or past, its delivery to the app. Messaging entries only: see `VoiceOutboxEntry`. */
export interface OutboxEntry {
  id: string;
  channel: MessagingChannel;
  event: MockWebhookEvent;
  state: 'pending' | 'delivered' | 'dead';
  attempts: number;
  /** Real milliseconds (not the demo clock) before which the next attempt waits. */
  next_at_ms: number;
  /** Real milliseconds when it was queued (FD-146). An entry queued before that change has none. */
  queued_at_ms?: number;
  /** The HTTP status of the last attempt; 0 when it never got an answer. */
  last_status: number | null;
}

/** A voice event in the same outbox. Kept apart from `OutboxEntry` so a reader of messaging entries never meets one. */
export interface VoiceOutboxEntry extends Omit<OutboxEntry, 'channel' | 'event'> {
  channel: 'voice';
  event: MockVoiceEvent;
}

/** A review platform's event (FD-70): its own channel, drained by the reviews module with its own secret and path. */
export interface ReviewsOutboxEntry extends Omit<OutboxEntry, 'channel' | 'event'> {
  channel: 'reviews';
  event: ReviewsWebhookEvent;
}

/** A social network's event (FD-77): its own channel, drained by the social module with its own secret and path. */
export interface SocialOutboxEntry extends Omit<OutboxEntry, 'channel' | 'event'> {
  channel: 'social';
  event: SocialWebhookEvent;
}

/** An ad platform's lead (FD-73): its own channel, drained by the ads module with its own secret and path. */
export interface AdsOutboxEntry extends Omit<OutboxEntry, 'channel' | 'event'> {
  channel: 'ads';
  event: AdLeadEvent;
}

type StoredEntry = OutboxEntry | VoiceOutboxEntry | ReviewsOutboxEntry | SocialOutboxEntry | AdsOutboxEntry;

/** The pause before each retry; after the last one fails the event is marked dead. */
export const MESSAGING_RETRY_DELAYS_MS: readonly number[] = [1000, 5000, 30_000, 120_000];

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`;
}

function nextSeq(ctx: MockContext): number {
  const n = (ctx.store.get<{ n: number }>(SEQ_KIND, 'n')?.n ?? 0) + 1;
  ctx.store.put(SEQ_KIND, 'n', { n });
  return n;
}

/** Call inside `ctx.store.transaction`, together with the events that belong to the message. */
export function saveMessage(ctx: MockContext, message: Omit<MockMessage, 'seq'>): void {
  ctx.store.put<MockMessage>(MESSAGE_KIND, message.id, { ...message, seq: nextSeq(ctx) });
}

/** Queues a webhook for delivery. Entries of a channel go out in the order they were queued. */
export function enqueueEvent(ctx: MockContext, channel: MessagingChannel, input: EventInput): void;
export function enqueueEvent(ctx: MockContext, channel: 'voice', input: VoiceEventInput): void;
export function enqueueEvent(ctx: MockContext, channel: 'reviews', input: ReviewsEventInput): void;
export function enqueueEvent(ctx: MockContext, channel: 'social', input: SocialEventInput): void;
export function enqueueEvent(ctx: MockContext, channel: 'ads', input: AdsEventInput): void;
export function enqueueEvent(ctx: MockContext, channel: OutboxChannel, input: EventInput | VoiceEventInput | ReviewsEventInput | SocialEventInput | AdsEventInput): void {
  const seq = nextSeq(ctx);
  const id = `${channel}:${String(seq).padStart(10, '0')}`;
  const event = { ...input, event_id: newId('evt') };
  ctx.store.put<StoredEntry>(OUTBOX_KIND, id, { id, channel, event, state: 'pending', attempts: 0, next_at_ms: 0, last_status: null, queued_at_ms: realNowMs() } as StoredEntry);
}

/** Both directions, newest first. `party` matches either end of the message (an email address ignores case). */
export function listMockMessages(ctx: MockContext, filter: { channel: MessagingChannel; party?: string }): MockMessage[] {
  const party = filter.party?.toLowerCase();
  return ctx.store
    .list<MockMessage>(MESSAGE_KIND)
    .filter((m) => m.channel === filter.channel)
    .filter((m) => party === undefined || m.from.toLowerCase() === party || m.to.toLowerCase() === party)
    .sort((a, b) => b.seq - a.seq);
}

/** Messaging entries only (sms and email): a voice or reviews entry is never in this list. */
export function listOutbox(ctx: MockContext, channel?: MessagingChannel): OutboxEntry[] {
  return ctx.store
    .list<StoredEntry>(OUTBOX_KIND)
    .filter((e): e is OutboxEntry => (e.channel === 'sms' || e.channel === 'email') && (channel === undefined || e.channel === channel));
}

/** The review platforms' events, in the order they were queued. */
export function listReviewsOutbox(ctx: MockContext): ReviewsOutboxEntry[] {
  return ctx.store.list<StoredEntry>(OUTBOX_KIND).filter((e): e is ReviewsOutboxEntry => e.channel === 'reviews');
}

/** The social networks' events, in the order they were queued. */
export function listSocialOutbox(ctx: MockContext): SocialOutboxEntry[] {
  return ctx.store.list<StoredEntry>(OUTBOX_KIND).filter((e): e is SocialOutboxEntry => e.channel === 'social');
}

/** The ad platforms' lead events, in the order they were queued. */
export function listAdsOutbox(ctx: MockContext): AdsOutboxEntry[] {
  return ctx.store.list<StoredEntry>(OUTBOX_KIND).filter((e): e is AdsOutboxEntry => e.channel === 'ads');
}

/** The voice provider's events, in the order they were queued. */
export function listVoiceOutbox(ctx: MockContext): VoiceOutboxEntry[] {
  return ctx.store.list<StoredEntry>(OUTBOX_KIND).filter((e): e is VoiceOutboxEntry => e.channel === 'voice');
}

function listChannel(ctx: MockContext, channel: OutboxChannel): StoredEntry[] {
  return ctx.store.list<StoredEntry>(OUTBOX_KIND).filter((e) => e.channel === channel);
}

/** 400 with the names of the fields that failed, never their values. */
export function refuse(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const fields = [...new Set(error.issues.map((i) => (i.path.length ? String(i.path[0]) : '$')))];
  return reply.code(400).send({ error: 'invalid_request', fields });
}

export interface Delivery {
  /** Tries now instead of waiting for the next poll. */
  kick(): void;
  /** Stops polling, cancels attempts in flight and waits for them. */
  stop(): Promise<void>;
}

const ATTEMPT_TIMEOUT_MS = 5000;

/**
 * Posts queued events of the channels it is given to the app, signed with the channel's webhook secret (each module
 * runs its own loop: messaging drains sms and email, the voice module drains voice). One attempt at a time per channel, in
 * queue order: an event that is being retried holds back the ones behind it on its channel (not the other channel).
 * An event the app never accepts is marked dead after the last retry and stops holding the line up. Reads the
 * webhook base from env on every poll, so a harness can set it after the port is known. With `expireAfterMs`, an event
 * queued longer ago than that in real time (or with no stamp: queued before FD-146) is marked dead before any further
 * attempt, and the line moves on: the outbox lives on disk, so without it an event left pending when the process stops
 * goes out, freshly signed, whenever it starts again.
 */
export function startDelivery<C extends OutboxChannel>(
  ctx: MockContext,
  opts: {
    channels: readonly C[];
    retryDelaysMs: readonly number[];
    pollMs: number;
    webhookSecret(channel: C): string;
    /** the path under the webhook base; default `<channel>/mock` */
    path?(channel: C): string;
    /** real milliseconds after its queueing past which an event is never sent; default never */
    expireAfterMs?: number;
  },
): Delivery {
  const stopper = new AbortController();
  const busy = new Set<C>();
  const running = new Set<Promise<void>>();
  let warnedNoBase = false;

  async function attemptHead(channel: C, base: string): Promise<boolean> {
    const head = listChannel(ctx, channel).find((e) => e.state === 'pending');
    if (!head) return false;
    if (opts.expireAfterMs !== undefined && (head.queued_at_ms === undefined || realNowMs() - head.queued_at_ms > opts.expireAfterMs)) {
      ctx.store.put<StoredEntry>(OUTBOX_KIND, head.id, { ...head, state: 'dead' });
      ctx.log.warn({ outbox: head.id }, 'webhook expired');
      return true;
    }
    if (realNowMs() < head.next_at_ms) return false;

    const rawBody = JSON.stringify(head.event);
    const stamp = realNowMs();
    let status = 0;
    try {
      const res = await fetch(`${base.replace(/\/+$/, '')}/${opts.path ? opts.path(channel) : `${channel}/mock`}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/json',
          [MOCK_TIMESTAMP_HEADER]: String(stamp),
          [MOCK_SIGNATURE_HEADER]: signMockWebhook(opts.webhookSecret(channel), stamp, rawBody),
        },
        body: rawBody,
        signal: AbortSignal.any([stopper.signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
      });
      status = res.status;
      await res.body?.cancel();
    } catch (err) {
      // Class name only: the message of a network error can carry the URL.
      ctx.log.debug({ outbox: head.id, errClass: err instanceof Error ? err.constructor.name : typeof err }, 'webhook attempt failed');
    }
    if (stopper.signal.aborted) return false;

    // A reset while the attempt was in the air removes or replaces the row; then there is nothing to update.
    const current = ctx.store.get<StoredEntry>(OUTBOX_KIND, head.id);
    if (!current || current.state !== 'pending' || current.event.event_id !== head.event.event_id) return false;

    const attempts = current.attempts + 1;
    if (status >= 200 && status < 300) {
      ctx.store.put<StoredEntry>(OUTBOX_KIND, head.id, { ...current, attempts, state: 'delivered', last_status: status });
      ctx.log.debug({ outbox: head.id, attempts, status }, 'webhook delivered');
      return true;
    }
    const delay = opts.retryDelaysMs[attempts - 1];
    if (delay === undefined) {
      ctx.store.put<StoredEntry>(OUTBOX_KIND, head.id, { ...current, attempts, state: 'dead', last_status: status });
      ctx.log.warn({ outbox: head.id, attempts, status }, 'webhook marked dead');
    } else {
      ctx.store.put<StoredEntry>(OUTBOX_KIND, head.id, { ...current, attempts, next_at_ms: realNowMs() + delay, last_status: status });
      ctx.log.debug({ outbox: head.id, attempts, status, retryInMs: delay }, 'webhook will be retried');
    }
    // A dead event no longer holds the line up, so the next one may go at once; a retry waits for its time.
    return delay === undefined;
  }

  async function drain(channel: C, base: string): Promise<void> {
    try {
      while (!stopper.signal.aborted && (await attemptHead(channel, base))) {
        // The attempt moved the queue on; look at the next event now.
      }
    } catch (err) {
      ctx.log.error({ channel, errClass: err instanceof Error ? err.constructor.name : typeof err }, 'webhook delivery failed');
    }
  }

  function poll(): void {
    if (stopper.signal.aborted) return;
    const base = ctx.env.MOCKS_APP_WEBHOOK_BASE;
    if (!base) {
      if (!warnedNoBase) ctx.log.info('MOCKS_APP_WEBHOOK_BASE is not set; webhooks wait in the outbox');
      warnedNoBase = true;
      return;
    }
    for (const channel of opts.channels) {
      if (busy.has(channel)) continue;
      busy.add(channel);
      const job = drain(channel, base).finally(() => {
        busy.delete(channel);
        running.delete(job);
      });
      running.add(job);
    }
  }

  const timer = setInterval(poll, opts.pollMs);
  timer.unref();
  return {
    kick: poll,
    async stop() {
      clearInterval(timer);
      stopper.abort();
      await Promise.allSettled([...running]);
    },
  };
}
