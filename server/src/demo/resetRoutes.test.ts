import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { addCrmPatient, authCookie, captureLogger, seedAgent, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import { openHistoryRig, type HistoryRig } from '../../test/history-rig.js';
import { buildApp } from '../app.js';
import type { DemoResetView, SessionUser } from '../contracts.js';
import { crmLock } from '../crm/store.js';
import type { Db } from '../db/core.js';
import type { Env } from '../env.js';
import { demoOffsetMs, setDemoOffsetMs } from '../lib/clock.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { syncState as visibilitySyncState } from '../visibility/store.js';
import { ATLANTIC_STAFF } from '../seed/atlantic.js';
import type { BackgroundJobs } from '../services.js';
import { runningHistory } from './history/live.js';
import { requestEnded, requestStarted } from './quiesce.js';
import { historyAvailability, historyState, stopHistory } from './history/run.js';
import { nightAvailability } from './night.js';
import { markResetInterrupted, resetState, startDemoReset } from './reset.js';
import { clearResetStep, resetStepOf, setResetStep } from './resetLock.js';

// The reset's run and its routes (FD-87 Part 3): a real database, the in-process mock Dentrix with the mirror synced, the
// clock frozen at Tuesday 10:00 in the practice's zone, and a forwarding stand-in in front of the mocks' admin routes that
// records what the reset asked of them, and the step it was at when it asked. Every number and name is invented.

const DAY = 86_400_000;
const LIVE = '+16025550199';
const LIVE_TEXT = 'Invented question about a cleaning';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const count = (db: Db, sql: string): number => db.prepare(sql).pluck().get() as number;

let rig: HistoryRig;
beforeAll(async () => {
  rig = await openHistoryRig();
}, 120_000);
afterAll(async () => {
  await rig?.close();
});

// ───────────── the stand-in for the mocks' admin routes ─────────────

interface AdminHit {
  path: string;
  body: unknown;
  /** the reset's step when the request arrived */
  step: DemoResetView['step'];
  maintenance: boolean;
  /** conversations in the database when the request arrived */
  conversations: number;
  auth: string | undefined;
}
interface AdminProxy {
  url: string;
  hits: AdminHit[];
  /** holds the answer to the first /admin/reset until released */
  hold(): () => void;
  close(): Promise<void>;
}
/** Forwards to the real in-process mocks, and records each admin request with what the app looked like at that moment. */
async function adminProxy(target: string, deps: () => TestDeps): Promise<AdminProxy> {
  const hits: AdminHit[] = [];
  let gate: Promise<void> | null = null;
  const releases: (() => void)[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const d = deps();
      hits.push({
        path: req.url ?? '',
        body: text === '' ? null : JSON.parse(text),
        step: resetState(d.db).step,
        maintenance: d.maintenance,
        conversations: count(d.db, 'SELECT COUNT(*) FROM conversations'),
        auth: req.headers.authorization,
      });
      void (async () => {
        if (req.url === '/admin/reset' && gate) await gate;
        const upstream = await fetch(new URL(req.url ?? '', target), {
          method: req.method ?? 'POST',
          headers: { ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}), ...(text === '' ? {} : { 'content-type': 'application/json' }) },
          ...(text === '' ? {} : { body: text }),
        });
        res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(await upstream.text());
      })().catch(() => res.writeHead(502).end());
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    hold() {
      let release!: () => void;
      gate = new Promise<void>((resolve) => (release = resolve));
      releases.push(release);
      return release;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const r of releases) r();
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

// ───────────── one install per test ─────────────

interface JobCall {
  call: 'start' | 'stop';
  step: DemoResetView['step'];
  maintenance: boolean;
  conversations: number;
  /** what the seeding steps write, counted when the call was made */
  sitePages: number;
  siteForms: number;
  agents: number;
  /** the stale patient the full sync removes */
  stalePatients: number;
}
interface Install {
  deps: TestDeps;
  db: Db;
  admin: { id: number };
  user: SessionUser;
  proxy: AdminProxy;
  jobs: JobCall[];
  logs: CapturedLog;
  app: FastifyInstance | null;
  cookie(kind: 'owner' | 'admin' | 'staff'): string;
}

const open: { installs: { install: Install; cleanup(): Promise<void> }[] } = { installs: [] };
afterEach(async () => {
  vi.useRealTimers();
  for (const { install, cleanup } of open.installs.splice(0)) {
    await install.proxy.close();
    // A reset still running writes to the database: let it finish before the file goes
    await settled(install.db).catch(() => undefined);
    await install.app?.close();
    await cleanup();
  }
  clearAllResetSteps();
  setDemoOffsetMs(0);
});
const lockedDbs: Db[] = [];
function clearAllResetSteps(): void {
  for (const db of lockedDbs.splice(0)) clearResetStep(db);
}

/** The reset's view once it is no longer `running`, polled (a test never waits on a fixed delay). */
async function settled(db: Db, ms = 150_000): Promise<DemoResetView> {
  const until = performance.now() + ms;
  for (;;) {
    const view = resetState(db);
    if (view.state !== 'running') return view;
    if (performance.now() > until) throw new Error('the reset did not settle');
    await sleep(20);
  }
}
/** Polls until `test` holds. */
async function until(test: () => boolean, what: string, ms = 20_000): Promise<void> {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** With the timers faked, moves them on (a lock's 10 s wait and a retry's pause take no time) until `test` holds. */
async function advanceUntil(test: () => boolean, what: string): Promise<void> {
  for (let n = 0; n < 400; n += 1) {
    if (test()) return;
    await vi.advanceTimersByTimeAsync(2_500);
    // Real I/O (the mocks, the database) happens between the moves
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out advancing for ${what}`);
}
const logged = (i: { logs: CapturedLog }, msg: string): number => i.logs.lines().filter((l) => l.msg === msg).length;

async function install(opts: { env?: Partial<Env>; mocks?: boolean; app?: boolean } = {}): Promise<Install> {
  const logs = captureLogger();
  const f = rig.fresh({ log: logs, ...(opts.env ? { env: opts.env } : {}) });
  const { deps } = f;
  const { db } = deps;
  lockedDbs.push(db);
  const admin = seedAgent(db, { first_name: 'Quill', last_name: 'Invented', role: 'admin' });
  const inst = { deps, db, admin, user: { kind: 'staff', staff_id: admin.id, role: 'admin' }, jobs: [], logs, app: null } as unknown as Install;
  inst.proxy = await adminProxy(rig.mocks.url, () => deps);
  // The connectors keep talking to the real mocks; only the app's admin calls go through the stand-in
  if (opts.mocks !== false) deps.env = { ...deps.env, MOCKS_URL: inst.proxy.url, MOCKS_ADMIN_TOKEN: rig.mocks.adminToken };

  const snap = (call: JobCall['call']): JobCall => ({
    call,
    step: resetState(db).step,
    maintenance: deps.maintenance,
    conversations: count(db, 'SELECT COUNT(*) FROM conversations'),
    sitePages: count(db, 'SELECT COUNT(*) FROM site_pages'),
    siteForms: count(db, 'SELECT COUNT(*) FROM site_forms'),
    agents: count(db, 'SELECT COUNT(*) FROM agents'),
    stalePatients: count(db, "SELECT COUNT(*) FROM crm_patients WHERE id = 'stale-invented'"),
  });
  let running = true;
  const jobs: BackgroundJobs = {
    start() {
      inst.jobs.push(snap('start'));
      running = true;
    },
    async stop() {
      inst.jobs.push(snap('stop'));
      running = false;
    },
    running: () => running,
  };
  deps.jobs = jobs;

  // A live thread, with a message and a send record, and a patient the mocks do not hold
  const stamp = '2026-11-10T16:00:00.000Z';
  const conversation = Number(
    db.prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?)`).run(LIVE, stamp, stamp, stamp)
      .lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, body, created_at, updated_at) VALUES (?, 'message', 'in', 'patient', ?, ?, ?)`,
  ).run(conversation, LIVE_TEXT, stamp, stamp);
  db.prepare(
    `INSERT INTO send_log (conversation_id, channel, address_key, kind, author_kind, outcome, practice_day, at) VALUES (?, 'sms', 'live-address-key', 'reply', 'staff', 'sent', '2026-11-10', ?)`,
  ).run(conversation, stamp);
  addCrmPatient(db, { id: 'stale-invented' });

  if (opts.app !== false) {
    inst.app = await buildApp(deps);
    await inst.app.ready();
    const app = inst.app;
    const member = seedAgent(db, { first_name: 'Wren', last_name: 'Invented', role: 'staff' });
    inst.cookie = (kind) => (kind === 'owner' ? authCookie(app, db, { kind: 'owner' }) : kind === 'admin' ? authCookie(app, db, { ...inst.user } as SessionUser) : authCookie(app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }));
  }
  open.installs.push({ install: inst, cleanup: f.cleanup });
  return inst;
}

const post = (i: Install, body: unknown, kind: 'owner' | 'admin' | 'staff' | null = 'admin') =>
  i.app!.inject({ method: 'POST', url: '/api/demo/reset', ...(kind ? { headers: { cookie: i.cookie(kind) } } : {}), payload: body as object });
const get = (i: Install, url: string, kind: 'owner' | 'admin' | 'staff' | null = 'admin') =>
  i.app!.inject({ method: 'GET', url, ...(kind ? { headers: { cookie: i.cookie(kind) } } : {}) });

const SERVICE_ROWS = (db: Db): number => count(db, 'SELECT COUNT(*) FROM conversations');

// ───────────── the tests ─────────────

describe('the demo reset: its run', () => {
  it('the whole reset: clear, mocks, wait for the CRM lock, full sync retrying busy, seeds, resume, history', async () => {
    // INSTALL_PROFILE=atlantic: the seeding step adds the install's staff, which the template does not hold
    const i = await install({ env: { INSTALL_PROFILE: 'atlantic' }, app: false });
    const { deps, db } = i;
    const triggerBefore = deps.assistantTrigger;
    saveDemoOffset(db, 2 * DAY);
    expect(demoOffsetMs()).toBe(2 * DAY);
    const auditFloor = count(db, 'SELECT COALESCE(MAX(id), 0) FROM audit_log');
    const before = { conversations: SERVICE_ROWS(db), sendLog: count(db, 'SELECT COUNT(*) FROM send_log'), agents: count(db, 'SELECT COUNT(*) FROM agents') };
    expect(before.conversations).toBeGreaterThan(0);
    expect([count(db, 'SELECT COUNT(*) FROM site_pages'), count(db, 'SELECT COUNT(*) FROM site_forms')]).toEqual([0, 0]);

    // A CRM run holds the lock, so the reset has to wait for it
    const lock = crmLock(db);
    expect(await lock.acquire(0)).toBe(true);
    const started = startDemoReset(deps, i.user, { history: true }, { pauseMs: 5_000, retryMs: 5, days: 28 });
    expect(started).toMatchObject({ state: 'running', step: 'pausing', history: true, finished_at: null, cleared: null, error_code: null });
    expect(started.started_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

    await until(() => i.proxy.hits.some((h) => h.path === '/admin/clock'), 'the mocks to be reset');
    await until(() => resetState(db).step === 'sync', 'the sync step');
    await sleep(100);
    // Still waiting for the lock: no sync has run, and the stale patient is still there
    expect(resetState(db).step).toBe('sync');
    expect(count(db, "SELECT COUNT(*) FROM crm_patients WHERE id = 'stale-invented'")).toBe(1);

    // Two runs of the sync find the lock taken (its wait is 10 s: the timers are moved on, nothing waits for real)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    lock.release();
    expect(await lock.acquire(0)).toBe(true);
    // The third try is waiting in the lock's queue: it gets the lock the moment it is let go, and the timers are real again before its first request
    await advanceUntil(() => logged(i, 'demo reset sync attempt') === 3, 'the third sync attempt');
    lock.release();
    vi.useRealTimers();

    const view = await settled(db);
    expect(view).toMatchObject({ state: 'done', step: 'done', history: true, error_code: null });
    expect(view.finished_at).toMatch(/^\d{4}-\d\d-\d\dT/);

    // The order the steps ran in, as the mocks and the jobs saw it
    expect(i.jobs.map((j) => [j.call, j.step, j.maintenance])).toEqual([
      ['stop', 'pausing', true],
      ['start', 'resuming', true],
    ]);
    expect(i.proxy.hits.map((h) => [h.path, h.step, h.maintenance])).toEqual([
      ['/admin/reset', 'mocks', true],
      ['/admin/clock', 'mocks', true],
    ]);
    // The clear came first: nothing of ours was left when the mocks were asked, and demo time was back at 0 when their clock was
    expect(i.proxy.hits.map((h) => h.conversations)).toEqual([0, 0]);
    expect(i.proxy.hits.map((h) => h.body)).toEqual([null, { offset_ms: 0 }]);
    expect(i.proxy.hits.every((h) => h.auth === `Bearer ${rig.mocks.adminToken}`)).toBe(true);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'demo_offset_ms'").pluck().get()).toBe('0');
    expect(demoOffsetMs()).toBe(0);
    // Seeds, and the sync, were done before the app started again
    const resumed = i.jobs[1]!;
    expect(resumed.stalePatients).toBe(0);
    expect(resumed.sitePages).toBeGreaterThan(0);
    expect(resumed.siteForms).toBeGreaterThan(0);
    expect(resumed.agents).toBe(before.agents + ATLANTIC_STAFF.length);
    expect(resumed.conversations).toBe(0);
    // The app serves again: maintenance is off and the assistant is a new one
    expect(deps.maintenance).toBe(false);
    expect(deps.assistantTrigger).not.toBe(triggerBefore);
    expect(resetStepOf(db)).toBeUndefined();

    // The clear's counts are in the view, per table; the live thread's message went (the history may use the same number, so the text is the mark), and fresh history stands in its place
    expect(view.cleared).toMatchObject({ conversations: before.conversations, send_log: before.sendLog });
    expect(count(db, `SELECT COUNT(*) FROM conversation_messages WHERE body = '${LIVE_TEXT}'`)).toBe(0);
    const history = historyState(db);
    expect(history).toMatchObject({ state: 'done', days: 28 });
    expect(count(db, 'SELECT COUNT(*) FROM conversations WHERE demo = 1')).toBeGreaterThan(0);
    expect(count(db, 'SELECT COUNT(*) FROM conversations WHERE demo = 0')).toBe(0);

    // The audit rows survive the clear: the offset's, and the reset's, with the actor
    const audits = db
      .prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE id > ? AND action IN ('demo.reset', 'settings.change') ORDER BY id")
      .all(auditFloor);
    expect(audits).toEqual([
      { actor_kind: 'staff', actor_id: i.admin.id, action: 'settings.change', target_kind: null, target_id: null, detail: JSON.stringify({ key: 'demo_offset' }) },
      { actor_kind: 'staff', actor_id: i.admin.id, action: 'demo.reset', target_kind: 'demo', target_id: 'reset', detail: JSON.stringify({ history: 'on' }) },
    ]);

    // The log carries the steps, in order, with table names and counts, and nothing a patient said
    const lines = i.logs.lines();
    expect(lines.filter((l) => l.msg === 'demo reset step').map((l) => l.step)).toEqual(['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'history', 'done']);
    expect(lines.filter((l) => l.msg === 'demo reset sync attempt')).toHaveLength(3);
    expect(lines.filter((l) => l.msg === 'demo reset sync busy')).toHaveLength(2);
    expect(lines.find((l) => l.msg === 'demo reset cleared')).toMatchObject({ cleared: { conversations: before.conversations } });
    const text = i.logs.text();
    for (const secret of [LIVE, LIVE_TEXT, rig.mocks.adminToken]) expect(text).not.toContain(secret);
  }, 240_000);

  it('a sync that stays busy fails the reset sync_failed, after it resumed the app', async () => {
    const i = await install({ app: false });
    const { deps, db } = i;
    const lock = crmLock(db);
    expect(await lock.acquire(0)).toBe(true);
    expect(startDemoReset(deps, i.user, { history: true }, { pauseMs: 5_000, retryMs: 5 })).toMatchObject({ state: 'running', step: 'pausing' });
    await until(() => resetState(db).step === 'sync', 'the sync step');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    lock.release();
    expect(await lock.acquire(0)).toBe(true);
    // One try and three more, each 10 s at the lock
    await advanceUntil(() => resetState(db).state !== 'running', 'the reset to fail');
    vi.useRealTimers();
    const view = await settled(db);
    expect(view).toMatchObject({ state: 'failed', step: 'sync', error_code: 'sync_failed', history: true });
    expect(logged(i, 'demo reset sync attempt')).toBe(4);
    expect(logged(i, 'demo reset sync busy')).toBe(4);
    // Resumed first, and what the clear did stays done
    expect(deps.maintenance).toBe(false);
    expect(i.jobs.map((j) => j.call)).toEqual(['stop', 'start']);
    expect(view.cleared).not.toBeNull();
    expect(SERVICE_ROWS(db)).toBe(0);
    expect(resetStepOf(db)).toBeUndefined();
    lock.release();
  }, 60_000);

  it('a pause that cannot go quiet fails the reset busy with nothing cleared', async () => {
    const i = await install({ app: false });
    const { deps, db } = i;
    const rows = SERVICE_ROWS(db);
    // A request that never ends
    requestStarted(db);
    startDemoReset(deps, i.user, { history: false }, { pauseMs: 60, retryMs: 5 });
    const view = await settled(db);
    requestEnded(db);
    expect(view).toMatchObject({ state: 'failed', step: 'pausing', error_code: 'busy', cleared: null });
    expect(SERVICE_ROWS(db)).toBe(rows);
    expect(count(db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.reset'")).toBe(0);
    expect(i.proxy.hits).toEqual([]);
    expect(deps.maintenance).toBe(false);
    expect(i.jobs.map((j) => j.call)).toEqual(['stop', 'start']);
  });

  it('no mocks to reset fails mocks_unreachable, resumed, and the same reset can run again', async () => {
    const i = await install({ mocks: false, app: false });
    const { deps, db } = i;
    startDemoReset(deps, i.user, { history: false }, { pauseMs: 5_000, retryMs: 5 });
    const failed = await settled(db);
    expect(failed).toMatchObject({ state: 'failed', step: 'mocks', error_code: 'mocks_unreachable' });
    expect(failed.cleared).not.toBeNull();
    expect(deps.maintenance).toBe(false);
    expect(resetStepOf(db)).toBeUndefined();

    // Pointed at the mocks, a new run works: every step can be repeated
    deps.env = { ...deps.env, MOCKS_URL: i.proxy.url, MOCKS_ADMIN_TOKEN: rig.mocks.adminToken };
    startDemoReset(deps, i.user, { history: false }, { pauseMs: 5_000, retryMs: 5 });
    expect(await settled(db)).toMatchObject({ state: 'done', step: 'done', error_code: null });
    expect(i.proxy.hits.map((h) => h.path)).toEqual(['/admin/reset', '/admin/clock']);
  }, 60_000);

  it('a history that cannot start fails history_failed and leaves the rest done', async () => {
    // DEMO_HISTORY=off refuses the history, so the last step fails after the app is back
    const i = await install({ env: { DEMO_HISTORY: 'off' }, app: false });
    const { deps, db } = i;
    startDemoReset(deps, i.user, { history: true }, { pauseMs: 5_000, retryMs: 5 });
    const view = await settled(db);
    expect(view).toMatchObject({ state: 'failed', step: 'history', error_code: 'history_failed', history: true });
    expect(view.cleared).not.toBeNull();
    expect(deps.maintenance).toBe(false);
    expect(i.jobs.map((j) => j.call)).toEqual(['stop', 'start']);
    expect(i.jobs[1]!.stalePatients).toBe(0);
    expect(resetStepOf(db)).toBeUndefined();
  }, 60_000);

  it('a history that ends interrupted, without throwing, still fails the reset history_failed, after the app is back', async () => {
    const i = await install({ app: false });
    const { deps, db } = i;
    startDemoReset(deps, i.user, { history: true }, { pauseMs: 5_000, retryMs: 5, days: 28 });
    // The reset's own history run is under way: stop it between days, as a shutdown does. generateHistory then resolves `interrupted`.
    await until(() => resetStepOf(db) === 'history' && runningHistory.has(db), 'the reset’s history to run');
    await stopHistory(db);
    const view = await settled(db);
    expect(view).toMatchObject({ state: 'failed', step: 'history', error_code: 'history_failed', history: true });
    expect(historyState(db).state).toBe('interrupted');
    // The run resolved, so the catch around it was not the path: the failure came from the state check after it
    expect(i.logs.lines().filter((l) => l.msg === 'demo reset history did not start')).toEqual([]);
    // What was done before the history stays done, and the app serves
    expect(view.cleared).not.toBeNull();
    expect(deps.maintenance).toBe(false);
    expect(resetStepOf(db)).toBeUndefined();
  }, 60_000);
});

describe('the demo reset: what the clear must leave standing', () => {
  it('the visibility sync keeps its one row, emptied, so the page and the history can read it', async () => {
    // Migration 042 writes the row with the schema, and nothing else ever inserts it: a delete of the table would leave the app without it
    const i = await install({ app: false });
    const { deps, db } = i;
    db.prepare("UPDATE visibility_sync SET as_of = '2026-11-09', last_ok_at = '2026-11-09T12:00:00.000Z', last_try_at = '2026-11-09T12:00:00.000Z' WHERE id = 1").run();
    startDemoReset(deps, i.user, { history: false }, { pauseMs: 5_000, retryMs: 5 });
    expect(await settled(db)).toMatchObject({ state: 'done' });
    expect(visibilitySyncState(db)).toEqual({ as_of: null, last_ok_at: null, last_try_at: null, error_class: null });
    expect(count(db, 'SELECT COUNT(*) FROM visibility_sync')).toBe(1);
  }, 60_000);
});

describe('the demo reset: its routes', () => {
  it('two resets at once: one 202, one 409 reset_running', async () => {
    const i = await install();
    const rows = SERVICE_ROWS(i.db);
    const answers = await Promise.all([post(i, { confirm: 'RESET', history: false }), post(i, { confirm: 'RESET', history: false })]);
    const statuses = answers.map((a) => a.statusCode).sort();
    expect(statuses).toEqual([202, 409]);
    const refused = answers.find((a) => a.statusCode === 409)!;
    expect(refused.json()).toEqual({ error: 'reset_running' });
    const accepted = answers.find((a) => a.statusCode === 202)!.json() as { reset: DemoResetView };
    expect(accepted.reset).toMatchObject({ state: 'running', step: 'pausing', history: false, finished_at: null, cleared: null, error_code: null });
    // The refused one changed nothing: one run, one clear, one audit row
    const view = await settled(i.db);
    expect(view).toMatchObject({ state: 'done', step: 'done', history: false });
    expect(count(i.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.reset'")).toBe(1);
    expect(i.proxy.hits.map((h) => h.path)).toEqual(['/admin/reset', '/admin/clock']);
    expect(view.cleared?.conversations).toBe(rows);
  }, 60_000);

  it('refused during the night or history, and outside fictional mode (resetBlock)', async () => {
    const i = await install();
    const rows = SERVICE_ROWS(i.db);
    // A body that would be a 400 shows the refusal comes first
    const refusals = async (): Promise<[number, unknown][]> => {
      const res = await post(i, { confirm: 'nope', extra: true });
      return [[res.statusCode, res.json()]];
    };

    // Not fictional data first
    const live = i.deps.env;
    i.deps.env = { ...live, DATA_MODE: 'live' as unknown as Env['DATA_MODE'] };
    expect(await refusals()).toEqual([[409, { error: 'not_fictional' }]]);
    i.deps.env = live;

    // A night that is running
    const night = {
      id: 'night_abcdefgh',
      state: 'running',
      from: '2026-11-10T23:30:00.000Z',
      to: '2026-11-11T14:00:00.000Z',
      at: '2026-11-10T23:30:00.000Z',
      started_at: '2026-11-10T22:00:00.000Z',
      finished_at: null,
      error: null,
      counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 },
      pips: [],
    };
    i.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)").run(JSON.stringify(night));
    expect(await refusals()).toEqual([[409, { error: 'night_running' }]]);
    i.db.prepare("DELETE FROM settings WHERE key = 'demo_night'").run();

    // A history that is running in this process
    runningHistory.set(i.db, { stop: new AbortController(), done: new Promise(() => undefined) });
    expect(await refusals()).toEqual([[409, { error: 'history_running' }]]);
    runningHistory.delete(i.db);

    // Nothing started, nothing cleared, no mocks asked
    expect(SERVICE_ROWS(i.db)).toBe(rows);
    expect(resetState(i.db)).toMatchObject({ state: 'none', step: null });
    expect(i.proxy.hits).toEqual([]);
    expect(i.deps.maintenance).toBe(false);
    expect(resetStepOf(i.db)).toBeUndefined();
    // And with none of them holding, the same body is the 400 it is
    expect((await post(i, { confirm: 'nope', extra: true })).statusCode).toBe(400);
  });

  it('while resetting, API routes and webhooks answer 503 except the allowed ones', async () => {
    const i = await install();
    const hit = async (method: 'GET' | 'POST', url: string, payload?: object): Promise<{ status: number; body: unknown }> => {
      const res = await i.app!.inject({ method, url, headers: { cookie: i.cookie('admin') }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() };
    };
    expect((await hit('GET', '/api/audit')).status).toBe(200);
    expect((await hit('POST', '/webhooks/sms/mock', {})).status).not.toBe(503);

    // The reset stays at the mocks until the test lets it go, so the app stays in maintenance meanwhile
    const release = i.proxy.hold();
    expect((await post(i, { confirm: 'RESET', history: false })).statusCode).toBe(202);
    await until(() => resetState(i.db).step === 'mocks' && i.proxy.hits.length > 0, 'the reset to reach the mocks');
    expect(i.deps.maintenance).toBe(true);

    const resetting = { status: 503, body: { error: 'resetting' } };
    expect(await hit('GET', '/api/audit')).toEqual(resetting);
    expect(await hit('POST', '/api/staff', {})).toEqual(resetting);
    expect(await hit('POST', '/webhooks/sms/mock', {})).toEqual(resetting);
    expect(await hit('POST', '/webhooks/email/mock', {})).toEqual(resetting);
    expect(await hit('POST', '/webhooks/connectors/ads/mock', {})).toEqual(resetting);
    // A second reset meets maintenance first: it is refused, never queued
    expect(await hit('POST', '/api/demo/reset', { confirm: 'RESET' })).toEqual(resetting);
    // The progress poll, the health check and the auth routes answer
    const poll = await hit('GET', '/api/demo/reset');
    expect(poll.status).toBe(200);
    expect(poll.body).toMatchObject({ reset: { state: 'running', step: 'mocks', history: false, cleared: expect.any(Object) } });
    expect(await hit('GET', '/api/health')).toMatchObject({ status: 200, body: { ok: true } });
    expect((await hit('GET', '/api/auth/me')).status).toBe(200);
    expect((await i.app!.inject({ method: 'GET', url: '/api/nothing-here' })).statusCode).toBe(404);

    release();
    expect(await settled(i.db)).toMatchObject({ state: 'done' });
    expect(i.deps.maintenance).toBe(false);
    expect((await hit('GET', '/api/audit')).status).toBe(200);
    expect((await hit('POST', '/webhooks/sms/mock', {})).status).not.toBe(503);
  }, 60_000);

  it('staff admins only: owner 403, staff 403 admin_only, signed out 401; confirm must be RESET', async () => {
    const i = await install();
    const rows = SERVICE_ROWS(i.db);
    const body = { confirm: 'RESET' };
    const answer = async (kind: 'owner' | 'admin' | 'staff' | null, payload: unknown): Promise<[number, unknown]> => {
      const res = await post(i, payload, kind);
      return [res.statusCode, res.json()];
    };
    // Who: before the body is read, so a bad body is no way round it
    expect(await answer(null, body)).toEqual([401, { error: 'unauthorized' }]);
    expect(await answer('owner', body)).toEqual([403, { error: 'forbidden' }]);
    expect(await answer('owner', { nonsense: 1 })).toEqual([403, { error: 'forbidden' }]);
    expect(await answer('staff', body)).toEqual([403, { error: 'admin_only' }]);
    expect(await answer('staff', { nonsense: 1 })).toEqual([403, { error: 'admin_only' }]);
    // What: an admin's body must be exactly { confirm, history? }
    for (const bad of [{}, { confirm: 1 }, { confirm: 'RESET', history: 'yes' }, { confirm: 'RESET', extra: 1 }, { history: false }, []]) {
      expect(await answer('admin', bad), JSON.stringify(bad)).toEqual([400, { error: 'invalid_request' }]);
    }
    // The word must be RESET, trimmed and in capitals
    for (const word of ['reset', 'Reset', 'RESET NOW', 'RES ET', '']) {
      expect(await answer('admin', { confirm: word }), word).toEqual([400, { error: 'confirm_mismatch' }]);
    }
    // None of it started anything
    expect(resetState(i.db)).toMatchObject({ state: 'none' });
    expect(SERVICE_ROWS(i.db)).toBe(rows);
    expect(i.proxy.hits).toEqual([]);

    // The progress poll is for any signed-in user, and only them
    const reads = [] as [number, unknown][];
    for (const kind of ['owner', 'admin', 'staff', null] as const) {
      const res = await get(i, '/api/demo/reset', kind);
      reads.push([res.statusCode, res.json()]);
    }
    const none = { reset: { state: 'none', step: null, history: false, started_at: null, finished_at: null, cleared: null, error_code: null } };
    expect(reads).toEqual([[200, none], [200, none], [200, none], [401, { error: 'unauthorized' }]]);
  });

  it('a restart mid-reset reads interrupted and a new reset runs', async () => {
    const i = await install();
    // What a process that ended in the middle of a reset left in the setting, and no lock in this one
    const running: DemoResetView = { state: 'running', step: 'sync', history: true, started_at: '2026-11-10T16:00:00.000Z', finished_at: null, cleared: { conversations: 3 }, error_code: null };
    i.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_reset', ?)").run(JSON.stringify(running));
    // Even before boot marks it, a running reset that no process holds reads as interrupted
    expect(resetState(i.db)).toMatchObject({ state: 'interrupted', step: 'sync' });

    markResetInterrupted(i.db);
    const stored = JSON.parse(i.db.prepare("SELECT value FROM settings WHERE key = 'demo_reset'").pluck().get() as string) as DemoResetView;
    expect(stored).toMatchObject({ state: 'interrupted', step: 'sync', history: true, cleared: { conversations: 3 }, started_at: running.started_at });
    expect(stored.finished_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(JSON.parse((await get(i, '/api/demo/reset')).body)).toEqual({ reset: stored });
    // A reset that finished is left as it is
    const done: DemoResetView = { ...running, state: 'done', step: 'done', finished_at: '2026-11-10T16:01:00.000Z' };
    i.db.prepare("UPDATE settings SET value = ? WHERE key = 'demo_reset'").run(JSON.stringify(done));
    markResetInterrupted(i.db);
    expect(resetState(i.db)).toEqual(done);

    // A new reset is not blocked by it, and replaces it
    i.db.prepare("UPDATE settings SET value = ? WHERE key = 'demo_reset'").run(JSON.stringify({ ...running, state: 'interrupted', finished_at: '2026-11-10T16:02:00.000Z' }));
    const res = await post(i, { confirm: 'RESET', history: false });
    expect(res.statusCode).toBe(202);
    expect(await settled(i.db)).toMatchObject({ state: 'done', step: 'done', history: false });
    expect(SERVICE_ROWS(i.db)).toBe(0);
  }, 60_000);

  it('history: false leaves no history', async () => {
    const i = await install();
    // The word is trimmed
    const res = await post(i, { confirm: '  RESET  ', history: false });
    expect(res.statusCode).toBe(202);
    const accepted = (res.json() as { reset: DemoResetView }).reset;
    expect(accepted).toMatchObject({ state: 'running', step: 'pausing', history: false });
    const view = await settled(i.db);
    expect(view).toMatchObject({ state: 'done', step: 'done', history: false, error_code: null });
    // Cleared, and nothing written back by the history: no run state, no flagged rows, no live rows either
    expect(historyState(i.db)).toMatchObject({ state: 'none' });
    expect(count(i.db, "SELECT COUNT(*) FROM settings WHERE key = 'demo_history'")).toBe(0);
    expect(count(i.db, 'SELECT COUNT(*) FROM conversations')).toBe(0);
    expect(count(i.db, 'SELECT COUNT(*) FROM calls')).toBe(0);
    expect(count(i.db, "SELECT COUNT(*) FROM audit_log WHERE action = 'demo.history'")).toBe(0);
    expect(i.db.prepare("SELECT detail FROM audit_log WHERE action = 'demo.reset'").pluck().all()).toEqual([JSON.stringify({ history: 'off' })]);
    expect(i.logs.lines().filter((l) => l.msg === 'demo reset step').map((l) => l.step)).toEqual(['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'done']);
    // The history can still be generated afterwards
    expect(historyAvailability(i.deps)).toEqual({ ok: true });
  }, 60_000);

  it('history defaults to on when the body does not say', async () => {
    const i = await install({ env: { DEMO_HISTORY: 'off' } });
    // Off for the install, so the history step is the one that fails: the request's `history` was true
    const res = await post(i, { confirm: 'RESET' });
    expect(res.statusCode).toBe(202);
    expect((res.json() as { reset: DemoResetView }).reset.history).toBe(true);
    expect(await settled(i.db)).toMatchObject({ state: 'failed', error_code: 'history_failed', history: true });
  }, 60_000);
});

describe('the reset holds the night and the history back while it runs', () => {
  it('night and history refuse a start at every step but the history one', async () => {
    const i = await install({ app: false });
    const at = new Date('2026-11-10T22:00:00.000Z');
    // The mocks and a model are there, so the night's other blocks do not hold
    expect(nightAvailability(i.deps, at)).toMatchObject({ ok: true });
    expect(historyAvailability(i.deps)).toEqual({ ok: true });

    for (const step of ['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming'] as const) {
      setResetStep(i.db, step);
      expect(nightAvailability(i.deps, at), step).toEqual({ ok: false, reason: 'reset_running' });
      expect(historyAvailability(i.deps), step).toEqual({ ok: false, reason: 'reset_running' });
    }
    // The reset's own history step passes its own check; a night still waits
    setResetStep(i.db, 'history');
    expect(historyAvailability(i.deps)).toEqual({ ok: true });
    expect(nightAvailability(i.deps, at)).toEqual({ ok: false, reason: 'reset_running' });
    clearResetStep(i.db);
    expect(nightAvailability(i.deps, at)).toMatchObject({ ok: true });

    // The earlier blocks keep their place: a history that runs is `running` for the history and `history_running` for the night
    setResetStep(i.db, 'clearing');
    runningHistory.set(i.db, { stop: new AbortController(), done: new Promise(() => undefined) });
    expect(nightAvailability(i.deps, at)).toEqual({ ok: false, reason: 'history_running' });
    expect(historyAvailability(i.deps)).toEqual({ ok: false, reason: 'running' });
    runningHistory.delete(i.db);
    clearResetStep(i.db);
  });
});
