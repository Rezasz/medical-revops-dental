import { join } from 'node:path';
import { buildApp, createLogger, createStubServices } from './app.js';
import { seedChannelsFromEnv } from './channels/seed.js';
import { seedConnectorsFromEnv } from './connectors/seed.js';
import { markInterrupted } from './demo/night.js';
import { initSettings, openDb } from './db/index.js';
import type { AppDeps } from './deps.js';
import { loadEnvOrExit } from './env.js';
import { parseSettingsKey } from './integrations/crypto.js';
import { APP_JOBS } from './jobs.js';
import { loadDemoOffset } from './practice/demoTime.js';
import { seedInstallProfile } from './seed/atlantic.js';
import { startBackgroundJobs, stopForShutdown, wireServices } from './services.js';
import { stopAppJobs } from './shutdown.js';
import { seedSite } from './site/seed.js';
import { seedWorkflows } from './workflows/store.js';
import { WORKFLOW_SEEDS } from './workflows/seeds.js';

const env = loadEnvOrExit();
const log = createLogger(env);
const db = openDb(join(env.DATA_DIR, 'lead-desk.sqlite'));
loadDemoOffset(db);
initSettings(db, { llm_provider: env.LLM_PROVIDER, llm_model: env.LLM_MODEL });
// A night that was playing when the last process ended did not finish (FD-48).
markInterrupted(db);
const seeded = seedInstallProfile(db, env.INSTALL_PROFILE);
seedSite(db);
// Indexes into the seed list and staff ids only: never a name or a number in the log.
if (seeded.skipped.length > 0) log.warn({ skipped: seeded.skipped }, 'seed_skipped');
// Each absent seed once, never over an edit; an invalid one is skipped with its key and its issues' codes (FD-44).
seedWorkflows(db, env.INSTALL_PROFILE, WORKFLOW_SEEDS, { log });
// Role keys only: never a URL or a token.
const connectors = seedConnectorsFromEnv(db, env, parseSettingsKey(env.SETTINGS_KEY));
if (connectors.created.length > 0) log.info({ roles: connectors.created }, 'connectors_seeded');
// Channel keys only: never a URL, a key, a number or an address.
const channels = seedChannelsFromEnv(db, env, parseSettingsKey(env.SETTINGS_KEY));
if (channels.created.length > 0) log.info({ channels: channels.created }, 'channels_seeded');

// Stubs first so every field exists, then the real services replace them.
const deps: AppDeps = { env, db, log, ...createStubServices() };
wireServices(deps);
const jobs = startBackgroundJobs(deps);
// The app's own timed jobs (jobs.ts), in their list's order; FD-75's daily consent check is the first.
const appJobs = APP_JOBS.map((start) => start(deps));

const app = await buildApp(deps);
await app.listen({ host: env.HOST, port: env.PORT });

await deps.waSessions.restoreAll().catch((err: unknown) => log.error({ err }, 'whatsapp restore failed'));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    log.info({ signal }, 'shutting down');
    await jobs.stop();
    // Last started, first stopped; each waits for a round in flight, so the database outlives it.
    await stopAppJobs(appJobs, log);
    await app.close();
    await stopForShutdown(deps);
    await deps.connectors.close().catch(() => {});
    db.close();
    process.exit(0);
  });
}
