import type {
  PortalSource,
  AgentChatObserver,
  AgentPins,
  AiEngine,
  BitrixClient,
  ChatModel,
  Handover,
  Notifier,
  PropertyTools,
  WaSender,
  WaSessions,
} from './contracts.js';
import type { Logger as PinoLogger } from 'pino';
import type { Db } from './db/core.js';
import type { Env } from './env.js';

/** Fastify's pino logger; tests pass a pino instance writing to a capture stream. */
export type Logger = PinoLogger;

/** Portal webhooks service (LD-8). */
export interface Portals {
  /**
   * One delivery whose secret was already verified. Stores synchronously and schedules the rest
   * (Bitrix, delayed opening message) in-process. Returns the HTTP status to answer:
   * 200 new lead or repeated external_id, 202 payload kept in portal_inbox (no parser for its shape yet).
   */
  receive(source: PortalSource, payload: unknown): Promise<{ status: 200 | 202; lead_id: number | null }>;
  /** At startup: retry portal leads with no opening_sent_at or with bitrix_sync_error. */
  resumePending(): Promise<void>;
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
  agentObserver: AgentChatObserver;
  chatModel: ChatModel;
  tools: PropertyTools;
  bitrix: BitrixClient;
  ai: AiEngine;
  handover: Handover;
  pins: AgentPins;
  portals: Portals;
  notifier: Notifier;
}
