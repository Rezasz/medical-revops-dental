import { createAssistantEngine } from './assistant/engine.js';
import { createAssistantTrigger } from './assistant/trigger.js';
import { createAgentPins } from './auth/pins.js';
import { startCallbackSweep } from './callbacks/book.js';
import { startCallSweep } from './calls/finish.js';
import { createCallRunner } from './calls/runner.js';
import { createCallbackOffer, createCallbackResponder } from './callbacks/offers.js';
import { drainInbound } from './channels/inbound.js';
import { createChannelRegistry } from './channels/registry.js';
import { createConnectorRegistry } from './connectors/registry.js';
import { startCrmScheduler } from './crm/scheduler.js';
import { startPromiseSweeper } from './conversations/promises.js';
import { startHistoryOnBoot } from './demo/history/boot.js';
import type { AppDeps, BackgroundJobs } from './deps.js';
import { startOptOutRetry } from './gate/optOut.js';
import { reconcileReservedSends } from './gate/reconcile.js';
import { parseSettingsKey } from './integrations/crypto.js';
import { createChatModel } from './llm/index.js';
import { seedLlmFromEnv } from './llm/keys.js';
import { createNotifier } from './push/index.js';
import { createSuiteRunner } from './suites/runner.js';
import { markInterrupted } from './suites/store.js';
import { createWhatsApp, type WhatsAppOpts } from './wa/index.js';
import { upgradeTreatmentScenario } from './treatment/reasons.js';
import { startFillSweep } from './waitlist/fill.js';
import { workflowHint } from './workflows/hint.js';
import { createScheduler } from './workflows/scheduler.js';
import { createOfferResponder } from './waitlist/offers.js';
import { startReviewSync } from './reputation/sync.js';
import { startHoldSweep } from './booking/holds.js';
import { seedForms } from './forms/seed.js';
import { startFormSweep } from './forms/submit.js';
import { createBookingResponder } from './booking/responder.js';
import { createSurveyResponder } from './survey/responder.js';
import { APP_JOBS, type AppJob } from './jobs.js';
import { stopAppJobs } from './shutdown.js';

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
  // FD-83: the env's LLM keys into the store, once, after the migrations and before any service exists (the first
  // boot's only read of them). Providers only in the log: never a key.
  const llm = seedLlmFromEnv(deps.db, deps.env, parseSettingsKey(deps.env.SETTINGS_KEY));
  if (llm.created.length > 0) deps.log.info({ providers: llm.created }, 'llm_keys_seeded');
  const keep = new Set(opts.keep ?? []);
  const wa = createWhatsApp(deps, opts.whatsapp);
  deps.waSessions = wa.sessions;
  deps.waSender = wa.sender;
  if (!keep.has('chatModel')) deps.chatModel = createChatModel(deps);
  if (!keep.has('connectors')) {
    deps.connectors = createConnectorRegistry({ db: deps.db, env: deps.env, settingsKey: parseSettingsKey(deps.env.SETTINGS_KEY), log: deps.log });
  }
  deps.channels = createChannelRegistry(deps);
  // The assistant's turn (FD-30), wrapped by the call runner (FD-64): a voice thread's turn speaks into its live call,
  // and the call goes on, moves or ends after it; every other thread goes to the engine unchanged. The trigger is not a
  // background job: main.ts stops it before it drains the inbound handlers.
  deps.assistant = createCallRunner(deps, createAssistantEngine(deps));
  deps.assistantTrigger = createAssistantTrigger(deps);
  // FD-30's seams, one entry per line: the money card's callback offer (FD-32); the YES to an online booking's hold
  // (FD-69, first: it answers only while its text is the thread's latest), the replies to a waitlist offer (FD-31) and
  // to a callback offer (FD-32), first match answers; the satisfaction survey's 1-5 reply (FD-84) is last.
  deps.handoffOffers = [createCallbackOffer(deps)];
  deps.replyResponders = [
    createBookingResponder(deps),
    createOfferResponder(deps),
    createCallbackResponder(deps),
    createSurveyResponder(deps),
  ];
  // FD-30's turn-hint seam, one entry per line: the latest workflow message names its scenario (FD-44).
  deps.turnHints = [
    workflowHint,
  ];
  deps.pins = createAgentPins(deps);
  deps.notifier = createNotifier(deps);
  // FD-42: replays test suites; it starts nothing until a run is started.
  deps.suiteRunner = createSuiteRunner(deps);
  // FD-44: the workflow scheduler; createBackgroundJobs starts it.
  deps.scheduler = createScheduler(deps);
  // FD-49: the seeded Treatment follow-up scenario learns `record_treatment_reason`. One conditional UPDATE, so an
  // edited scenario is never touched; only the Atlantic install has that scenario.
  if (deps.env.INSTALL_PROFILE === 'atlantic') upgradeTreatmentScenario(deps.db);
  // FD-69: the five lead forms, each written once by key, never over an edit (here, beside the services, while main.ts
  // is another task's).
  seedForms(deps.db);
}

export type { BackgroundJobs };

/**
 * The timers that keep derived data current (the promise sweeper, FD-23; the CRM sync, FD-18; the opt-out retry, FD-16;
 * the callback sweep, FD-32; the waitlist fill sweep, FD-31; the workflow scheduler, FD-44; the call sweep, FD-64; the
 * reviews sync, FD-70; the booking hold sweep and the form sweep, FD-69), then the app's own jobs (`appJobs`, jobs.ts's
 * APP_JOBS by default). main.ts starts them once after the migrations, the seeds and the services, and stops them first
 * on shutdown; the demo reset stops them and starts them again.
 *
 * The first `start()` runs the steps that belong to a boot, before any timer starts: it fails the sends the last process
 * left reserved (FD-24), marks the suite runs it left running as interrupted (FD-42), and starts the demo history's
 * first-boot check (FD-78). A later `start()` skips them: nothing the reset left reserved is lost, and a boot history
 * would ignore the reset's `history: false` and race its own.
 */
export function createBackgroundJobs(deps: AppDeps, opts: { appJobs?: readonly ((d: AppDeps) => AppJob)[] } = {}): BackgroundJobs {
  const appJobs = opts.appJobs ?? APP_JOBS;
  let booted = false;
  let live: { stop(): Promise<void> } | null = null;
  let stopping: Promise<void> | null = null;
  // The first boot's history check lives for the process: a later stop finds it settled.
  let history: { stop(): Promise<void> } = { stop: async () => {} };

  function startTimers(): { stop(): Promise<void> } {
    const promises = startPromiseSweeper(deps);
    const crm = startCrmScheduler(deps);
    const optOuts = startOptOutRetry(deps);
    const callbacks = startCallbackSweep(deps);
    const fills = startFillSweep(deps);
    // FD-64: ends calls live for over 30 minutes as lost.
    const calls = startCallSweep(deps);
    // FD-70: the reviews sync, every 15 minutes and on a webhook's nudge; with no reviews connector each tick does nothing.
    const reviews = startReviewSync(deps);
    // FD-69: expires online booking holds at 10 minutes and nulls their personal fields 24 hours after they close.
    const holds = startHoldSweep(deps);
    // FD-69: texts lead form submissions still pending, every 15 seconds, until their request is 10 minutes old.
    const formSweep = startFormSweep(deps);
    deps.scheduler.start();
    // The app's own timed jobs (jobs.ts), in their list's order; FD-75's daily consent check is the first.
    const started = appJobs.map((startJob) => startJob(deps));
    return {
      async stop() {
        // First: a running tick finishes its sends and their step rows before anything else stops (FD-44).
        await deps.scheduler.stop();
        // A running history stops between days and is saved as interrupted, before the database closes (FD-78).
        await history.stop();
        promises.stop();
        optOuts.stop();
        // Waits for a running round, so its note writes finish before the database closes.
        await callbacks.stop();
        // Waits for a running fill round, so its offer writes finish before the database closes.
        await fills.stop();
        // Waits for a running sweep round, so its call records land before the database closes (FD-64).
        await calls.stop();
        // Waits for a running reviews sync, so its drafts and items land before the database closes (FD-70).
        await reviews.stop();
        holds.stop();
        // Waits for a running round, so its sends and statuses land before the database closes (FD-69).
        await formSweep.stop();
        // Waits for a running sync, so the database outlives it.
        await crm.stop();
        // Last started, first stopped; each waits for a round in flight, so the database outlives it.
        await stopAppJobs(started, deps.log);
      },
    };
  }

  return {
    start() {
      if (live) return;
      if (!booted) {
        booted = true;
        // First: nothing is in flight yet, so every send still reserved was lost with the last process (FD-24).
        deps.log.info({ count: reconcileReservedSends(deps.db) }, 'reconciled reserved sends');
        // For the same reason, every suite run still marked running was lost with it (FD-42).
        deps.log.info({ count: markInterrupted(deps.db) }, 'interrupted suite runs');
        // FD-78: on a fictional Atlantic install with DEMO_HISTORY=on, writes the demo history once, after the first full sync.
        history = startHistoryOnBoot(deps);
      }
      live = startTimers();
    },
    stop() {
      if (stopping) return stopping;
      const timers = live;
      if (!timers) return Promise.resolve();
      stopping = timers.stop().finally(() => {
        live = null;
        stopping = null;
      });
      return stopping;
    },
    running: () => live !== null,
  };
}

/**
 * Shutdown's middle step (main.ts), after the background jobs and the HTTP server and before the database closes.
 * True when the inbound handlers finished in time.
 */
export async function stopForShutdown(deps: AppDeps): Promise<boolean> {
  // First: app.close() has refused new starts; the running suite run stops as shutdown and its last writes land
  // before the database closes (FD-42).
  deps.suiteRunner.stopAll();
  await deps.suiteRunner.idle();
  // The assistant's turns run outside the handlers' signals: their timers are cancelled and running turns aborted
  // first, so none starts while the handlers drain.
  deps.assistantTrigger.stop();
  // WhatsApp inbound stops next and its chats' queues settle, so every message it recorded has queued its handlers
  // before the drain below, and none arrives after it.
  await deps.waSessions.stopAll().catch(() => {});
  // Inbound handlers the webhooks queued finish before the database closes, or are aborted after a bounded wait.
  return drainInbound(deps.log);
}
