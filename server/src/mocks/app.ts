import Fastify, { LogController, type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import { pino, type Logger } from 'pino';
import { z } from 'zod';
import { now, setDemoOffsetMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import type { MocksEnv } from './env.js';
import { bearerGuard } from './mcp.js';
import type { MocksStore } from './store.js';

export interface MockContext {
  env: MocksEnv;
  store: MocksStore;
  log: Logger;
  /** The bearer token of a module's MCP server: env `MOCK_<NAME>_TOKEN`, at least 32 characters. */
  token(name: string): string;
  /**
   * The value of an env variable the module named in `MockModule.secrets` (an API key, a webhook secret, a simulator
   * token). Throws on a name the module did not declare, so a module cannot read variables it never announced.
   */
  secret(name: string): string;
  /** YYYY-MM-DD in MOCKS_TIME_ZONE, from the clock module (so the demo offset applies). */
  today(): string;
}

export interface MockModule {
  name: string;
  /**
   * Env variables the module reads with `ctx.secret(name)`. Each must be set to at least 32 characters when the
   * module is registered, or the boot fails naming the variable (never its value). The test harness generates them.
   */
  secrets?: readonly string[];
  register(app: FastifyInstance, ctx: MockContext): void | Promise<void>;
  /** Writes the module's dataset into the store; runs after every `POST /admin/reset`. */
  seed?(ctx: MockContext): void;
}

const MIN_TOKEN = 32;

/** The env variable a module's MCP token is read from: `MOCK_<NAME>_TOKEN`. deploy.test.ts imports it, never a copy. */
export function mockTokenKey(name: string): string {
  return `MOCK_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_TOKEN`;
}

/** The demo clock may move at most this far either way (about ten years), so `now()` stays a valid date. */
const MAX_CLOCK_OFFSET_MS = Math.round(10 * 365.25 * 86_400_000);

/** Request logs carry the method and path only: never a query string, a header or a body. */
export function createMocksLogger(level: string = 'info'): Logger {
  return pino({
    level,
    redact: { paths: ['req.headers', 'headers', '*.headers', 'token', '*.token', 'secret', '*.secret'], censor: '[redacted]' },
  });
}

const clockBody = z.object({ offset_ms: z.number().int() });

interface ContextOptions {
  env: MocksEnv;
  store: MocksStore;
  log: Logger;
  /** Module tokens by module name; the process env `MOCK_<NAME>_TOKEN` answers for any name not listed. */
  tokens?: Record<string, string>;
  /** Secret values by variable name; the process env answers for any name not listed. */
  secrets?: Record<string, string>;
}

/**
 * A context whose `secret` reads only the `declared` names. The app makes one per module; the test harness makes one
 * over every module's names.
 */
export function createMockContext(opts: ContextOptions, declared: readonly string[], owner = 'the harness'): MockContext {
  const allowed = new Set(declared);
  return {
    env: opts.env,
    store: opts.store,
    log: opts.log,
    token(name) {
      const key = mockTokenKey(name);
      const value = opts.tokens?.[name] ?? process.env[key];
      if (!value || value.length < MIN_TOKEN) throw new Error(`${key} must be set to at least ${MIN_TOKEN} characters`);
      return value;
    },
    secret(name) {
      if (!allowed.has(name)) throw new Error(`${name} is not a secret declared by ${owner}`);
      return readSecret(opts, name);
    },
    today: () => localParts(now(), opts.env.MOCKS_TIME_ZONE).date,
  };
}

function readSecret(opts: Pick<ContextOptions, 'secrets'>, name: string): string {
  const value = opts.secrets?.[name] ?? process.env[name];
  if (!value || value.length < MIN_TOKEN) throw new Error(`${name} must be set to at least ${MIN_TOKEN} characters`);
  return value;
}

export async function buildMocksApp(opts: {
  env: MocksEnv;
  store: MocksStore;
  modules: readonly MockModule[];
  tokens?: Record<string, string>;
  /** Values for the variables the modules declare in `secrets`; the process env answers for any name not listed. */
  secrets?: Record<string, string>;
  /** Defaults to an info-level logger on stdout. */
  log?: Logger;
}): Promise<FastifyInstance> {
  const { env, store, modules } = opts;
  const log = opts.log ?? createMocksLogger();

  const names = new Set<string>();
  for (const m of modules) {
    if (names.has(m.name)) throw new Error(`mock module ${m.name} is registered twice`);
    names.add(m.name);
  }

  // Boot fails here, before anything listens: a declared secret that is missing or short names its variable only.
  for (const m of modules) for (const name of m.secrets ?? []) readSecret(opts, name);
  const mounted = modules.map((module) => ({
    module,
    ctx: createMockContext({ ...opts, log }, module.secrets ?? [], `module ${module.name}`),
  }));

  const loggerInstance: FastifyBaseLogger = log;
  // Fastify's own request lines serialise the whole request; ours below is method, path and status.
  const app = Fastify({ loggerInstance, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 1_048_576 });

  app.addHook('onResponse', async (req, reply) => {
    log.info({ reqId: req.id, method: req.method, path: req.url.split('?')[0], status: reply.statusCode }, 'request');
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));
  app.setErrorHandler((err: FastifyError, req, reply) => {
    log.error({ reqId: req.id, errClass: err.constructor.name }, 'request failed');
    const status = typeof err.statusCode === 'number' && err.statusCode >= 400 ? err.statusCode : 500;
    return reply.code(status).send({ error: status < 500 ? 'bad_request' : 'internal' });
  });

  app.get('/health', async () => ({ ok: true, modules: modules.map((m) => m.name) }));

  await app.register(async (admin) => {
    admin.addHook('onRequest', bearerGuard(env.MOCKS_ADMIN_TOKEN));
    admin.post('/admin/clock', async (req, reply) => {
      const body = clockBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'bad_request' });
      if (Math.abs(body.data.offset_ms) > MAX_CLOCK_OFFSET_MS) return reply.code(400).send({ error: 'invalid_offset' });
      setDemoOffsetMs(body.data.offset_ms);
      return { offset_ms: body.data.offset_ms };
    });
    admin.post('/admin/reset', async () => {
      store.transaction(() => {
        store.reset();
        for (const { module, ctx } of mounted) module.seed?.(ctx);
      });
      return { ok: true };
    });
  });

  // One encapsulated scope per module: a hook it adds touches its own routes only, never /health, /admin/* or the
  // routes of other modules.
  for (const { module, ctx } of mounted) {
    await app.register(async (scope) => {
      await module.register(scope, ctx);
    });
  }
  await app.ready();
  return app;
}
