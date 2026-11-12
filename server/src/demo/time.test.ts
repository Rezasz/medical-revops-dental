import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type CapturedLog, type TestApp, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type DemoApi, type PracticeProfile, type SessionUser } from '../contracts.js';
import type { Env } from '../env.js';
import { demoOffsetMs, now as clockNow, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { loadDemoOffset, MAX_OFFSET_MS } from '../practice/demoTime.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { DemoTimeError, jumpDemoTime, next0700, planJump } from './time.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const DAY = 86_400_000;
const HOUR = 3_600_000;
// Wednesday 2026-11-11, 07:05 practice time: the contract's morning.
const NOW = '2026-11-11T14:05:00.000Z';
const WED_0705 = new Date(NOW);
const TOKEN = randomBytes(24).toString('hex'); // a stand-in made at run time
const profile = (over: Partial<PracticeProfile> = {}): PracticeProfile => ({ ...DEFAULT_PRACTICE_PROFILE, ...over });
// The env schema takes only `fictional` today; the guard is for the day a live mode exists.
const NOT_FICTIONAL = 'live' as unknown as Env['DATA_MODE'];

describe('planning a jump (pure)', () => {
  it('next 07:00 skips closed days; +N days; refused past 30 days', () => {
    const p = profile({ holidays: ['2026-11-12'] });
    const at = (date: string, time: string): string => (next0700(phx(date, time), p) ?? new Date(0)).toISOString();
    const seven = (date: string): string => phx(date, '07:00').toISOString();
    // Before 07:00 on an open day: that morning. At 07:00 or later: the next open day.
    expect(at('2026-11-11', '06:00')).toBe(seven('2026-11-11'));
    expect(at('2026-11-11', '07:00')).toBe(seven('2026-11-13')); // Thursday is a holiday
    expect(at('2026-11-11', '07:05')).toBe(seven('2026-11-13'));
    expect(at('2026-11-10', '17:00')).toBe(seven('2026-11-11'));
    // Friday evening, a Saturday and a Sunday morning reach Monday; a holiday morning is not "today".
    expect(at('2026-11-13', '17:00')).toBe(seven('2026-11-16'));
    expect(at('2026-11-14', '10:00')).toBe(seven('2026-11-16'));
    expect(at('2026-11-15', '05:00')).toBe(seven('2026-11-16'));
    expect(at('2026-11-12', '06:00')).toBe(seven('2026-11-13'));
    // A practice that never opens has no next morning.
    const never = profile({ hours: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } });
    expect(next0700(WED_0705, never)).toBeNull();
    expect(planJump(WED_0705, { to: 'next_0700' }, 0, never)).toEqual({ ok: false, code: 'too_far' });

    // The new offset is the old one plus the distance moved.
    expect(planJump(WED_0705, { to: 'next_0700' }, 0, profile())).toEqual({ ok: true, offset_ms: DAY - 5 * 60_000 });
    expect(planJump(phx('2026-11-13', '17:00'), { to: 'next_0700' }, 2 * DAY, profile())).toEqual({ ok: true, offset_ms: 2 * DAY + 62 * HOUR });
    expect(planJump(WED_0705, { days: 1 }, 0, profile())).toEqual({ ok: true, offset_ms: DAY });
    expect(planJump(WED_0705, { days: 3 }, 5 * DAY, profile())).toEqual({ ok: true, offset_ms: 8 * DAY });

    // The cap is 30 days from real time: exactly 30 is allowed, a millisecond more is not.
    expect(planJump(WED_0705, { days: 1 }, MAX_OFFSET_MS - DAY, profile())).toEqual({ ok: true, offset_ms: MAX_OFFSET_MS });
    expect(planJump(WED_0705, { days: 2 }, MAX_OFFSET_MS - DAY, profile())).toEqual({ ok: false, code: 'too_far' });
    expect(planJump(WED_0705, { days: 1 }, MAX_OFFSET_MS - DAY + 1, profile())).toEqual({ ok: false, code: 'too_far' });
    expect(planJump(WED_0705, { to: 'next_0700' }, MAX_OFFSET_MS - HOUR, profile())).toEqual({ ok: false, code: 'too_far' });
    expect(planJump(WED_0705, { to: 'next_0700' }, MAX_OFFSET_MS - DAY, profile())).toEqual({ ok: true, offset_ms: MAX_OFFSET_MS - DAY + (DAY - 5 * 60_000) });
  });
});

// A stand-in for the mocks process: it records its requests in order, and answers as told.
interface Mocks {
  url: string;
  hits: { path: string; auth: string | undefined; body: string }[];
  close(): Promise<void>;
}
const stubs: Mocks[] = [];
async function mocksStub(status = 200, sequence?: string[]): Promise<Mocks> {
  const hits: Mocks['hits'] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
      sequence?.push('clock');
      res.writeHead(status, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stub: Mocks = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
  stubs.push(stub);
  return stub;
}
afterAll(async () => {
  await Promise.all(stubs.map((s) => s.close()));
});

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let app: TestApp | undefined;
let unfreeze: (() => void) | undefined;
afterEach(async () => {
  await app?.cleanup();
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  app = undefined;
  made = undefined;
  unfreeze?.();
  unfreeze = undefined;
  setClockForTests(null);
});

/** Closes the current database and unfreezes the clock, so a test can build a second install. */
function release(): void {
  made?.tmp.cleanup();
  made = undefined;
  unfreeze?.();
  setClockForTests(null);
}

/** deps over a real database, the scheduler's `tick` counted into `sequence`, the real clock frozen at NOW. */
function rig(env: Partial<Env> = {}, over: { log?: CapturedLog; sequence?: string[]; tick?: () => Promise<unknown> } = {}) {
  unfreeze = freezeClock(NOW);
  const sequence = over.sequence ?? [];
  made = makeDeps({ env: testEnv(env), ...(over.log ? { log: over.log.log } : {}) });
  const { deps } = made;
  let ticks = 0;
  deps.scheduler = {
    ...deps.scheduler,
    tick: async () => {
      ticks += 1;
      sequence.push('tick');
      if (over.tick) await over.tick();
      return { workflows: 0, sends: 0, ms: 0 };
    },
  };
  const admin = seedAgent(deps.db, { first_name: 'Odile', last_name: 'Marsh', role: 'admin' });
  const actor: SessionUser = { kind: 'staff', staff_id: admin.id, role: 'admin' };
  return { deps, db: deps.db, actor, adminId: admin.id, sequence, ticks: () => ticks };
}

const stored = (db: TestDeps['db']): string | undefined => db.prepare("SELECT value FROM settings WHERE key = 'demo_offset_ms'").pluck().get() as string | undefined;
const audits = (db: TestDeps['db']) =>
  db.prepare("SELECT actor_kind, actor_id, detail FROM audit_log WHERE action = 'settings.change' ORDER BY id").all() as { actor_kind: string; actor_id: number | null; detail: string }[];

describe('jumping demo time', () => {
  it('a jump saves the offset with its settings.change audit, sets the mocks clock and ticks once', async () => {
    const sequence: string[] = [];
    const mocks = await mocksStub(200, sequence);
    const captured = captureLogger();
    const r = rig({ MOCKS_URL: mocks.url, MOCKS_ADMIN_TOKEN: TOKEN }, { sequence, log: captured });

    const view = await jumpDemoTime(r.deps, { to: 'next_0700' }, r.actor);
    const offset = DAY - 5 * 60_000;
    // Thursday 07:00 practice time, and the next "Jump to 7:00" lands a day after.
    expect(view).toEqual({
      now: phx('2026-11-12', '07:00').toISOString(),
      offset_ms: offset,
      fictional: true,
      night_running: false,
      next_0700: phx('2026-11-13', '07:00').toISOString(),
      mocks: 'synced',
      ticked: true,
    });
    expect(demoOffsetMs()).toBe(offset);
    expect(clockNow().toISOString()).toBe(phx('2026-11-12', '07:00').toISOString());
    // Saved, and audited as the admin who pressed it, by the setting's key only.
    expect(stored(r.db)).toBe(String(offset));
    expect(audits(r.db)).toEqual([{ actor_kind: 'staff', actor_id: r.adminId, detail: JSON.stringify({ key: 'demo_offset' }) }]);
    // The mocks heard the offset once, with the token, and then the scheduler ticked once.
    expect(mocks.hits).toHaveLength(1);
    expect(mocks.hits[0]).toMatchObject({ path: '/admin/clock', auth: `Bearer ${TOKEN}` });
    expect(JSON.parse(mocks.hits[0]?.body ?? '')).toEqual({ offset_ms: offset });
    expect(r.ticks()).toBe(1);
    expect(r.sequence).toEqual(['clock', 'tick']);
    // The log carries the offset and the outcome, and nothing else of the jump.
    const line = captured.lines().find((l) => l.msg === 'demo time jump');
    expect(line).toMatchObject({ offset_ms: offset, mocks: 'synced', ticked: true });

    // +N days moves from where time stands now.
    const again = await jumpDemoTime(r.deps, { days: 2 }, r.actor);
    expect(again.offset_ms).toBe(offset + 2 * DAY);
    expect(again.now).toBe(phx('2026-11-14', '07:00').toISOString());
    expect(mocks.hits.map((h) => JSON.parse(h.body).offset_ms)).toEqual([offset, offset + 2 * DAY]);
    expect(audits(r.db)).toHaveLength(2);
    expect(r.ticks()).toBe(2);
  });

  it('the mocks not following is not_synced, no mocks configured is none, and a tick that outlasts its wait is not ticked', async () => {
    // The mocks answer 500: the offset is kept, the web is told, and the scheduler still ticks.
    const down = await mocksStub(500);
    const r = rig({ MOCKS_URL: down.url, MOCKS_ADMIN_TOKEN: TOKEN });
    const view = await jumpDemoTime(r.deps, { days: 1 }, r.actor);
    expect(view).toMatchObject({ mocks: 'not_synced', ticked: true, offset_ms: DAY });
    expect(stored(r.db)).toBe(String(DAY));
    expect(r.ticks()).toBe(1);
    release();

    // No mocks configured at all.
    const none = rig();
    expect(await jumpDemoTime(none.deps, { days: 1 }, none.actor)).toMatchObject({ mocks: 'none', ticked: true });
    release();

    // A tick that never finishes within its wait: the jump is done and says so; the tick keeps going.
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const slow = rig({}, { tick: () => held });
    const started = Date.now();
    const slowView = await jumpDemoTime(slow.deps, { days: 1 }, slow.actor, { tickWaitMs: 60 });
    expect(slowView).toMatchObject({ ticked: false, mocks: 'none', offset_ms: DAY });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(stored(slow.db)).toBe(String(DAY));
    letGo();
  });

  it('if the audit throws, the previous offset stays: in the database, in memory, at the mocks and at the scheduler', async () => {
    const mocks = await mocksStub();
    const r = rig({ MOCKS_URL: mocks.url, MOCKS_ADMIN_TOKEN: TOKEN });
    await jumpDemoTime(r.deps, { days: 1 }, r.actor);
    const before = { stored: stored(r.db), offset: demoOffsetMs(), hits: mocks.hits.length, ticks: r.ticks(), audits: audits(r.db).length };
    expect(before).toEqual({ stored: String(DAY), offset: DAY, hits: 1, ticks: 1, audits: 1 });

    // An actor whose id is not an integer: the audit refuses it, inside the jump's one transaction.
    const bad: SessionUser = { kind: 'staff', staff_id: 1.5, role: 'admin' };
    await expect(jumpDemoTime(r.deps, { days: 2 }, bad)).rejects.toThrow();
    expect(stored(r.db)).toBe(before.stored);
    expect(demoOffsetMs()).toBe(before.offset);
    expect(clockNow().getTime()).toBe(WED_0705.getTime() + DAY);
    expect(audits(r.db)).toHaveLength(before.audits);
    expect(mocks.hits).toHaveLength(before.hits);
    expect(r.ticks()).toBe(before.ticks);
  });
});

describe('the demo time routes', () => {
  async function appRig(env: Partial<Env> = {}) {
    unfreeze = freezeClock(NOW);
    app = await buildTestApp({ env: testEnv(env) });
    const t = app;
    const admin = seedAgent(t.db, { role: 'admin', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
    const member = seedAgent(t.db, { role: 'staff', email: 'pell.ruddock@example.com', whatsapp: '+16025550174' });
    const cookies = {
      owner: authCookie(t.app, t.db, { kind: 'owner' }),
      admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
      member: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
    };
    let ticks = 0;
    t.deps.scheduler = { ...t.deps.scheduler, tick: async () => ((ticks += 1), { workflows: 0, sends: 0, ms: 0 }) };
    const call = (method: 'GET' | 'POST', cookie?: string, payload?: unknown) =>
      t.app.inject({ method, url: '/api/demo/time', ...(cookie ? { headers: { cookie } } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });
    return { t, call, cookies, ticks: () => ticks };
  }
  const nothingChanged = (r: Awaited<ReturnType<typeof appRig>>): void => {
    expect(stored(r.t.db)).toBeUndefined();
    expect(demoOffsetMs()).toBe(0);
    expect(audits(r.t.db)).toEqual([]);
    expect(r.ticks()).toBe(0);
  };

  it('admins only: signed out 401, staff 403, and a refused call changes nothing', async () => {
    const mocks = await mocksStub();
    const r = await appRig({ MOCKS_URL: mocks.url, MOCKS_ADMIN_TOKEN: TOKEN });
    for (const method of ['GET', 'POST'] as const) {
      expect((await r.call(method, undefined, method === 'POST' ? { days: 1 } : undefined)).statusCode, `${method} signed out`).toBe(401);
      const staff = await r.call(method, r.cookies.member, method === 'POST' ? { days: 1 } : undefined);
      expect(staff.statusCode, `${method} staff`).toBe(403);
      expect(staff.json()).toEqual({ error: 'forbidden' });
    }
    nothingChanged(r);
    expect(mocks.hits).toEqual([]);

    const get = await r.call('GET', r.cookies.admin);
    expect(get.statusCode).toBe(200);
    expect(get.json<DemoApi['GET /api/demo/time']['res']>()).toEqual({
      now: NOW,
      offset_ms: 0,
      fictional: true,
      night_running: false,
      next_0700: phx('2026-11-12', '07:00').toISOString(),
    });
    expect((await r.call('GET', r.cookies.owner)).statusCode).toBe(200);
    const post = await r.call('POST', r.cookies.admin, { days: 1 });
    expect(post.statusCode).toBe(200);
    expect(post.json()).toMatchObject({ offset_ms: DAY, mocks: 'synced', ticked: true });
    expect(mocks.hits).toHaveLength(1);
    expect(r.ticks()).toBe(1);
  });

  it('refused while a night runs, outside fictional data, past 30 days and for a bad body; each changes nothing', async () => {
    const mocks = await mocksStub();
    const r = await appRig({ MOCKS_URL: mocks.url, MOCKS_ADMIN_TOKEN: TOKEN });
    const refuse = async (payload: unknown, status: number, error: string): Promise<void> => {
      const res = await r.call('POST', r.cookies.admin, payload);
      expect([res.statusCode, res.json()], JSON.stringify(payload)).toEqual([status, { error }]);
      nothingChanged(r);
      expect(mocks.hits).toEqual([]);
    };
    // The body: days from 1 to 7 only, and nothing else.
    for (const days of [0, 8, -1, 1.5, 100]) await refuse({ days }, 400, 'invalid_request');
    await refuse({}, 400, 'invalid_request');
    await refuse({ to: 'tomorrow' }, 400, 'invalid_request');
    await refuse({ days: 'two' }, 400, 'invalid_request');
    await refuse({ days: 1, to: 'next_0700' }, 400, 'invalid_request');

    // Past 30 days from real time: 29 days gone, so a week more is too far.
    r.t.db.prepare("INSERT INTO settings (key, value) VALUES ('demo_offset_ms', ?)").run(String(29 * DAY));
    loadDemoOffset(r.t.db);
    const tooFar = await r.call('POST', r.cookies.admin, { days: 7 });
    expect([tooFar.statusCode, tooFar.json()]).toEqual([409, { error: 'too_far' }]);
    expect(demoOffsetMs()).toBe(29 * DAY);
    expect(stored(r.t.db)).toBe(String(29 * DAY));
    expect(audits(r.t.db)).toEqual([]);
    expect(mocks.hits).toEqual([]);
    expect(r.ticks()).toBe(0);
    r.t.db.prepare("DELETE FROM settings WHERE key = 'demo_offset_ms'").run();
    loadDemoOffset(r.t.db);

    // A night playing: its row in the settings, in the shape Play the night writes.
    r.t.db
      .prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)")
      .run(
        JSON.stringify({
          id: 'night_abcdefgh',
          state: 'running',
          from: NOW,
          to: NOW,
          at: NOW,
          started_at: NOW,
          finished_at: null,
          error: null,
          counts: { sent: 0, reply: 0, booked: 0, handoff: 0, opt_out: 0, job: 0 },
          pips: [],
        }),
      );
    await refuse({ days: 1 }, 409, 'night_running');
    await refuse({ to: 'next_0700' }, 409, 'night_running');
    expect((await r.call('GET', r.cookies.admin)).json()).toMatchObject({ night_running: true });
    // Once the night is over a jump runs again.
    r.t.db.prepare("UPDATE settings SET value = json_set(value, '$.state', 'done') WHERE key = 'demo_night'").run();
    expect((await r.call('POST', r.cookies.admin, { days: 1 })).statusCode).toBe(200);
  });

  it('outside fictional data a jump is refused 403 before anything else, and the view says so', async () => {
    const mocks = await mocksStub();
    const r = await appRig({ MOCKS_URL: mocks.url, MOCKS_ADMIN_TOKEN: TOKEN, DATA_MODE: NOT_FICTIONAL });
    // Refused first, ahead of a bad body.
    for (const payload of [{ days: 1 }, { days: 99 }, { to: 'next_0700' }]) {
      const res = await r.call('POST', r.cookies.admin, payload);
      expect([res.statusCode, res.json()]).toEqual([403, { error: 'not_fictional' }]);
    }
    nothingChanged(r);
    expect(mocks.hits).toEqual([]);
    expect((await r.call('GET', r.cookies.admin)).json()).toMatchObject({ fictional: false });
    // The library refuses the same way.
    await expect(jumpDemoTime(r.t.deps, { days: 1 }, { kind: 'owner' })).rejects.toMatchObject({ name: 'DemoTimeError', code: 'not_fictional' });
    expect(new DemoTimeError('too_far').code).toBe('too_far');
  });
});
