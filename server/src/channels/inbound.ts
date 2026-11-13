// Every channel's inbound message goes through here (spec §6.3): recorded through the conversation core, then, when it
// is new, handed to the inbound handlers in order. The handlers run on a queue per conversation, so one patient's
// messages are handled in arrival order, and the webhook that delivered the message answers without waiting for them.
// Each handler has a deadline, so one that never settles cannot hold its conversation, and shutdown waits a bounded
// time before aborting what still runs.

import { assistantTriggerHandler } from '../assistant/trigger.js';
import { recordInbound } from '../conversations/core.js';
import type { InboundResult } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps, Logger } from '../deps.js';
import { optOutHandler } from '../gate/optOut.js';
import type { NormalizedInbound } from './types.js';

export interface InboundHandler {
  /** a plain key, for the log */
  name: string;
  /** 'stop' ends the chain for this message. The signal aborts at the handler's deadline and on abortInbound(). */
  run(deps: AppDeps, inbound: NormalizedInbound, result: InboundResult, signal: AbortSignal): Promise<void | 'stop'>;
}

/** Each handler's time, above FD-30's 60-s assistant turn. Past it the handler's signal aborts and the chain goes on. */
export const INBOUND_HANDLER_DEADLINE_MS = 120_000;
/** How long shutdown waits for the queued handlers before it aborts them. */
export const INBOUND_SHUTDOWN_WAIT_MS = 10_000;

/** Tests only: production never passes it. */
export interface InboundTestLimits {
  handlerDeadlineMs?: number;
  shutdownWaitMs?: number;
}

// One entry per line, run in order. FD-16 adds STOP/START; FD-30 identification. The assistant trigger (FD-22) stays
// last: it answers at once, and the turn it schedules runs after the handlers, under the trigger's own signal.
export const INBOUND_HANDLERS: readonly InboundHandler[] = [
  optOutHandler,
  assistantTriggerHandler,
];

// The tail of each conversation's queue, per database (tests run several apps in one process).
const tails = new WeakMap<Db, Map<number, Promise<void>>>();
const running = new Set<Promise<void>>();
// One per queued message, until its handlers are done: abortInbound() aborts them all.
const chains = new Set<AbortController>();
const ABORTED = Symbol('aborted');

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

async function runHandlers(
  deps: AppDeps,
  inbound: NormalizedInbound,
  result: InboundResult,
  handlers: readonly InboundHandler[],
  chain: AbortSignal,
  deadlineMs: number,
): Promise<void> {
  const ids = { conversation_id: result.conversation.id, message_id: result.message?.id ?? null };
  for (const handler of handlers) {
    // Shutdown aborted this message: nothing more starts.
    if (chain.aborted) return;
    const deadline = new AbortController();
    const signal = AbortSignal.any([chain, deadline.signal]);
    // Listening before the handler starts, so the abort wins over whatever the handler does when it sees it.
    const stopped = new Promise<typeof ABORTED>((resolve) => signal.addEventListener('abort', () => resolve(ABORTED), { once: true }));
    const timer = setTimeout(() => deadline.abort(), deadlineMs);
    try {
      // A handler that answers after its signal aborted is not heard: its late result is ignored.
      const outcome = await Promise.race([handler.run(deps, inbound, result, signal), stopped]);
      if (outcome === ABORTED) {
        if (!deadline.signal.aborted) {
          deps.log.warn({ handler: handler.name, ...ids }, 'handler_aborted');
          return;
        }
        // As after a throw: logged by name, and the next handler runs.
        deps.log.error({ handler: handler.name, ...ids }, 'handler_timeout');
      } else if (outcome === 'stop') {
        return;
      }
    } catch (err) {
      // The name and the class only: a handler's error message may quote the patient.
      deps.log.error({ handler: handler.name, ...ids, err_class: classOf(err) }, 'inbound handler failed');
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Records the message (a provider id already in the conversation writes nothing) and, for a new one, queues the
 * handlers behind any still running for the same conversation. Answers once the message is recorded.
 */
export function handleInbound(
  deps: AppDeps,
  inbound: NormalizedInbound,
  handlers: readonly InboundHandler[] = INBOUND_HANDLERS,
  testLimits?: InboundTestLimits,
): InboundResult {
  const result = recordInbound(deps.db, {
    channel: inbound.channel,
    address: inbound.from,
    body: inbound.body,
    subject: inbound.subject,
    media: inbound.media,
    provider_message_id: inbound.provider_message_id,
    ...(inbound.kind !== undefined ? { kind: inbound.kind } : {}),
  });
  if (result.duplicate || handlers.length === 0) return result;

  let queues = tails.get(deps.db);
  if (!queues) tails.set(deps.db, (queues = new Map()));
  const id = result.conversation.id;
  const before = queues.get(id) ?? Promise.resolve();
  const chain = new AbortController();
  const deadlineMs = testLimits?.handlerDeadlineMs ?? INBOUND_HANDLER_DEADLINE_MS;
  const job: Promise<void> = before.then(() => runHandlers(deps, inbound, result, handlers, chain.signal, deadlineMs));
  queues.set(id, job);
  running.add(job);
  chains.add(chain);
  void job.finally(() => {
    running.delete(job);
    chains.delete(chain);
    // The queue is empty once its tail is done; a later message starts a new one.
    if (queues.get(id) === job) queues.delete(id);
  });
  return result;
}

/**
 * True once every queued handler has finished, including any queued while waiting (tests, shutdown); false when
 * `timeoutMs` passes first.
 */
export async function inboundIdle(timeoutMs?: number): Promise<boolean> {
  const idle = (async () => {
    while (running.size > 0) await Promise.allSettled([...running]);
    return true;
  })();
  if (timeoutMs === undefined) return idle;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)));
  try {
    return await Promise.race([idle, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Aborts every running handler's signal; the queued messages' handlers then never start. */
export function abortInbound(): void {
  for (const chain of chains) chain.abort();
}

/**
 * Shutdown's step (main.ts): waits for the queued handlers, at most INBOUND_SHUTDOWN_WAIT_MS, then aborts what still
 * runs and logs it. True when they finished in time.
 */
export async function drainInbound(log: Logger, testLimits?: InboundTestLimits): Promise<boolean> {
  if (await inboundIdle(testLimits?.shutdownWaitMs ?? INBOUND_SHUTDOWN_WAIT_MS)) return true;
  const count = running.size;
  abortInbound();
  log.warn({ running: count }, 'inbound_idle_timeout');
  return false;
}
