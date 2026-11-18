// Infobip's SMS webhooks (FD-155): POST /webhooks/infobip/sms (patients' texts) and /webhooks/infobip/sms/status
// (sent texts' delivery reports), each a JSON `{ results: [...] }` that may hold several. Outside /api, as Twilio's: no
// session, no Origin check; the webhook secret, as a Basic password or as the body's HMAC (infobipAuth.ts), is their
// only authentication. In order: Infobip must hold the SMS channel (404); the request must authenticate (403, before
// the body is parsed); the body must be JSON with a results array (400). Then each result on its own, as Twilio's
// route handles one text: an id already seen is skipped; an inbound text is dropped when its addresses do not fit, or,
// in fictional mode, when the sender is off the demo allowlist (a count, as WhatsApp's, FD-22); else it goes the mock
// SMS's way into the conversation core and the inbound handlers. A delivery report moves the outbound message's
// delivery forward: DELIVERED to delivered; UNDELIVERABLE, REJECTED and EXPIRED to failed ("Not delivered"). The answer
// is 200 once authenticated, so Infobip does not retry a batch for one unusable result. Logs carry ids, outcomes and
// Infobip's numeric error id: never the body, a number, the text, a header or the secret.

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
import { INFOBIP_SIGNATURE_HEADER, verifyInfobipRequest } from './infobipAuth.js';
import { handleInbound, INBOUND_HANDLERS } from './inbound.js';
import type { InfobipSmsAccount } from './registry.js';
import { loggable, one, RATE_LIMIT, seenEvents, WEBHOOK_BODY_LIMIT } from './webhooks.js';

export const INFOBIP_SMS_PATH = '/webhooks/infobip/sms';
// The same text as infobipSms.ts's INFOBIP_SMS_STATUS_PATH, which the provider sends as notifyUrl; a test pins both.
export const INFOBIP_SMS_STATUS_ROUTE = '/webhooks/infobip/sms/status';
/** As infobipSms.ts's INFOBIP_MESSAGE_ID (only the registry may import a provider module). */
const INFOBIP_MESSAGE_ID = /^[A-Za-z0-9_-]{1,100}$/;
/** More results than this in one request is no batch Infobip sends: refused whole. */
const MAX_RESULTS = 100;

/** Infobip's status groups that move a delivery; PENDING and the rest change nothing. */
const DELIVERY_OF: Readonly<Record<string, 'delivered' | 'failed'>> = {
  DELIVERED: 'delivered',
  UNDELIVERABLE: 'failed',
  REJECTED: 'failed',
  EXPIRED: 'failed',
};

type Result = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export async function infobipWebhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const seen = seenEvents();

  const ok = (reply: FastifyReply): FastifyReply => reply.code(200).send();

  /** The account and the results when Infobip holds SMS and the request is authenticated; else the refusal sent. */
  function verified(req: FastifyRequest, reply: FastifyReply): { account: InfobipSmsAccount; results: Result[] } | FastifyReply {
    const account = deps.channels.infobipSms?.() ?? null;
    if (!account) {
      req.log.info({ channel: 'sms', outcome: 'not_configured' }, 'webhook refused');
      return sendError(reply, 404, 'not_configured');
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const headers = { authorization: one(req.headers.authorization), signature: one(req.headers[INFOBIP_SIGNATURE_HEADER]) };
    if (!verifyInfobipRequest(account.webhookSecret(), headers, raw)) {
      req.log.warn({ channel: 'sms', integration_id: account.integrationId, outcome: 'invalid_signature' }, 'webhook refused');
      return sendError(reply, 403, 'invalid_signature');
    }
    let results: unknown;
    try {
      results = (JSON.parse(raw.toString('utf8')) as { results?: unknown } | null)?.results;
    } catch {
      results = undefined;
    }
    if (!Array.isArray(results) || results.length > MAX_RESULTS || !results.every((r) => typeof r === 'object' && r !== null && !Array.isArray(r))) {
      req.log.warn({ channel: 'sms', integration_id: account.integrationId, outcome: 'invalid_event', fields: 'results' }, 'webhook refused');
      return sendError(reply, 400, 'invalid_event', 'invalid: results');
    }
    return { account, results: results as Result[] };
  }

  function inboundOne(req: FastifyRequest, account: InfobipSmsAccount, r: Result): void {
    const base = { channel: 'sms', integration_id: account.integrationId };
    const id = str(r.messageId);
    if (!INFOBIP_MESSAGE_ID.test(id)) {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'messageId' }, 'webhook handled');
      return;
    }
    const ids = { ...base, event_id: loggable(id), type: 'sms.inbound' };
    const key = `infobip_sms:${id}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return;
    }
    const drop = (reason: InboundDropReason): void => {
      seen.add(key);
      req.log.info({ ...ids, outcome: 'dropped', reason }, 'webhook handled');
    };
    // Infobip writes numbers as digits with no "+": eleven or more digits carry their country code.
    const from = normalisePhone(str(r.from));
    const to = normalisePhone(str(r.to));
    if (!from) return drop('invalid_address');
    if (to !== (normalisePhone(account.from) ?? account.from)) return drop('unknown_recipient');
    // The practice is not its own patient: recording it would answer itself once an assistant replies (a loop).
    if (from === to) return drop('own_address');
    // Fictional-data mode: a sender off the demo allowlist leaves a count and nothing else, as WhatsApp's (FD-22).
    if (deps.env.DATA_MODE === 'fictional' && !isDemoAllowlisted(deps.db, from)) {
      countDrop(deps.db, 'sms', 'not_allowlisted', localParts(now(), PRACTICE_TIME_ZONE).date);
      seen.add(key);
      req.log.info({ ...base, outcome: 'dropped', reason: 'not_allowlisted' }, 'webhook handled');
      return;
    }
    const result = handleInbound(
      deps,
      { channel: 'sms', from, to, body: str(r.text), subject: null, media: [], provider_message_id: id, received_at: nowIso() },
      INBOUND_HANDLERS,
    );
    req.log.info(
      { ...ids, outcome: result.duplicate ? 'duplicate' : 'recorded', conversation_id: result.conversation.id, message_id: result.message?.id ?? null },
      'webhook handled',
    );
    // Only once handled: a text that failed on the way is retried by Infobip and must not read as a duplicate.
    seen.add(key);
  }

  function statusOne(req: FastifyRequest, account: InfobipSmsAccount, r: Result): void {
    const base = { channel: 'sms', integration_id: account.integrationId };
    const id = str(r.messageId);
    if (!INFOBIP_MESSAGE_ID.test(id)) {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'messageId' }, 'webhook handled');
      return;
    }
    const group = str((r.status as { groupName?: unknown } | null | undefined)?.groupName);
    const errorId = (r.error as { id?: unknown } | null | undefined)?.id;
    const delivery = Object.hasOwn(DELIVERY_OF, group) ? DELIVERY_OF[group] : undefined;
    const ids = { ...base, event_id: loggable(id), type: 'sms.status', status: delivery ?? 'other', infobip_error: Number.isSafeInteger(errorId) ? errorId : null };
    const key = `infobip_sms_status:${id}:${group}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'webhook handled');
      return;
    }
    seen.add(key);
    if (!delivery) {
      req.log.info({ ...ids, outcome: 'ignored' }, 'webhook handled');
      return;
    }
    const message = findOutboundByProviderId(deps.db, 'sms', id);
    if (!message) {
      req.log.info({ ...ids, outcome: 'unknown' }, 'webhook handled');
      return;
    }
    // Forward only: a late report after a final one changes nothing.
    const moved = setDelivery(deps.db, message.id, delivery);
    const log = delivery === 'failed' ? req.log.warn.bind(req.log) : req.log.info.bind(req.log);
    log({ ...ids, outcome: moved ? 'delivery_moved' : 'delivery_unchanged', conversation_id: message.conversation_id, message_id: message.id }, 'webhook handled');
  }

  function each(handle: (req: FastifyRequest, account: InfobipSmsAccount, r: Result) => void) {
    return (req: FastifyRequest, reply: FastifyReply): FastifyReply => {
      const v = verified(req, reply);
      if (!('account' in v)) return v;
      for (const r of v.results) handle(req, v.account, r);
      return ok(reply);
    };
  }

  // Its own scope: a JSON parser that keeps the body as bytes for the HMAC, and an error handler that never echoes a
  // message (a parser's would quote the body).
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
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
    const inbound = each(inboundOne);
    const status = each(statusOne);
    scope.post(INFOBIP_SMS_PATH, opts, async (req, reply) => inbound(req, reply));
    scope.post(INFOBIP_SMS_STATUS_ROUTE, opts, async (req, reply) => status(req, reply));
  });
}
