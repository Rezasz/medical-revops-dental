import { createAssistantTrigger } from '../assistant/trigger.js';
import { drainInbound } from '../channels/inbound.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { gateIdle } from '../gate/gate.js';

// The demo reset's pause (FD-87): the app stops taking work, waits for what it already took, and later starts again.

/** The pause did not reach quiet within its bound: a request or a send was still in flight. The reset fails `busy`. */
export class QuiesceBusyError extends Error {
  readonly code = 'busy' as const;
  constructor() {
    super('the app did not go quiet in time');
    this.name = 'QuiesceBusyError';
  }
}

/**
 * Whether maintenance refuses a request: every route under /api/ and /webhooks/ but the progress poll, the health check
 * and the auth routes. Decided on the matched route's pattern and the method, never the raw URL (as http.ts isApiRoute):
 * an unmatched path has no pattern, keeps its 404 and is never refused.
 */
export function maintenanceRefuses(method: string, routeUrl: string | undefined): boolean {
  if (routeUrl === undefined) return false;
  if (!routeUrl.startsWith('/api/') && !routeUrl.startsWith('/webhooks/')) return false;
  if (routeUrl.startsWith('/api/auth/')) return false;
  if ((method === 'GET' || method === 'HEAD') && (routeUrl === '/api/demo/reset' || routeUrl === '/api/health')) return false;
  return true;
}

// The admitted requests on routes maintenance would refuse, per database (tests run several apps in one process).
const inFlight = new WeakMap<Db, number>();

export function requestStarted(db: Db): void {
  inFlight.set(db, (inFlight.get(db) ?? 0) + 1);
}

export function requestEnded(db: Db): void {
  inFlight.set(db, Math.max(0, (inFlight.get(db) ?? 0) - 1));
}

export function requestsInFlight(db: Db): number {
  return inFlight.get(db) ?? 0;
}

export interface Quiesce {
  /** Maintenance on, the jobs, the assistant and inbound stopped, and no request or send in flight; or throws QuiesceBusyError, after resuming. */
  pause(): Promise<void>;
  /** The assistant, the jobs, then maintenance off. A no-op unless paused, so a failure path may call it again. */
  resume(): void;
}

const POLL_MS = 10;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `limits` is a test seam: `pauseMs` is the one bound, 30 s by default, for the requests and the sends together. */
export function createQuiesce(deps: AppDeps, limits: { pauseMs?: number } = {}): Quiesce {
  const pauseMs = limits.pauseMs ?? 30_000;
  let paused = false;

  function resume(): void {
    if (!paused) return;
    paused = false;
    // The stopped trigger is final: every caller reads deps.assistantTrigger at call time, so a new one takes over.
    deps.assistantTrigger = createAssistantTrigger(deps);
    deps.jobs.start();
    deps.maintenance = false;
  }

  async function quiet(): Promise<void> {
    // performance.now(): a duration, not a date, so the test clock never freezes the bound.
    const deadline = performance.now() + pauseMs;
    const left = (): number => Math.max(0, deadline - performance.now());
    for (;;) {
      while (requestsInFlight(deps.db) > 0) {
        if (left() === 0) throw new QuiesceBusyError();
        await sleep(POLL_MS);
      }
      if (!(await gateIdle(left()))) throw new QuiesceBusyError();
      // A request the hooks admitted just before maintenance went on is counted within this turn: look once more after it.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (requestsInFlight(deps.db) === 0) return;
    }
  }

  return {
    async pause() {
      if (paused) return;
      paused = true;
      deps.maintenance = true;
      try {
        // Waits for a running CRM sync and for the scheduler's tick.
        await deps.jobs.stop();
        deps.assistantTrigger.stop();
        await drainInbound(deps.log);
        await quiet();
      } catch (err) {
        deps.log.warn({ err_class: err instanceof Error ? err.constructor.name : typeof err, requests: requestsInFlight(deps.db) }, 'reset pause failed');
        resume();
        throw err;
      }
    },
    resume,
  };
}
