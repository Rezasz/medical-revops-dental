// The connectors' signed webhook (FD-70): POST /webhooks/connectors/:role/mock. Outside /api: no session; the HMAC over
// the timestamp and the raw body, with the connector's own `webhook_secret`, is its only authentication. The checks, in
// order: a handler for the role and an enabled connector holding it with a webhook secret (404, one body for every
// reason); the signature over the bytes as received, against real time (401, one body for every reason); the body as
// the handler's event (400, field paths only); an event id seen in the last 10 minutes (200 duplicate); then the
// handler (`ok` 200, `retry` 409, a throw 500 logged by error class). 256 KB (413). Two limits, each 429 `rate_limited`:
// 600 a minute per address, on every request, before anything else; and 600 signed requests a minute of real time per
// role, counted once the signature verifies and before the body is read, so unsigned requests never spend a platform's
// budget (FD-146). Logs carry the role, the event id and outcomes: never the body, a signature or a secret.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { loggable, one, RATE_LIMIT, SIGNATURE_TOLERANCE_MS, WEBHOOK_BODY_LIMIT } from '../channels/webhooks.js';
import type { AppDeps } from '../deps.js';
import { sendError } from '../http.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../integrations/contracts/mockProvider.js';
import { readSecret } from '../integrations/store.js';
import { realNowMs } from '../lib/clock.js';
import { CONNECTOR_ROLES, type ConnectorRole } from './roles.js';
import { CONNECTOR_WEBHOOK_HANDLERS, type ConnectorWebhookHandler } from './webhookHandlers.js';

/** An event id is a duplicate for this long of real time. */
export const SEEN_FOR_MS = 10 * 60_000;
const SEEN_MAX = 10_000;
const HANDLER_TIMEOUT_MS = 10_000;
const Envelope = z.object({ event_id: z.string().min(1).max(128) });
/** A role's signed requests per window of real time. */
const ROLE_LIMIT = { max: 600, windowMs: 60_000 };

/** Event ids already handled, per role, on real time: kept for 10 minutes, at most SEEN_MAX, the oldest dropped first. */
function seenEvents(): { has(key: string): boolean; add(key: string): void } {
  const until = new Map<string, number>(); // insertion order is expiry order
  return {
    has: (key) => (until.get(key) ?? 0) > realNowMs(),
    add(key) {
      const now = realNowMs();
      until.delete(key);
      until.set(key, now + SEEN_FOR_MS);
      for (const [old, expires] of until) {
        if (until.size <= SEEN_MAX && expires > now) break;
        until.delete(old);
      }
    },
  };
}

/** Signed requests per role in fixed windows of real time. Keyed by registry roles only, so it stays this small. */
function roleBudget(): { take(role: ConnectorRole): boolean } {
  const windows = new Map<ConnectorRole, { start: number; count: number }>();
  return {
    take(role) {
      const now = realNowMs();
      const w = windows.get(role);
      if (!w || now - w.start >= ROLE_LIMIT.windowMs || now < w.start) {
        windows.set(role, { start: now, count: 1 });
        return true;
      }
      if (w.count >= ROLE_LIMIT.max) return false;
      w.count += 1;
      return true;
    },
  };
}

const isRole = (role: string): role is ConnectorRole => Object.hasOwn(CONNECTOR_ROLES, role);

export async function connectorWebhookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const seen = seenEvents();
  const budget = roleBudget();
  const settingsKey = parseSettingsKey(deps.env.SETTINGS_KEY);

  /** The enabled connector's webhook secret for a role, or null: no handler, no connector, disabled, or no secret. */
  function secretOf(role: ConnectorRole): { handler: ConnectorWebhookHandler; integrationId: number; secret: string } | null {
    const handler = CONNECTOR_WEBHOOK_HANDLERS.find((h) => h.role === role);
    if (!handler) return null;
    const id = deps.db.prepare("SELECT id FROM integrations WHERE kind = 'connector' AND role = ? AND enabled = 1 ORDER BY id LIMIT 1").pluck().get(role) as
      | number
      | undefined;
    if (id === undefined) return null;
    const secret = readSecret(deps.db, settingsKey, id, 'webhook_secret');
    return secret ? { handler, integrationId: id, secret } : null;
  }

  async function handle(req: FastifyRequest<{ Params: { role: string } }>, reply: FastifyReply): Promise<unknown> {
    // The path's role is matched against the registry's keys before anything is looked up.
    const role = req.params.role;
    const found = isRole(role) ? secretOf(role) : null;
    if (!found) {
      req.log.info({ outcome: 'not_configured' }, 'connector webhook refused');
      return sendError(reply, 404, 'not_found');
    }
    const base = { role, integration_id: found.integrationId };

    // The bytes as received, decoded as UTF-8: invalid bytes become U+FFFD and then fail as a bad signature.
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const headers = { signature: one(req.headers[MOCK_SIGNATURE_HEADER]), timestamp: one(req.headers[MOCK_TIMESTAMP_HEADER]) };
    const verdict = verifyMockWebhook(found.secret, headers, raw, realNowMs(), SIGNATURE_TOLERANCE_MS);
    if (!verdict.ok) {
      req.log.warn({ ...base, outcome: 'invalid_signature', reason: verdict.reason }, 'connector webhook refused');
      return sendError(reply, 401, 'invalid_signature');
    }
    // Only a request that verifies spends the role's budget: anyone can send an unsigned one.
    if (!budget.take(found.handler.role)) {
      req.log.warn({ ...base, outcome: 'rate_limited' }, 'connector webhook refused');
      return sendError(reply, 429, 'rate_limited');
    }

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      req.log.warn({ ...base, outcome: 'invalid_event', fields: 'body' }, 'connector webhook refused');
      return sendError(reply, 400, 'invalid_event', 'invalid: body');
    }
    const envelope = Envelope.safeParse(json);
    const parsed = found.handler.event.safeParse(json);
    if (!envelope.success || !parsed.success) {
      // Field paths only: a value may be a reviewer's words.
      const issues = [...(envelope.success ? [] : envelope.error.issues), ...(parsed.success ? [] : parsed.error.issues)];
      const fields = [...new Set(issues.map((i) => i.path.join('.') || 'body'))].join(', ');
      req.log.warn({ ...base, outcome: 'invalid_event', fields }, 'connector webhook refused');
      return sendError(reply, 400, 'invalid_event', `invalid: ${fields}`);
    }
    const ids = { ...base, event_id: loggable(envelope.data.event_id) };
    const key = `${role}:${envelope.data.event_id}`;
    if (seen.has(key)) {
      req.log.info({ ...ids, outcome: 'duplicate' }, 'connector webhook handled');
      return { ok: true, duplicate: true };
    }
    const answer = await found.handler.handle(deps, parsed.data, AbortSignal.timeout(HANDLER_TIMEOUT_MS));
    if (answer === 'retry') {
      req.log.info({ ...ids, outcome: 'retry' }, 'connector webhook handled');
      return sendError(reply, 409, 'retry');
    }
    // Only once handled: an event that failed on the way is retried by the sender and must not read as a duplicate.
    seen.add(key);
    req.log.info({ ...ids, outcome: 'ok' }, 'connector webhook handled');
    return { ok: true };
  }

  // Its own scope: a JSON parser that keeps the raw bytes, and an error handler that never echoes a message (the
  // parser's would quote the body) and logs a handler's throw by its class only.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.setErrorHandler((err: FastifyError, req, reply) => {
      const status = err.statusCode ?? 500;
      if (status >= 500) {
        req.log.error({ err_class: err.name }, 'connector webhook failed');
        return sendError(reply, 500, 'internal');
      }
      const code = status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : status === 429 ? 'rate_limited' : 'bad_request';
      return sendError(reply, status, code);
    });
    scope.post<{ Params: { role: string } }>(
      '/webhooks/connectors/:role/mock',
      {
        bodyLimit: WEBHOOK_BODY_LIMIT,
        // Per address, as FD-15's webhooks: it bounds a flood from one sender. The per-role limit is in handle(), on
        // signed requests only, so a flood from many addresses still never holds back a platform's own events.
        config: { rateLimit: RATE_LIMIT },
      },
      async (req, reply) => handle(req, reply),
    );
  });
}
