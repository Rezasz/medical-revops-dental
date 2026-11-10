import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import { demoOffsetMs, setDemoOffsetMs } from '../lib/clock.js';
import { buildMocksApp, createMockContext, type MockContext, type MockModule } from './app.js';
import { parseMocksEnv, type MocksEnv } from './env.js';
import { MOCK_MODULES } from './modules.js';
import { openMocksStore, type MocksStore } from './store.js';

export interface RunningMocks {
  /** e.g. http://127.0.0.1:41233 */
  url: string;
  adminToken: string;
  /** The bearer token of a module's MCP server; one is made for every module and on first ask for any other name. */
  token(name: string): string;
  store: MocksStore;
  /** The parsed env, generated values included: the admin token, the data folder, and the port and public URL once listening. */
  env: MocksEnv;
  /** A context over the running app: `ctx.secret(name)` reads any secret a registered module declared, so tests can see the generated ones. */
  ctx: MockContext;
  /** Stops the server, removes its temp folder and puts the demo clock back where it was. */
  close(): Promise<void>;
}

const newToken = (): string => randomBytes(24).toString('hex'); // 48 characters

/**
 * For tests only (app tests may import this one file): the mocks process in this process, on a free port, with a
 * temporary SQLite file, a silent logger and generated tokens and secrets. It shares the clock module with the test,
 * so `POST /admin/clock` moves the test's own `now()`; `close()` undoes that.
 *
 * `env` is merged over the generated values (admin token, data folder, `seed`) and parsed like the real env; a
 * variable a module declares in `secrets` is taken from it too, else generated. The port is always a free one, and
 * `MOCKS_PUBLIC_URL` is the listening address unless `env` sets it. A data folder given in `env` is the caller's to remove.
 */
export async function startMocks(
  opts: { modules?: readonly MockModule[]; seed?: number; env?: Record<string, string> } = {},
): Promise<RunningMocks> {
  const modules = opts.modules ?? MOCK_MODULES;
  const dir = mkdtempSync(join(tmpdir(), 'mocks-harness-'));
  const tokens: Record<string, string> = Object.fromEntries(modules.map((m) => [m.name, newToken()]));
  const secrets: Record<string, string> = {};
  for (const m of modules) for (const name of m.secrets ?? []) secrets[name] = opts.env?.[name] ?? newToken();
  const parsed = parseMocksEnv({
    MOCKS_DATA_DIR: dir,
    MOCKS_ADMIN_TOKEN: newToken(),
    MOCKS_SEED: String(opts.seed ?? 20261110),
    ...opts.env,
  });
  if (!parsed.ok) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`harness env: ${parsed.problems.join('; ')}`);
  }
  const env = parsed.env;
  const offsetBefore = demoOffsetMs();
  mkdirSync(env.MOCKS_DATA_DIR, { recursive: true });
  const store = openMocksStore(join(env.MOCKS_DATA_DIR, 'mocks.sqlite'));
  const cleanup = (): void => {
    setDemoOffsetMs(offsetBefore);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };

  const log = pino({ level: 'silent' });
  const app = await buildMocksApp({ env, store, modules, tokens, secrets, log }).catch((err: unknown) => {
    cleanup();
    throw err;
  });
  await app.listen({ host: '127.0.0.1', port: 0 }).catch(async (err: unknown) => {
    await app.close();
    cleanup();
    throw err;
  });
  // The port is only known now; modules read the URL from env at call time, not at register time.
  const port = (app.server.address() as AddressInfo).port;
  const listening = `http://127.0.0.1:${port}`;
  env.MOCKS_PORT = port;
  if (!opts.env?.MOCKS_PUBLIC_URL?.trim()) env.MOCKS_PUBLIC_URL = listening;

  return {
    url: listening,
    adminToken: env.MOCKS_ADMIN_TOKEN,
    token: (name) => (tokens[name] ??= newToken()),
    store,
    env,
    ctx: createMockContext({ env, store, log, tokens, secrets }, Object.keys(secrets)),
    async close() {
      await app.close();
      cleanup();
    },
  };
}
