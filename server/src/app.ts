import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { noopAssistant, type AssistantTrigger } from './assistant/trigger.js';
import { registerAuth } from './auth/index.js';
import type { ChannelRegistry } from './channels/registry.js';
import type { ConnectorRegistry } from './connectors/registry.js';
import type {
  AgentPins,
  ChatModel,
  Notifier,
  WaOwner,
  WaSender,
  WaSessions,
  WaSessionView,
} from './contracts.js';
import type { AppDeps, BackgroundJobs, Logger } from './deps.js';
import type { Env } from './env.js';
import { maintenanceRefuses, requestEnded, requestStarted } from './demo/quiesce.js';
import { isApiRoute, sendError } from './http.js';
import { nowIso } from './lib/clock.js';
import { isSiteHost, routeHostOf, siteHostConstraint, siteHostOf } from './site/host.js';
import { sendSiteNotFound } from './site/routes.js';
import type { SuiteRunner } from './suites/runner.js';
import { ROUTE_MODULES } from './routes/index.js';
import { AUDIENCES } from './workflows/audiences.js';
import type { Scheduler } from './workflows/types.js';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * The app logger. Request logs carry the method and the matched route pattern only: never the raw path, query strings
 * (webhook tokens), headers (cookies, secrets) or bodies.
 */
export function createLogger(env: Pick<Env, 'NODE_ENV'>, stream?: NodeJS.WritableStream): Logger {
  const opts = {
    level: env.NODE_ENV === 'test' ? 'silent' : env.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: {
      paths: ['req.headers', 'headers', '*.headers', 'password', '*.password', 'pin', '*.pin', 'token', '*.token', 'secret', '*.secret'],
      censor: '[redacted]',
    },
    serializers: {
      // The matched pattern (`/api/patients/:id`), never the raw path: a path can carry an id or a name. A path no route
      // matched gets no url at all.
      req: (req: { method?: string; routeOptions?: { url?: string } }) => ({
        method: req.method,
        url: req.routeOptions?.url,
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
  };
  return stream ? pino(opts, stream) : pino(opts);
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  // Widen pino's Logger to Fastify's base logger so route modules take a plain FastifyInstance.
  const loggerInstance: FastifyBaseLogger = deps.log;
  // The website's host (FD-67, D1): one predicate on the raw Host header, read by the router's constraint and the hook.
  const siteHost = siteHostOf(env);
  const app = Fastify({
    loggerInstance,
    constraints: { siteHost: siteHostConstraint(siteHost) },
    // Behind Traefik in production: trust exactly one proxy hop for req.ip (per-IP rate limits).
    trustProxy: env.NODE_ENV === 'production' ? (_addr: string, hop: number) => hop < 1 : false,
    bodyLimit: 1_048_576,
  });

  // The API accepts JSON bodies only (spec §5).
  app.removeContentTypeParser(['text/plain']);

  app.decorateRequest('user', null);
  await app.register(cookie, { secret: env.SESSION_SECRET });
  // Routes opt in with config.rateLimit.
  await app.register(rateLimit, { global: false });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      req.log.error({ err_class: classOf(err) }, 'request failed');
      return sendError(reply, status, 'internal');
    }
    const code = status === 429 ? 'rate_limited' : status === 415 ? 'unsupported_media_type' : 'bad_request';
    return sendError(reply, status, code, err.message);
  });

  // The demo reset's maintenance (FD-87): the first hook, before the Origin check, so nothing else reads a request the app
  // is not taking. Decided on the matched route's pattern and the method, as isApiRoute does; see quiesce.ts.
  app.addHook('onRequest', async (req, reply) => {
    if (!deps.maintenance) return;
    if (!maintenanceRefuses(req.method, req.routeOptions.url)) return;
    return sendError(reply, 503, 'resetting');
  });
  // The requests admitted on those routes, until their response closes: the reset's pause waits for them to reach 0.
  app.addHook('onRequest', async (req, reply) => {
    if (!maintenanceRefuses(req.method, req.routeOptions.url)) return;
    requestStarted(deps.db);
    reply.raw.once('close', () => requestEnded(deps.db));
  });

  // SameSite=lax still lets sibling *.qualibot.pro sites on the shared host POST with our cookie,
  // so a browser call that changes state must come from our own origin. Clients that send neither
  // header (curl, server-to-server) carry no browser cookie jar and are left to the auth checks.
  // Decided on the matched route, not the raw URL, which `/%61pi/…` would slip past (http.ts isApiRoute).
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!isApiRoute(req)) return;
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    let ok = true;
    if (origin !== undefined) {
      try {
        ok = new URL(origin).host === req.headers.host;
      } catch {
        ok = false;
      }
    } else if (site !== undefined) {
      ok = site === 'same-origin' || site === 'none';
    }
    if (!ok) return sendError(reply, 403, 'bad_origin');
  });

  // The web's clock (FD-58): every /api/ response, an error included, carries the practice time, the demo offset in it,
  // so a jump reaches the web on its next request. The route decides where it matched; an unmatched /api/ path (404) is
  // told by its URL.
  app.addHook('onSend', async (req, reply, payload) => {
    if (isApiRoute(req) || req.url.startsWith('/api/')) reply.header('x-server-time', nowIso());
    return payload;
  });

  await registerAuth(app, deps);

  // Two hosts, one process (FD-67, D1). After the Origin check, so a cross-host POST is still 403 bad_origin, and after
  // the session hooks, which only read: a held session (FD-90) is still held everywhere. On the site host only `site`
  // and `both` routes answer; on the app host only `app` and `both`; a route on the wrong host is the API's plain 404.
  // The host is the raw Host header's (site/host.ts): never req.hostname, which trustProxy lets X-Forwarded-Host set.
  // Unmatched paths are the not-found handler's, which also answers by host.
  app.addHook('onRequest', async (req, reply) => {
    if (req.is404) return;
    const onSite = isSiteHost(req.headers.host, siteHost);
    const host = routeHostOf(req.routeOptions.config);
    const allowed = host === 'both' || (onSite ? host === 'site' : host === 'app');
    if (!allowed) return sendError(reply, 404, 'not_found');
  });

  app.get('/api/health', async () => ({ ok: true as const, version: '0.1.0' }));
  for (const register of ROUTE_MODULES) await register(app, deps);

  // @fastify/static needs an absolute root; .env may give a path relative to the working dir.
  const webDist = env.WEB_DIST ? resolve(env.WEB_DIST) : join(SERVER_DIR, '..', 'web', 'dist');
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false, index: ['index.html'] });
  }
  app.setNotFoundHandler((req, reply) => {
    // The site host never falls back to the SPA: its own 404 page (FD-67).
    if (isSiteHost(req.headers.host, siteHost)) return sendSiteNotFound(deps, reply);
    const path = req.url.split('?')[0] ?? '';
    if (hasWeb && req.method === 'GET' && !path.startsWith('/api/') && !path.startsWith('/webhooks/')) {
      return reply.type('text/html').sendFile('index.html');
    }
    return sendError(reply, 404, 'not_found');
  });

  return app;
}

// ───────────── Stub services: replaced by real implementations in LD-10 ─────────────

function unlinkedView(owner: WaOwner): WaSessionView {
  return { owner, status: 'unlinked', qr_data_url: null, linked_number: null };
}

export function createStubServices(): Omit<AppDeps, 'env' | 'db' | 'log'> {
  const waSessions: WaSessions = {
    link: async (owner) => unlinkedView(owner),
    qr: () => null,
    status: (owner) => unlinkedView(owner),
    unlink: async (owner) => unlinkedView(owner),
    restoreAll: async () => {},
    stopAll: async () => {},
  };
  const waSender: WaSender = {
    status: () => unlinkedView('business'),
    sendToNumber: async () => ({ ok: false, error: 'not_linked' }),
  };
  const chatModel: ChatModel = {
    complete: async () => {
      throw new Error('chat model not wired');
    },
    check: async () => ({ ok: false, error: 'unavailable' }),
    transcribe: async () => {
      throw new Error('chat model not wired');
    },
    ready: () => false,
  };
  const connectors: ConnectorRegistry = {
    forRole: () => null,
    status: () => [],
    reload: () => {},
    close: async () => {},
  };
  const channels: ChannelRegistry = { forChannel: () => null, reload: () => {}, webhookSecret: () => null };
  // Hears nothing: wireServices replaces it with the real trigger.
  const assistantTrigger: AssistantTrigger = { onInbound: () => {}, stop: () => {}, idle: async () => {} };
  const pins: AgentPins = { issuePin: async () => ({ ok: false, error: 'whatsapp_not_linked' }) };
  const notifier: Notifier = { notify: async () => 0 };
  // Runs nothing: wireServices replaces it with the real runner.
  const suiteRunner: SuiteRunner = {
    start: () => {
      throw new Error('suite runner not wired');
    },
    stop: () => null,
    stopAll: () => {},
    idle: async () => {},
  };
  // Ticks nothing: wireServices replaces it with the real scheduler (FD-44).
  const scheduler: Scheduler = { audiences: AUDIENCES, start: () => {}, stop: async () => {}, tick: async () => ({ workflows: 0, sends: 0, ms: 0 }) };
  // Starts nothing: main.ts replaces it with the real jobs.
  const jobs: BackgroundJobs = { start: () => {}, stop: async () => {}, running: () => false };
  return { waSessions, waSender, chatModel, connectors, channels, assistant: noopAssistant, assistantTrigger, pins, notifier, suiteRunner, scheduler, jobs, maintenance: false };
}
