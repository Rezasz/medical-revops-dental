// The mock providers' signed webhooks (spec §6.3): POST /webhooks/sms/mock and /webhooks/email/mock. Outside /api:
// no session, no Origin check, no password hold; the HMAC over the timestamp and the raw body is their only
// authentication. In order: a channel must be enabled for the path (404), the signature must verify over the bytes as
// received (401, one body for every reason), the body must be a mock event of the path's channel (400, field paths
// only), an event id already seen is answered and skipped; then an inbound message is normalised and recorded, a
// status moves the outbound message's delivery forward (409, so the provider retries, while its message may not be
// stored yet). Logs carry ids and outcomes: never the body, a subject, an
// address, the signature or a secret.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MOCK_WEBHOOK_PATHS, type InboundDropReason, type WebhookAnswer } from '../contracts.js';
import { findOutboundByProviderId, setDelivery } from '../conversations/core.js';
import { ConversationError } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, MockWebhookEvent, verifyMockWebhook } from '../integrations/contracts/mockProvider.js';
import { realNowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { handleInbound, INBOUND_HANDLERS } from './inbound.js';
import type { ChannelProvider, NormalizedInbound } from './types.js';

export const WEBHOOK_BODY_LIMIT = 256 * 1024;
export const RATE_LIMIT = { max: 600, timeWindow: '1 minute' };
/** verifyMockWebhook's window; an event id is remembered for it plus a minute, so no signed replay outlives its memory. */
export const SIGNATURE_TOLERANCE_MS = 300_000;
const SEEN_FOR_MS = SIGNATURE_TOLERANCE_MS + 60_000;
const SEEN_MAX = 10_000;
/**
 * A status about a message not stored yet is answered 409 for this long of real time from the webhook's first sighting
 * of the event: the send gate stores the provider id just after the provider accepts the message, so a status can
 * overtake it, and the provider retries a non-2xx. Past the window it is about a message the app never sent. The
 * event's `at` is not read: the provider stamps it in practice time, which a demo offset moves.
 */
export const STATUS_RETRY_WINDOW_MS = 30_000;
/** A first sighting is kept for the window plus a minute, at most SEEN_MAX of them, the oldest dropped first. */
const SIGHTING_FOR_MS = STATUS_RETRY_WINDOW_MS + 60_000;

type WebhookChannel = 'sms' | 'email';
type Event = MockWebhookEvent;
type InboundEvent = Extract<Event, { type: 'sms.inbound' | 'email.inbound' }>;
type StatusEvent = Extract<Event, { type: 'sms.status' | 'email.status' }>;

/**
 * Event ids already handled, on real time (a demo-time jump must not expire or extend them): kept for SEEN_FOR_MS,
 * at most SEEN_MAX, the oldest dropped first. In memory only; after a restart the database's unique provider ids
 * and forward-only delivery keep a replay from writing anything.
 */
export function seenEvents(): { has(id: string): boolean; add(id: string): void } {
  const until = new Map<string, number>(); // insertion order is expiry order
  return {
    has(id) {
      const expires = until.get(id);
      return expires !== undefined && expires > realNowMs();
    },
    add(id) {
      const now = realNowMs();
      until.delete(id);
      until.set(id, now + SEEN_FOR_MS);
      for (const [old, expires] of until) {
        if (until.size <= SEEN_MAX && expires > now) break;
        until.delete(old);
      }
    },
  };
}

/** When each status about a message not stored yet was first answered 409, on real time, by event key. */
export function firstSightings(): { of(key: string): number; forget(key: string): void } {
  const firstAt = new Map<string, number>(); // insertion order is age order
  return {
    of(key) {
      const now = realNowMs();
      for (const [old, at] of firstAt) {
        if (now - at <= SIGHTING_FOR_MS) break;
        firstAt.delete(old);
      }
      const known = firstAt.get(key);
      if (known !== undefined) return known;
      if (firstAt.size >= SEEN_MAX) {
        const oldest = firstAt.keys().next();
        if (!oldest.done) firstAt.delete(oldest.value);
      }
      firstAt.set(key, now);
      return now;
    },
    forget(key) {
      firstAt.delete(key);
    },
  };
}

/** A header's single value; a repeated header is no value. */
export const one = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' ? value : undefined);

/** A provider's id as the log may carry it: a plain token, else a placeholder (an id is the provider's text). */
export const loggable = (id: string): string => (/^[A-Za-z0-9_.:@<>-]{1,128}$/.test(id) && !/\d{7,}/.test(id) ? id : '[unloggable]');

export async function channelWebhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const seen = seenEvents();
  const sightings = firstSightings();

  function recordInboundEvent(req: FastifyRequest, channel: WebhookChannel, provider: ChannelProvider, event: InboundEvent, ids: object): WebhookAnswer {
    let from: string | null;
    let toPractice: boolean;
    let fromPractice: boolean;
    let normalized: Omit<NormalizedInbound, 'from'>;
    if (event.type === 'sms.inbound') {
      from = normalisePhone(event.from);
      toPractice = event.to === provider.from;
      fromPractice = from !== null && from === (normalisePhone(provider.from) ?? provider.from);
      normalized = { channel, to: event.to, body: event.body, subject: null, media: [], provider_message_id: event.id, received_at: event.received_at };
    } else {
      from = event.from.trim().toLowerCase();
      toPractice = event.to.trim().toLowerCase() === provider.from.toLowerCase();
      fromPractice = from === provider.from.trim().toLowerCase();
      // The RFC Message-ID, so a duplicate or a replayed email matches the one already recorded.
      normalized = { channel, to: event.to, body: event.text, subject: event.subject, media: [], provider_message_id: event.message_id, received_at: event.received_at };
    }
    const drop = (reason: InboundDropReason): WebhookAnswer => {
      req.log.info({ ...ids, outcome: 'dropped', reason }, 'webhook handled');
      return { ok: true, dropped: reason };
    };
    if (!from) return drop('invalid_address');
    if (!toPractice) return drop('unknown_recipient');
    // The practice is not its own patient: recording it would answer itself once an assistant replies (a loop).
    if (fromPractice) return drop('own_address');
    let result;
    try {
      result = handleInbound(deps, { ...normalized, from }, INBOUND_HANDLERS);
    } catch (err) {
      // An address the conversation core will not take as it is (an email it reads as malformed).
      if (err instanceof ConversationError && err.code === 'invalid_address') return drop('invalid_address');
      throw err;
    }
    req.log.info(
      { ...ids, outcome: result.duplicate ? 'duplicate' : 'recorded', conversation_id: result.conversation.id, message_id: result.message?.id ?? null },
      'webhook handled',
    );
    return result.duplicate ? { ok: true, duplicate: true } : { ok: true };
  }

  /** 'retry' when the message may not be stored yet: answered 409, written nowhere, and the event left unseen. */
  function recordStatusEvent(req: FastifyRequest, channel: WebhookChannel, event: StatusEvent, key: string, ids: object): WebhookAnswer | 'retry' {
    const message = findOutboundByProviderId(deps.db, channel, event.id);
    if (!message) {
      if (realNowMs() - sightings.of(key) < STATUS_RETRY_WINDOW_MS) {
        req.log.info({ ...ids, outcome: 'unknown_retry' }, 'webhook refused');
        return 'retry';
      }
      sightings.forget(key);
      req.log.info({ ...ids, outcome: 'unknown' }, 'webhook handled');
      return { ok: true, unknown: true };
    }
    sightings.forget(key);
    const delivery = event.status === 'failed' || event.status === 'bounced' ? 'failed' : event.status;
    // Forward only: a late "sent" after "delivered" changes nothing.
    const moved = setDelivery(deps.db, message.id, delivery);
    req.log.info(
      { ...ids, outcome: moved ? 'delivery_moved' : 'delivery_unchanged', delivery, conversation_id: message.conversation_id, message_id: message.id },
      'webhook handled',
    );
    return { ok: true };
  }

  function handle(channel: WebhookChannel, req: FastifyRequest, reply: FastifyReply): WebhookAnswer | FastifyReply {
    const provider = deps.channels.forChannel(channel);
    if (!provider) {
      req.log.info({ channel, outcome: 'not_configured' }, 'webhook refused');
      return sendError(reply, 404, 'not_configured');
    }
    const base = { channel, integration_id: provider.integrationId };

    // The bytes as received, decoded as UTF-8: invalid bytes become U+FFFD and then fail as a bad signature.
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const secret = deps.channels.webhookSecret(channel);
    const headers = { signature: one(req.headers[MOCK_SIGNATURE_HEADER]), timestamp: one(req.headers[MOCK_TIMESTAMP_HEADER]) };
    const verdict = secret ? verifyMockWebhook(secret, headers, raw, realNowMs(), SIGNATURE_TOLERANCE_MS) : ({ ok: false, reason: 'no_secret' } as const);
    if (!verdict.ok) {
      req.log.warn({ ...base, outcome: 'invalid_signature', reason: verdict.reason }, 'webhook refused');
      return sendError(reply, 401, 'invalid_signature');
    }

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'body' }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', 'invalid: body');
    }
    const parsed = MockWebhookEvent.safeParse(json);
    if (!parsed.success) {
      // Field paths only: a value may be a patient's text or number.
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');
      req.log.warn({ ...base, outcome: 'invalid_event', fields }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', `invalid: ${fields}`);
    }
    const event = parsed.data;
    const ids = { ...base, event_id: loggable(event.event_id), type: event.type };
    if (!event.type.startsWith(`${channel}.`)) {
      req.log.warn({ ...ids, outcome: 'wrong_channel' }, 'webhook refused');
      return sendError(reply, 400, 'wrong_channel');
    }

    const key = `${channel}:${event.event_id}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return { ok: true, duplicate: true };
    }
    const answer = event.type === 'sms.inbound' || event.type === 'email.inbound' ? recordInboundEvent(req, channel, provider, event, ids) : recordStatusEvent(req, channel, event, key, ids);
    if (answer === 'retry') return sendError(reply, 409, 'unknown_message');
    // Only once handled: an event that failed on the way is retried by the provider and must not read as a duplicate.
    seen.add(key);
    return answer;
  }

  // Its own scope: a JSON parser that keeps the raw bytes, and an error handler that never echoes a message (the
  // parser's would quote the body).
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.setErrorHandler((err: FastifyError, req, reply) => {
      const status = err.statusCode ?? 500;
      if (status >= 500) {
        req.log.error({ err_class: err.name }, 'webhook failed');
        return sendError(reply, 500, 'internal');
      }
      const code = status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : status === 429 ? 'rate_limited' : 'bad_request';
      return sendError(reply, status, code);
    });
    for (const channel of ['sms', 'email'] as const) {
      scope.post(MOCK_WEBHOOK_PATHS[channel], { bodyLimit: WEBHOOK_BODY_LIMIT, config: { rateLimit: RATE_LIMIT } }, async (req, reply) => handle(channel, req, reply));
    }
  });
}
