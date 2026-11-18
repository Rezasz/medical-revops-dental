import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authCookie, captureLogger, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { buildApp } from '../app.js';
import { handleInbound, inboundIdle, type InboundHandler } from '../channels/inbound.js';
import type { ChannelProvider } from '../channels/types.js';
import { recordInbound } from '../conversations/core.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { sendThroughGate } from '../gate/gate.js';
import { setClockForTests } from '../lib/clock.js';
import type { AppJob } from '../jobs.js';
import { createBackgroundJobs, type BackgroundJobs } from '../services.js';
import { createScheduler } from '../workflows/scheduler.js';
import { insertWorkflow } from '../workflows/store.js';
import type { PatternEngine } from '../workflows/types.js';
import { createQuiesce, maintenanceRefuses, QuiesceBusyError, requestEnded, requestsInFlight, requestStarted } from './quiesce.js';

// Fictional patient and an invented number.
const PHONE = '+16025550142';
/** Tuesday 2026-11-10, 10:00 in Phoenix: inside the send window. */
const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00');

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

interface Rig {
  deps: TestDeps;
  tmp: TmpDb;
  /** what the fakes were asked, in order */
  order: string[];
  jobs: BackgroundJobs & { starts: number; stops: number };
  /** the maintenance flag as each job call saw it */
  seen: { start: boolean[]; stop: boolean[] };
}

const open: { tmps: TmpDb[]; apps: FastifyInstance[]; releases: (() => void)[] } = { tmps: [], apps: [], releases: [] };
afterEach(async () => {
  for (const release of open.releases.splice(0)) release();
  await inboundIdle();
  for (const app of open.apps.splice(0)) await app.close();
  for (const t of open.tmps.splice(0)) t.cleanup();
  setClockForTests(null);
});

/** The deps over a real database, with jobs and a trigger that record their calls. */
function rig(log = captureLogger().log): Rig {
  setClockForTests(() => TUESDAY_10);
  const order: string[] = [];
  const seen = { start: [] as boolean[], stop: [] as boolean[] };
  let running = false;
  let ref: { deps: TestDeps } | null = null;
  const jobs = {
    starts: 0,
    stops: 0,
    start() {
      jobs.starts += 1;
      seen.start.push(ref?.deps.maintenance ?? false);
      order.push('jobs.start');
      running = true;
    },
    async stop() {
      jobs.stops += 1;
      seen.stop.push(ref?.deps.maintenance ?? false);
      order.push('jobs.stop');
      running = false;
    },
    running: () => running,
  };
  const { deps, tmp } = makeDeps({ jobs, log });
  deps.assistantTrigger = { ...deps.assistantTrigger, stop: () => void order.push('trigger.stop') };
  ref = { deps };
  open.tmps.push(tmp);
  return { deps, tmp, order, jobs, seen };
}

/** A WhatsApp stand-in whose provider call stays open until the test lets it go. */
function holdSends(deps: TestDeps): () => void {
  const held = deferred();
  open.releases.push(held.resolve);
  const wa: ChannelProvider = {
    channel: 'whatsapp',
    integrationId: 0,
    from: '+16025550100',
    async send() {
      await held.promise;
      return { provider_message_id: 'wa_held' };
    },
  };
  const inner = deps.channels;
  deps.channels = { forChannel: (c) => (c === 'whatsapp' ? wa : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
  return held.resolve;
}

/** Starts one send on a WhatsApp thread and returns once its reservation is written. */
function startHeldSend(deps: TestDeps): Promise<unknown> {
  const staff = seedAgent(deps.db, { first_name: 'Quillon', last_name: 'Varrow', email: 'quillon.varrow@example.com', whatsapp: '+16025550171' });
  addToDemoAllowlist(deps.db, { phone: PHONE, label: 'Demo phone' }, null);
  const id = recordInbound(deps.db, { channel: 'whatsapp', address: PHONE, body: 'Can I move my cleaning?', subject: null, provider_message_id: 'wa_in1' }).conversation.id;
  const flying = sendThroughGate(deps, { conversationId: id, content: { body: 'Friday at 9 is open.' }, author: { kind: 'staff', id: staff.id }, kind: 'reply' });
  expect(deps.db.prepare('SELECT outcome FROM send_log WHERE conversation_id = ?').pluck().get(id)).toBe('reserved');
  return flying;
}

describe('the demo reset pauses and resumes the app', () => {
  it('pause stops the jobs, the trigger and inbound, and waits for requests and sends', async () => {
    const r = rig();
    const release = holdSends(r.deps);
    const flying = startHeldSend(r.deps);
    // A request still in flight, and an inbound handler that takes a moment.
    requestStarted(r.deps.db);
    const slow: InboundHandler = {
      name: 'slow',
      async run() {
        await sleep(80);
        r.order.push('inbound.done');
      },
    };
    handleInbound(r.deps, { channel: 'sms', from: '+16025550143', to: '+16025550100', body: 'Hola', subject: null, media: [], provider_message_id: 'sms_q1', received_at: '2026-11-10T17:00:00.000Z' }, [slow]);

    const q = createQuiesce(r.deps);
    let settled = false;
    const paused = q.pause().then(() => void (settled = true));
    // Maintenance is on at once; the jobs and the trigger are stopped; inbound drains.
    await sleep(150);
    expect(r.deps.maintenance).toBe(true);
    expect(r.order).toEqual(['jobs.stop', 'trigger.stop', 'inbound.done']);
    // The request and the send still hold the pause.
    expect(settled).toBe(false);
    requestEnded(r.deps.db);
    await sleep(60);
    expect(settled).toBe(false);
    release();
    await flying;
    await paused;
    expect(settled).toBe(true);
    // The jobs were stopped with maintenance already on, and nothing started them again.
    expect(r.seen.stop).toEqual([true]);
    expect(r.jobs.starts).toBe(0);
    expect(requestsInFlight(r.deps.db)).toBe(0);
  });

  it('resume starts them again', async () => {
    const r = rig();
    const q = createQuiesce(r.deps);
    await q.pause();
    const stopped = r.deps.assistantTrigger;
    q.resume();
    // A new trigger (the stopped one is final), the jobs started while maintenance still holds, then maintenance off.
    expect(r.deps.assistantTrigger).not.toBe(stopped);
    expect('heard' in r.deps.assistantTrigger).toBe(false);
    expect(r.order).toEqual(['jobs.stop', 'trigger.stop', 'jobs.start']);
    expect(r.seen.start).toEqual([true]);
    expect(r.deps.maintenance).toBe(false);
    expect(r.jobs.running()).toBe(true);
  });

  it('a send stuck past 30 s fails the reset busy with nothing cleared', async () => {
    const r = rig();
    holdSends(r.deps);
    const flying = startHeldSend(r.deps);
    const before = r.deps.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get();
    expect(before).toBeGreaterThan(0);
    // The test seam stands in for the 30 s.
    const q = createQuiesce(r.deps, { pauseMs: 120 });
    const err = await q.pause().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QuiesceBusyError);
    expect(err).toMatchObject({ code: 'busy' });
    // It resumed before it threw: maintenance off, the jobs and a new trigger running, and nothing was deleted.
    expect(r.deps.maintenance).toBe(false);
    expect(r.order).toEqual(['jobs.stop', 'trigger.stop', 'jobs.start']);
    expect(r.jobs.running()).toBe(true);
    expect(r.deps.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(before);
    expect(r.deps.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(1);
    open.releases.at(-1)?.();
    await flying;
  });

  it('resume does nothing unless paused, so a failure path may call it after the pause already did', async () => {
    const r = rig();
    const q = createQuiesce(r.deps, { pauseMs: 60 });
    // Never paused: nothing starts and no trigger is replaced.
    const before = r.deps.assistantTrigger;
    q.resume();
    expect(r.deps.assistantTrigger).toBe(before);
    expect(r.jobs.starts).toBe(0);
    // A pause that failed busy resumed itself; a second resume changes nothing.
    requestStarted(r.deps.db);
    await q.pause().catch(() => {});
    const after = r.deps.assistantTrigger;
    q.resume();
    expect(r.deps.assistantTrigger).toBe(after);
    expect(r.jobs.starts).toBe(1);
    requestEnded(r.deps.db);
  });

  it('a request stuck past the bound fails the pause busy as well, and the bound is shared with the sends', async () => {
    const r = rig();
    requestStarted(r.deps.db);
    const q = createQuiesce(r.deps, { pauseMs: 100 });
    const err = await q.pause().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(QuiesceBusyError);
    expect(r.deps.maintenance).toBe(false);
    expect(r.jobs.running()).toBe(true);
    requestEnded(r.deps.db);
    expect(requestsInFlight(r.deps.db)).toBe(0);
    // The counter is per database: another database's requests never hold this pause.
    const other = rig();
    requestStarted(other.deps.db);
    await createQuiesce(r.deps, { pauseMs: 100 }).pause();
    requestEnded(other.deps.db);
  });
});

describe('maintenance on the app', () => {
  /** The real app, plus one route the test holds: `/api/_held` waits on its gate. */
  async function boot(): Promise<{ app: FastifyInstance; deps: TestDeps; cookie: string; hold: ReturnType<typeof deferred>; entered: ReturnType<typeof deferred> }> {
    const { deps, tmp } = makeDeps();
    open.tmps.push(tmp);
    const app = await buildApp(deps);
    open.apps.push(app);
    const hold = deferred();
    const entered = deferred();
    open.releases.push(hold.resolve);
    app.get('/api/_held', async () => {
      entered.resolve();
      await hold.promise;
      return { ok: true };
    });
    await app.ready();
    return { app, deps, cookie: authCookie(app, deps.db, { role: 'admin' }), hold, entered };
  }

  it('while resetting, API routes and webhooks answer 503 except the allowed ones', async () => {
    const { app, deps, cookie } = await boot();
    const hit = async (method: 'GET' | 'POST', url: string, payload?: object): Promise<{ status: number; body: unknown }> => {
      const res = await app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    // Before maintenance, nothing answers 503 resetting.
    expect((await hit('GET', '/api/audit')).status).toBe(200);
    expect((await hit('POST', '/webhooks/sms/mock', {})).status).not.toBe(503);

    deps.maintenance = true;
    const resetting = { status: 503, body: { error: 'resetting' } };
    expect(await hit('GET', '/api/audit')).toEqual(resetting);
    expect(await hit('POST', '/api/staff', {})).toEqual(resetting);
    // Both webhook families, signed or not: the mocks' outbox retries them later.
    expect(await hit('POST', '/webhooks/sms/mock', {})).toEqual(resetting);
    expect(await hit('POST', '/webhooks/email/mock', {})).toEqual(resetting);
    expect(await hit('POST', '/webhooks/connectors/ads/mock', {})).toEqual(resetting);
    // The decision follows the matched route: a percent-escaped path reaches the same route and gets the same answer.
    expect(await hit('GET', '/%61pi/audit')).toEqual(resetting);
    // The reset's own POST is refused (a second reset is the route's 409, not a pass-through); the progress poll is not.
    expect(await hit('POST', '/api/demo/reset', { confirm: 'RESET' })).toEqual(resetting);
    expect(await hit('GET', '/api/demo/reset')).toMatchObject({ status: 200, body: { reset: { state: 'none' } } });
    // Health, and the auth routes (a signed-in page reads who it is, and can sign out).
    expect(await hit('GET', '/api/health')).toMatchObject({ status: 200, body: { ok: true } });
    expect((await hit('GET', '/api/auth/me')).status).toBe(200);
    expect((await hit('POST', '/api/auth/logout')).status).toBe(200);
    // An unmatched path keeps its 404, and a page load keeps the SPA's answer.
    expect((await hit('GET', '/api/nothing-here')).status).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).not.toBe(503);

    // Off again: the same routes answer as before (the logout above ended that session, so a new one).
    deps.maintenance = false;
    const again = await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie: authCookie(app, deps.db, { role: 'admin' }) } });
    expect(again.statusCode).toBe(200);
  });

  it('maintenance answers before the Origin check, and carries the server time header', async () => {
    const { app, deps, cookie } = await boot();
    deps.maintenance = true;
    const res = await app.inject({ method: 'POST', url: '/api/staff', headers: { cookie, origin: 'https://elsewhere.example', host: 'app.example' }, payload: {} });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'resetting' });
    expect(res.headers['x-server-time']).toBeTypeOf('string');
  });

  it('the request counter counts admitted requests until their response closes, per database', async () => {
    const { app, deps, cookie, hold, entered } = await boot();
    expect(requestsInFlight(deps.db)).toBe(0);
    const held = app.inject({ method: 'GET', url: '/api/_held', headers: { cookie } });
    await entered.promise;
    expect(requestsInFlight(deps.db)).toBe(1);
    // Routes maintenance never refuses are not counted, so the pause never waits for the progress poll.
    await app.inject({ method: 'GET', url: '/api/health' });
    await app.inject({ method: 'GET', url: '/api/demo/reset', headers: { cookie } });
    expect(requestsInFlight(deps.db)).toBe(1);
    // A request maintenance refused was never admitted: it is not counted either.
    deps.maintenance = true;
    expect((await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } })).statusCode).toBe(503);
    expect(requestsInFlight(deps.db)).toBe(1);
    // Down once, when its response closes.
    hold.resolve();
    expect((await held).statusCode).toBe(200);
    expect(requestsInFlight(deps.db)).toBe(0);
    deps.maintenance = false;
    await app.inject({ method: 'GET', url: '/api/audit', headers: { cookie } });
    expect(requestsInFlight(deps.db)).toBe(0);
  });

  it('which routes maintenance refuses is decided on the matched pattern and the method', () => {
    expect(maintenanceRefuses('GET', '/api/audit')).toBe(true);
    expect(maintenanceRefuses('POST', '/api/demo/reset')).toBe(true);
    expect(maintenanceRefuses('GET', '/api/demo/reset')).toBe(false);
    expect(maintenanceRefuses('HEAD', '/api/demo/reset')).toBe(false);
    expect(maintenanceRefuses('DELETE', '/api/demo/reset')).toBe(true);
    expect(maintenanceRefuses('GET', '/api/health')).toBe(false);
    expect(maintenanceRefuses('POST', '/api/health')).toBe(true);
    expect(maintenanceRefuses('POST', '/api/auth/staff/login')).toBe(false);
    expect(maintenanceRefuses('GET', '/api/auth/me')).toBe(false);
    expect(maintenanceRefuses('POST', '/webhooks/sms/mock')).toBe(true);
    expect(maintenanceRefuses('POST', '/webhooks/connectors/:role/mock')).toBe(true);
    // Not an API or webhook route: a page, a static file, or no match at all.
    expect(maintenanceRefuses('GET', '/inbox')).toBe(false);
    expect(maintenanceRefuses('GET', undefined)).toBe(false);
    // A prefix is not a path segment.
    expect(maintenanceRefuses('POST', '/api/authentic')).toBe(true);
  });
});

describe('the background jobs that start again', () => {
  it('the first start runs the boot steps and a later one does not; stop stops the app jobs in reverse', async () => {
    const cap = captureLogger();
    const deps = rig(cap.log).deps;
    const order: string[] = [];
    const appJob = (name: string) => (): AppJob => {
      order.push(`start ${name}`);
      return { stop: async () => void order.push(`stop ${name}`) };
    };
    const jobs = createBackgroundJobs(deps, { appJobs: [appJob('a'), appJob('b')] });
    expect(jobs.running()).toBe(false);
    await jobs.stop();
    expect(order).toEqual([]);

    jobs.start();
    expect(jobs.running()).toBe(true);
    // A second start while running starts nothing twice.
    jobs.start();
    expect(order).toEqual(['start a', 'start b']);
    await jobs.stop();
    expect(jobs.running()).toBe(false);
    // Last started, first stopped.
    expect(order).toEqual(['start a', 'start b', 'stop b', 'stop a']);

    // A send reserved while the app is paused is nothing a boot lost: the second start leaves it for its own provider call.
    const release = holdSends(deps);
    const flying = startHeldSend(deps);
    jobs.start();
    expect(deps.db.prepare('SELECT outcome FROM send_log').pluck().all()).toEqual(['reserved']);
    expect(order.slice(4)).toEqual(['start a', 'start b']);
    release();
    await flying;
    await jobs.stop();
    expect(order.slice(6)).toEqual(['stop b', 'stop a']);
    // The boot steps ran once, at the first start.
    const said = (msg: string): number => cap.lines().filter((l) => l.msg === msg).length;
    expect(said('reconciled reserved sends')).toBe(1);
    expect(said('interrupted suite runs')).toBe(1);
  });

  it('a stop that throws in an app job still stops the rest, and the jobs can start again', async () => {
    const r = rig();
    const order: string[] = [];
    const jobs = createBackgroundJobs(r.deps, {
      appJobs: [
        () => ({ stop: () => void order.push('stop a') }),
        () => ({
          stop: () => {
            throw new Error('stuck');
          },
        }),
      ],
    });
    jobs.start();
    await jobs.stop();
    expect(order).toEqual(['stop a']);
    expect(jobs.running()).toBe(false);
    jobs.start();
    expect(jobs.running()).toBe(true);
    await jobs.stop();
  });

  it('after the reset pauses and resumes the app, the workflow scheduler runs its workflows again (FD-157)', async () => {
    const r = rig();
    insertWorkflow(r.deps.db, { key: 'wf_probe', name: 'Probe', description: '', pattern: 'exception', kind: null, status: 'on', seeded: false, banner: null }, {}, { kind: 'system' });
    const aborted: boolean[] = [];
    const engine: PatternEngine<Record<string, never>> = {
      pattern: 'exception',
      settings: z.strictObject({}),
      async tick(_deps, _wf, _at, _budget, signal) {
        aborted.push(signal.aborted);
      },
      live: () => {
        throw new Error('unused');
      },
    };
    // The real scheduler and background jobs, as main.ts wires them; the reset's pause stops them and resume starts them.
    r.deps.scheduler = createScheduler(r.deps, { engines: [engine as PatternEngine] });
    r.deps.jobs = createBackgroundJobs(r.deps, { appJobs: [] });
    r.deps.jobs.start();
    const q = createQuiesce(r.deps);
    await q.pause();
    q.resume();
    try {
      expect(r.deps.jobs.running()).toBe(true);
      expect(await r.deps.scheduler.tick()).toMatchObject({ workflows: 1 });
      expect(aborted).toEqual([false]);
    } finally {
      await r.deps.jobs.stop();
    }
  });
});
