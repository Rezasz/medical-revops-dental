import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildMocksApp, createMocksLogger } from './app.js';
import { loadMocksEnvOrExit } from './env.js';
import { MOCK_MODULES } from './modules.js';
import { openMocksStore } from './store.js';

// The second process of the server package: it plays Dentrix and the other outside systems (spec §6.1).
const env = loadMocksEnvOrExit();
const log = createMocksLogger();
mkdirSync(env.MOCKS_DATA_DIR, { recursive: true });
const store = openMocksStore(join(env.MOCKS_DATA_DIR, 'mocks.sqlite'));

const app = await buildMocksApp({ env, store, modules: MOCK_MODULES, log });
await app.listen({ host: env.MOCKS_HOST, port: env.MOCKS_PORT });
log.info({ port: env.MOCKS_PORT, modules: MOCK_MODULES.map((m) => m.name) }, 'mocks listening');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    log.info({ signal }, 'shutting down');
    await app.close();
    store.close();
    process.exit(0);
  });
}
