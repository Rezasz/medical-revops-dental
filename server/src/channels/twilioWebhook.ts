// Twilio's SMS webhooks (FD-154): POST /webhooks/twilio/sms (a patient's text) and /webhooks/twilio/sms/status (a sent
// text's delivery). Outside /api, as FD-15's: no session, no Origin check; X-Twilio-Signature, keyed by the Auth Token
// over PUBLIC_URL and the path as requested and the sorted form, is their only authentication. In order: Twilio must
// hold the SMS channel (404); the signature must verify (403, before anything is read into app state); the form must
// carry a message SID (400); a SID already seen is answered and skipped. An inbound text is then dropped when its
// addresses do not fit, or, in fictional mode, when the sender is off the demo allowlist (a count, as WhatsApp's,
// FD-22); else it goes the mock SMS's way into the conversation core and the inbound handlers. The answer is an empty
// TwiML <Response/>: the assistant replies through the send gate, never through TwiML. Media is ignored, its text
// kept. A status moves the outbound message's delivery forward; a carrier's refusal (30034, an unregistered 10DLC
// number) shows in the thread as not delivered. Logs carry ids, outcomes and Twilio's numeric error code: never the
// form, a number, the text, the signature or the token.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PRACTICE_TIME_ZONE, type InboundDropReason } from '../contracts.js';
import { findOutboundByProviderId, setDelivery } from '../conversations/core.js';
import type { AppDeps } from '../deps.js';
import { isDemoAllowlisted } from '../gate/allowlist.js';
import { sendError } from '../http.js';
import { now, nowIso } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { localParts } from '../lib/time.js';
import { countDrop } from './drops.js';
import { handleInbound, INBOUND_HANDLERS } from './inbound.js';
import type { TwilioSmsAccount } from './registry.js';
import { TWILIO_SIGNATURE_HEADER, verifyTwilioSignature } from './twilioSignature.js';
import { loggable, one, RATE_LIMIT, seenEvents, WEBHOOK_BODY_LIMIT } from './webhooks.js';

export const TWILIO_SMS_PATH = '/webhooks/twilio/sms';
// The same text as twilioSms.ts's TWILIO_SMS_STATUS_PATH, which the provider sends as StatusCallback; a test pins both.
export const TWILIO_SMS_STATUS_ROUTE = '/webhooks/twilio/sms/status';

const MESSAGE_SID = /^(SM|MM)[0-9a-fA-F]{32}$/;
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response/>';

/** Twilio's message statuses that move a delivery; the rest (queued, sending, accepted, ...) change nothing. */
const DELIVERY_OF: Readonly<Record<string, 'sent' | 'delivered' | 'failed'>> = {
  sent: 'sent',
  delivered: 'delivered',
  undelivered: 'failed',
  failed: 'failed',
};

export async function twilioWebhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const seen = seenEvents();

  const twiml = (reply: FastifyReply): FastifyReply => reply.code(200).type('text/xml').send(EMPTY_TWIML);

  /** The account when Twilio holds SMS and the request is Twilio's own; else the refusal already sent. */
  function verified(req: FastifyRequest, reply: FastifyReply): { account: TwilioSmsAccount; form: URLSearchParams } | FastifyReply {
    const account = deps.channels.twilioSms?.() ?? null;
    if (!account) {
      req.log.info({ channel: 'sms', outcome: 'not_configured' }, 'webhook refused');
      return sendError(reply, 404, 'not_configured');
    }
    const raw = typeof req.body === 'string' ? req.body : '';
    const form = new URLSearchParams(raw);
    // The URL Twilio requested: the public origin and the path and query as received.
    const url = `${deps.env.PUBLIC_URL.replace(/\/+$/, '')}${req.url}`;
    const token = account.authToken();
    if (!token || !verifyTwilioSignature(token, one(req.headers[TWILIO_SIGNATURE_HEADER]), url, [...form.entries()])) {
      req.log.warn({ channel: 'sms', integration_id: account.integrationId, outcome: 'invalid_signature' }, 'webhook refused');
      return sendError(reply, 403, 'invalid_signature');
    }
    return { account, form };
  }

  function inbound(req: FastifyRequest, reply: FastifyReply): FastifyReply {
    const v = verified(req, reply);
    if (!('account' in v)) return v;
    const { account, form } = v;
    const sid = form.get('MessageSid') ?? '';
    const base = { channel: 'sms', integration_id: account.integrationId };
    if (!MESSAGE_SID.test(sid)) {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'MessageSid' }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', 'invalid: MessageSid');
    }
    const ids = { ...base, event_id: loggable(sid), type: 'sms.inbound' };
    const key = `twilio_sms:${sid}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return twiml(reply);
    }
    const drop = (reason: InboundDropReason): FastifyReply => {
      seen.add(key);
      req.log.info({ ...ids, outcome: 'dropped', reason }, 'webhook handled');
      return twiml(reply);
    };
    const from = normalisePhone(form.get('From'));
    const to = normalisePhone(form.get('To'));
    if (!from) return drop('invalid_address');
    if (to !== (normalisePhone(account.from) ?? account.from)) return drop('unknown_recipient');
    // The practice is not its own patient: recording it would answer itself once an assistant replies (a loop).
    if (from === to) return drop('own_address');
    // Fictional-data mode: a sender off the demo allowlist leaves a count and nothing else, as WhatsApp's (FD-22).
    if (deps.env.DATA_MODE === 'fictional' && !isDemoAllowlisted(deps.db, from)) {
      countDrop(deps.db, 'sms', 'not_allowlisted', localParts(now(), PRACTICE_TIME_ZONE).date);
      seen.add(key);
      req.log.info({ ...base, outcome: 'dropped', reason: 'not_allowlisted' }, 'webhook handled');
      return twiml(reply);
    }
    const result = handleInbound(
      deps,
      { channel: 'sms', from, to, body: form.get('Body') ?? '', subject: null, media: [], provider_message_id: sid, received_at: nowIso() },
      INBOUND_HANDLERS,
    );
    req.log.info(
      { ...ids, outcome: result.duplicate ? 'duplicate' : 'recorded', conversation_id: result.conversation.id, message_id: result.message?.id ?? null },
      'webhook handled',
    );
    // Only once handled: a text that failed on the way is retried by Twilio and must not read as a duplicate.
    seen.add(key);
    return twiml(reply);
  }

  function status(req: FastifyRequest, reply: FastifyReply): FastifyReply {
    const v = verified(req, reply);
    if (!('account' in v)) return v;
    const { account, form } = v;
    const sid = form.get('MessageSid') ?? '';
    const base = { channel: 'sms', integration_id: account.integrationId };
    if (!MESSAGE_SID.test(sid)) {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'MessageSid' }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', 'invalid: MessageSid');
    }
    const twilioStatus = form.get('MessageStatus') ?? '';
    const errorCode = /^\d{1,6}$/.test(form.get('ErrorCode') ?? '') ? Number(form.get('ErrorCode')) : null;
    const delivery = Object.hasOwn(DELIVERY_OF, twilioStatus) ? DELIVERY_OF[twilioStatus] : undefined;
    const ids = { ...base, event_id: loggable(sid), type: 'sms.status', status: delivery ?? 'other', twilio_code: errorCode };
    const key = `twilio_sms_status:${sid}:${twilioStatus}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return twiml(reply);
    }
    seen.add(key);
    if (!delivery) {
      req.log.info({ ...ids, outcome: 'ignored' }, 'webhook handled');
      return twiml(reply);
    }
    const message = findOutboundByProviderId(deps.db, 'sms', sid);
    if (!message) {
      req.log.info({ ...ids, outcome: 'unknown' }, 'webhook handled');
      return twiml(reply);
    }
    // Forward only: a late "sent" after "delivered" changes nothing.
    const moved = setDelivery(deps.db, message.id, delivery);
    const log = delivery === 'failed' ? req.log.warn.bind(req.log) : req.log.info.bind(req.log);
    log({ ...ids, outcome: moved ? 'delivery_moved' : 'delivery_unchanged', conversation_id: message.conversation_id, message_id: message.id }, 'webhook handled');
    return twiml(reply);
  }

  // Its own scope: a form parser that keeps the body as text for the signature, and an error handler that never echoes
  // a message (a parser's would quote the body).
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.setErrorHandler((err: FastifyError, req, reply) => {
      const code = err.statusCode ?? 500;
      if (code >= 500) {
        req.log.error({ err_class: err.name }, 'webhook failed');
        return sendError(reply, 500, 'internal');
      }
      const error = code === 413 ? 'payload_too_large' : code === 415 ? 'unsupported_media_type' : code === 429 ? 'rate_limited' : 'bad_request';
      return sendError(reply, code, error);
    });
    const opts = { bodyLimit: WEBHOOK_BODY_LIMIT, config: { rateLimit: RATE_LIMIT } };
    scope.post(TWILIO_SMS_PATH, opts, async (req, reply) => inbound(req, reply));
    scope.post(TWILIO_SMS_STATUS_ROUTE, opts, async (req, reply) => status(req, reply));
  });
}
