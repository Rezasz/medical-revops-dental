// The mock voice provider's signed webhook (FD-64, spec §6.10): POST /webhooks/voice/mock, in FD-15's order. Outside
// /api: no session, no Origin check; the HMAC over the timestamp and the raw body, with the voice channel's own secret,
// is its only authentication. A voice channel must be enabled (404); the signature must verify over the bytes as
// received (401, one body for every reason); the body must be a mock voice event (400, field paths only; a turn over
// 1,600 characters is refused there); an event id already seen is answered and skipped; a turn or a status about a call
// not known yet is answered 409 for FD-15's window, then 200 and dropped. Logs carry ids and outcomes: never the body, a
// number, the words, the signature or a secret.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as events from '../calls/events.js';
import type { WebhookAnswer } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../integrations/contracts/mockProvider.js';
import { MockVoiceEvent } from '../integrations/contracts/mockVoice.js';
import { realNowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { firstSightings, loggable, one, RATE_LIMIT, seenEvents, SIGNATURE_TOLERANCE_MS, STATUS_RETRY_WINDOW_MS, WEBHOOK_BODY_LIMIT } from './webhooks.js';

export const VOICE_WEBHOOK_PATH = '/webhooks/voice/mock';

export async function voiceWebhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const seen = seenEvents();
  const sightings = firstSightings();

  function handle(req: FastifyRequest, reply: FastifyReply): WebhookAnswer | FastifyReply {
    const channel = events.voiceChannel(deps);
    if (!channel) {
      req.log.info({ channel: 'voice', outcome: 'not_configured' }, 'webhook refused');
      return sendError(reply, 404, 'not_configured');
    }
    const base = { channel: 'voice', integration_id: channel.integrationId };

    // The bytes as received, decoded as UTF-8: invalid bytes become U+FFFD and then fail as a bad signature.
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const secret = deps.channels.webhookSecret('voice');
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
    const parsed = MockVoiceEvent.safeParse(json);
    if (!parsed.success) {
      // Field paths only: a value may be a caller's words or number.
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');
      req.log.warn({ ...base, outcome: 'invalid_event', fields }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', `invalid: ${fields}`);
    }
    const event = parsed.data;
    const ids = { ...base, event_id: loggable(event.event_id), type: event.type };
    const key = `voice:${event.event_id}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return { ok: true, duplicate: true };
    }

    let answer: events.CallEventAnswer;
    if (event.type === 'voice.call.incoming') {
      const from = normalisePhone(event.from);
      if (!from) answer = drop(req, ids, 'invalid_address');
      else if (event.to !== channel.from) answer = drop(req, ids, 'unknown_recipient');
      // The practice is not its own caller.
      else if (from === (normalisePhone(channel.from) ?? channel.from)) answer = drop(req, ids, 'own_address');
      else answer = events.onIncoming(deps, { ...event, from });
    } else if (event.type === 'voice.call.turn') {
      answer = events.onTurn(deps, event);
    } else {
      answer = events.onStatus(deps, event);
    }

    if (answer === 'retry') {
      // A call not known yet: a dial whose message the gate has not stored, or a turn that overtook its call.
      if (realNowMs() - sightings.of(key) < STATUS_RETRY_WINDOW_MS) {
        req.log.info({ ...ids, outcome: 'unknown_retry' }, 'webhook refused');
        return sendError(reply, 409, 'unknown_call');
      }
      sightings.forget(key);
      req.log.info({ ...ids, outcome: 'unknown' }, 'webhook handled');
      answer = { ok: true, unknown: true };
    } else {
      sightings.forget(key);
    }
    // Only once handled: an event that failed on the way is retried by the provider and must not read as a duplicate.
    seen.add(key);
    return answer;
  }

  // Its own scope: a JSON parser that keeps the raw bytes, and an error handler that never echoes a message.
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
    scope.post(VOICE_WEBHOOK_PATH, { bodyLimit: WEBHOOK_BODY_LIMIT, config: { rateLimit: RATE_LIMIT } }, async (req, reply) => handle(req, reply));
  });
}

function drop(req: FastifyRequest, ids: object, reason: 'invalid_address' | 'unknown_recipient' | 'own_address'): WebhookAnswer {
  req.log.info({ ...ids, outcome: 'dropped', reason }, 'webhook handled');
  return { ok: true, dropped: reason };
}
