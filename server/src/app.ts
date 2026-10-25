import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { registerAuth } from './auth/index.js';
import type {
  AgentChatObserver,
  AgentPins,
  AiEngine,
  BitrixClient,
  ChatModel,
  Handover,
  Notifier,
  PropertyTools,
  WaOwner,
  WaSender,
  WaSessions,
  WaSessionView,
} from './contracts.js';
import type { AppDeps, Logger, Portals } from './deps.js';
import type { Env } from './env.js';
import { sendError } from './http.js';
import { agentRoutes } from './routes/agents.js';
import { authRoutes } from './routes/auth.js';
import { leadRoutes } from './routes/leads.js';
import { playbookRoutes } from './routes/playbooks.js';
import { inventoryRoutes } from './routes/inventory.js';
import { demoRoutes } from './routes/demo.js';
import { playgroundRoutes } from './routes/playground.js';
import { pushRoutes } from './routes/push.js';
import { reportRoutes } from './routes/reports.js';
import { settingsRoutes } from './routes/settings.js';
import { webhookRoutes } from './routes/webhooks.js';
import { whatsappRoutes } from './routes/whatsapp.js';

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The app logger. Request logs carry method and path only: never query strings (webhook tokens),
 * headers (cookies, secrets) or bodies.
 */
export function createLogger(env: Pick<Env, 'NODE_ENV'>, stream?: NodeJS.WritableStream): Logger {
  const opts = {
    level: env.NODE_ENV === 'test' ? 'silent' : env.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: {
      paths: ['req.headers', 'headers', '*.headers', 'password', '*.password', 'pin', '*.pin', 'token', '*.token', 'secret', '*.secret'],
      censor: '[redacted]',
    },
    serializers: {
      req: (req: { method?: string; url?: string; routeOptions?: { url?: string } }) => ({
        method: req.method,
        url: (req.url ?? '').split('?')[0],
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
  const app = Fastify({
    loggerInstance,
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
      req.log.error({ err }, 'request failed');
      return sendError(reply, status, 'internal');
    }
    const code = status === 429 ? 'rate_limited' : status === 415 ? 'unsupported_media_type' : 'bad_request';
    return sendError(reply, status, code, err.message);
  });

  // SameSite=lax still lets sibling *.qualibot.pro sites on the shared host POST with our cookie,
  // so a browser call that changes state must come from our own origin. Clients that send neither
  // header (curl, server-to-server) carry no browser cookie jar and are left to the auth checks.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!req.url.startsWith('/api/')) return;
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

  await registerAuth(app, deps);

  app.get('/api/health', async () => ({ ok: true as const, version: '0.1.0' }));
  await authRoutes(app, deps);
  await whatsappRoutes(app, deps);
  await agentRoutes(app, deps);
  await leadRoutes(app, deps);
  await playbookRoutes(app, deps);
  await settingsRoutes(app, deps);
  await playgroundRoutes(app, deps);
  await inventoryRoutes(app, deps);
  await demoRoutes(app, deps);
  await pushRoutes(app, deps);
  await reportRoutes(app, deps);
  await webhookRoutes(app, deps);

  // @fastify/static needs an absolute root; .env may give a path relative to the working dir.
  const webDist = env.WEB_DIST ? resolve(env.WEB_DIST) : join(SERVER_DIR, '..', 'web', 'dist');
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false, index: ['index.html'] });
  }
  app.setNotFoundHandler((req, reply) => {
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
    isOnWhatsApp: async () => false,
    sendToLead: async () => ({ ok: false, error: 'not_linked' }),
    sendToNumber: async () => ({ ok: false, error: 'not_linked' }),
  };
  const agentObserver: AgentChatObserver = { onAgentMessage: async () => {} };
  const chatModel: ChatModel = {
    complete: async () => {
      throw new Error('chat model not wired');
    },
    check: async () => ({ ok: false, error: 'not wired' }),
    transcribe: async () => {
      throw new Error('chat model not wired');
    },
  };
  const tools: PropertyTools = {
    start: async () => {},
    stop: async () => {},
    list: () => [],
    call: async () => {
      throw new Error('mcp not wired');
    },
    callJson: async () => {
      throw new Error('mcp not wired');
    },
    status: () => [],
  };
  const bitrix: BitrixClient = {
    call: async () => {
      throw new Error('bitrix not wired');
    },
    ensureLead: async () => {},
    onQualified: async () => {},
    addComment: async () => {},
    test: async () => ({ ok: false, error: 'not wired' }),
  };
  const ai: AiEngine = {
    onLeadMessages: async () => {},
    testChat: async () => ({ transcript: [], tool_calls: [], collected: {}, qualified: false, error: 'not wired' }),
  };
  const handover: Handover = {
    onQualified: async () => ({ outcome: 'error', error: 'not wired' }),
    assign: async () => ({ ok: false, error: 'not wired' }),
  };
  const pins: AgentPins = { issuePin: async () => ({ ok: false, error: 'whatsapp_not_linked' }) };
  const portals: Portals = { receive: async () => ({ status: 202, lead_id: null }), resumePending: async () => {} };
  const notifier: Notifier = { notify: async () => 0 };
  return { waSessions, waSender, agentObserver, chatModel, tools, bitrix, ai, handover, pins, portals, notifier };
}
