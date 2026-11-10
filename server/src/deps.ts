import type {
  AgentPins,
  AiEngine,
  ChatModel,
  Handover,
  Notifier,
  WaSender,
  WaSessions,
} from './contracts.js';
import type { Logger as PinoLogger } from 'pino';
import type { ChannelRegistry } from './channels/registry.js';
import type { ConnectorRegistry } from './connectors/registry.js';
import type { Db } from './db/core.js';
import type { Env } from './env.js';

/** Fastify's pino logger; tests pass a pino instance writing to a capture stream. */
export type Logger = PinoLogger;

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
  ai: AiEngine;
  handover: Handover;
  pins: AgentPins;
  notifier: Notifier;
}
