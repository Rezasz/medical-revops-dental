import type {
  AgentPins,
  ChatModel,
  HandoffOffer,
  Notifier,
  ReplyResponder,
  TurnHint,
  WaSender,
  WaSessions,
} from './contracts.js';
import type { Logger as PinoLogger } from 'pino';
import type { AssistantService, AssistantTrigger } from './assistant/trigger.js';
import type { ChannelRegistry } from './channels/registry.js';
import type { ConnectorRegistry } from './connectors/registry.js';
import type { Db } from './db/core.js';
import type { Env } from './env.js';
import type { SuiteRunner } from './suites/runner.js';
import type { Scheduler } from './workflows/types.js';

/** Fastify's pino logger; tests pass a pino instance writing to a capture stream. */
export type Logger = PinoLogger;

/**
 * The background jobs as one handle: main.ts starts them once, and the demo reset stops them and starts them again
 * (FD-87). Declared here, with the other types a service reads from deps, so a package that only reads deps.ts does not
 * pull services.ts and the whole server with it; services.ts re-exports it and builds it.
 */
export interface BackgroundJobs {
  start(): void;
  stop(): Promise<void>;
  /** true from `start()` until `stop()` has finished */
  running(): boolean;
}

/**
 * Everything a route or service may use.
 * Service factories (createX(deps)) receive this one shared object and must read other services
 * from it at call time, never destructure them at construction: main.ts fills it in one pass.
 * Built once in main.ts (real) or test/helpers.ts (fakes) and passed to buildApp.
 * Services reach each other only through these interfaces.
 */
export interface AppDeps {
  env: Env;
  db: Db;
  log: Logger;
  waSessions: WaSessions;
  waSender: WaSender;
  chatModel: ChatModel;
  connectors: ConnectorRegistry;
  channels: ChannelRegistry;
  /** the assistant's turn over a conversation, and its dry run (FD-30) */
  assistant: AssistantService;
  /** runs the assistant after an inbound message, one turn per conversation at a time (FD-22) */
  assistantTrigger: AssistantTrigger;
  pins: AgentPins;
  notifier: Notifier;
  /** FD-30 rule 2: answer a reply to an offer the practice made (FD-31, FD-32, FD-69). None when unset. */
  replyResponders?: readonly ReplyResponder[];
  /** FD-30 rule 2: replace a card's fixed message (FD-32's callback offer). None when unset. */
  handoffOffers?: readonly HandoffOffer[];
  /** FD-30 rule 3: name a scenario the classifier could not place (FD-44). None when unset. */
  turnHints?: readonly TurnHint[];
  /** replays test suites through the dry run, one run per install (FD-42) */
  suiteRunner: SuiteRunner;
  /** the workflow scheduler: ticks the `on` workflows every 30 s once started (FD-44) */
  scheduler: Scheduler;
  /** the timers and the scheduler; the demo reset stops them and starts them again (FD-87) */
  jobs: BackgroundJobs;
  /** true while the demo reset runs: every /api/ and /webhooks/ request but a few answers 503 `resetting` (FD-87) */
  maintenance: boolean;
}
