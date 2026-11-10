import { createAiEngine } from './ai/index.js';
import { createAgentPins } from './auth/pins.js';
import { createChannelRegistry } from './channels/registry.js';
import { createConnectorRegistry } from './connectors/registry.js';
import { startCrmScheduler } from './crm/scheduler.js';
import { startPromiseSweeper } from './conversations/promises.js';
import type { AppDeps } from './deps.js';
import { startOptOutRetry } from './gate/optOut.js';
import { createHandover } from './handover/index.js';
import { parseSettingsKey } from './integrations/crypto.js';
import { createChatModel } from './llm/index.js';
import { createNotifier } from './push/index.js';
import { createWhatsApp, type WhatsAppOpts } from './wa/index.js';

/** Test seams for the smoke test; production passes none. */
export interface ServiceOpts {
  whatsapp?: WhatsAppOpts;
  /** keep these services as already set on deps (e.g. fakes behind our own interfaces) */
  keep?: ReadonlyArray<'chatModel' | 'connectors'>;
}

/**
 * Replaces the stubs on deps with the real services. Factories read each other from deps at call
 * time, so the order here does not matter and deps is mutated in place rather than rebuilt.
 */
export function wireServices(deps: AppDeps, opts: ServiceOpts = {}): void {
  const keep = new Set(opts.keep ?? []);
  const wa = createWhatsApp(deps, opts.whatsapp);
  deps.waSessions = wa.sessions;
  deps.waSender = wa.sender;
  if (!keep.has('chatModel')) deps.chatModel = createChatModel(deps);
  if (!keep.has('connectors')) {
    deps.connectors = createConnectorRegistry({ db: deps.db, env: deps.env, settingsKey: parseSettingsKey(deps.env.SETTINGS_KEY), log: deps.log });
  }
  deps.channels = createChannelRegistry(deps);
  deps.ai = createAiEngine(deps);
  deps.handover = createHandover(deps);
  deps.pins = createAgentPins(deps);
  deps.notifier = createNotifier(deps);
}

/**
 * Starts the timers that keep derived data current (the promise sweeper, FD-23; the CRM sync, FD-18; the opt-out
 * retry, FD-16). main.ts calls it once after the migrations, the seeds and the services, and stops it first on
 * shutdown.
 */
export function startBackgroundJobs(deps: AppDeps): { stop(): Promise<void> } {
  const promises = startPromiseSweeper(deps);
  const crm = startCrmScheduler(deps);
  const optOuts = startOptOutRetry(deps);
  return {
    async stop() {
      promises.stop();
      optOuts.stop();
      // Waits for a running sync, so the database outlives it.
      await crm.stop();
    },
  };
}
