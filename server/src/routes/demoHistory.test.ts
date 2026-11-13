import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authCookie, seedAgent } from '../../test/helpers.js';
import { openHistoryRig, type HistoryRig } from '../../test/history-rig.js';
import { buildApp } from '../app.js';
import type { DemoApi } from '../contracts.js';
import { stopHistory } from '../demo/history/run.js';
import type { Db } from '../db/core.js';
import type { Env } from '../env.js';

// The history's routes (FD-78): GET and POST /api/demo/history, GET /api/demo/notice. The app is the real one over a
// copy of the synced Atlantic mirror and the in-process mock Dentrix; the clock is frozen at Tuesday 2026-11-10 10:00,
// so a 28-day window is 2026-10-13 to 2026-11-09. Whole windows are written as literals.

type Get = DemoApi['GET /api/demo/history']['res'];
type Notice = DemoApi['GET /api/demo/notice']['res'];

let rig: HistoryRig;
beforeAll(async () => {
  rig = await openHistoryRig();
});
afterAll(async () => {
  await rig.close();
});

interface Rig {
  app: FastifyInstance;
  db: Db;
  cookies: { owner: string; admin: string; staff: string };
  adminId: number;
  asAdmin: { cookie: string };
  call(method: 'GET' | 'POST', url: string, cookie?: string, body?: unknown): Promise<{ status: number; body: unknown }>;
  cleanup(): Promise<void>;
}
async function setup(env: Partial<Env> = {}): Promise<Rig> {
  // The night's own token, made at run time: with it the night's first refusals (no model key, no mocks) do not hide `history_running`
  const f = rig.fresh({ env: { MOCKS_ADMIN_TOKEN: randomBytes(24).toString('hex'), ...env } });
  const app = await buildApp(f.deps);
  await app.ready();
  const { db } = f.deps;
  const admin = seedAgent(db, { role: 'admin', email: 'odile.marsh@example.com', whatsapp: '+16025550173' });
  const member = seedAgent(db, { role: 'staff', email: 'pell.ruddock@example.com', whatsapp: '+16025550174' });
  const cookies = {
    owner: authCookie(app, db, { kind: 'owner' }),
    admin: authCookie(app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
  return {
    app,
    db,
    cookies,
    adminId: admin.id,
    asAdmin: { cookie: cookies.admin },
    async call(method, url, cookie, body) {
      const res = await app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(body !== undefined ? { payload: body as object } : {}) });
      return { status: res.statusCode, body: res.body ? res.json() : null };
    },
    async cleanup() {
      await stopHistory(db);
      await app.close();
      await f.cleanup();
    },
  };
}

const audits = (db: Db) => db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'demo.history'").all() as { actor_kind: string; actor_id: number | null; target_kind: string; target_id: string; detail: string }[];

describe('the history routes', () => {
  it('staff admins start it (202); owner 403; staff 403 admin_only; reads for anyone', async () => {
    const r = await setup();
    try {
      // Signed out: 401 on all three
      for (const [m, u] of [['GET', '/api/demo/history'], ['POST', '/api/demo/history'], ['GET', '/api/demo/notice?from=2026-10-13T07:00:00.000Z&to=2026-10-14T07:00:00.000Z']] as const) {
        expect((await r.call(m, u)).status, `${m} ${u} signed out`).toBe(401);
      }
      // Reads for anyone signed in: the state, and whether it may start
      for (const who of ['owner', 'admin', 'staff'] as const) {
        const get = await r.call('GET', '/api/demo/history', r.cookies[who]);
        expect(get.status, who).toBe(200);
        expect(get.body, who).toEqual({
          history: { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null },
          available: { ok: true },
        } satisfies Get);
      }
      // The owner never writes (no staff row), and staff are not admins: nothing starts, nothing is audited
      const owner = await r.call('POST', '/api/demo/history', r.cookies.owner, { days: 28 });
      expect([owner.status, owner.body]).toEqual([403, { error: 'forbidden' }]);
      const staff = await r.call('POST', '/api/demo/history', r.cookies.staff, { days: 28 });
      expect([staff.status, staff.body]).toEqual([403, { error: 'admin_only' }]);
      expect(audits(r.db)).toEqual([]);
      expect((await r.call('GET', '/api/demo/history', r.cookies.admin)).body).toMatchObject({ history: { state: 'none' } });

      // A body outside the contract is 400 and starts nothing
      for (const body of [{ days: 27 }, { days: 92 }, { days: 60.5 }, { days: '60' }, { days: 60, extra: 1 }, { seed: 7 }]) {
        const bad = await r.call('POST', '/api/demo/history', r.cookies.admin, body);
        expect([bad.status, bad.body], JSON.stringify(body)).toEqual([400, { error: 'invalid_request' }]);
      }
      expect(audits(r.db)).toEqual([]);

      // A staff admin starts it: 202 with the run as it stands, and one audit row naming them
      const start = await r.call('POST', '/api/demo/history', r.cookies.admin, { days: 28 });
      expect(start.status).toBe(202);
      expect(start.body).toEqual({
        history: { state: 'running', seed: 20_261_110, days: 28, from: '2026-10-13', to: '2026-11-09', done_through: null, counts: {}, generated_at: null, error_class: null },
      } satisfies DemoApi['POST /api/demo/history']['res']);
      expect(audits(r.db)).toEqual([{ actor_kind: 'staff', actor_id: r.adminId, target_kind: 'demo', target_id: 'history', detail: '{"days":28}' }]);

      // While it runs: a second start is refused, the read says why, and the night refuses with it
      const again = await r.call('POST', '/api/demo/history', r.cookies.admin, { days: 28 });
      expect([again.status, again.body]).toEqual([409, { error: 'running' }]);
      expect((await r.call('GET', '/api/demo/history', r.cookies.staff)).body).toMatchObject({ history: { state: 'running' }, available: { ok: false, reason: 'running' } });
      expect((await r.call('GET', '/api/demo/night', r.cookies.admin)).body).toMatchObject({ available: { ok: false, reason: 'history_running' } });
      const night = await r.call('POST', '/api/demo/night', r.cookies.admin);
      expect([night.status, night.body]).toEqual([409, { error: 'history_running' }]);
      expect(audits(r.db)).toHaveLength(1);

      // Stopped (the app closing): saved as interrupted, and the night may be asked about again
      await stopHistory(r.db);
      expect((await r.call('GET', '/api/demo/history', r.cookies.staff)).body).toMatchObject({ history: { state: 'interrupted' } });
      expect(((await r.call('GET', '/api/demo/night', r.cookies.admin)).body as { available: { reason?: string } }).available.reason).not.toBe('history_running');
    } finally {
      await r.cleanup();
    }
  });

  it('a refusal answers 409 with its reason, and the read says it first', async () => {
    const r = await setup({ DEMO_HISTORY: 'off' });
    try {
      expect((await r.call('GET', '/api/demo/history', r.cookies.staff)).body).toMatchObject({ available: { ok: false, reason: 'disabled' } });
      const post = await r.call('POST', '/api/demo/history', r.cookies.admin, { days: 28 });
      expect([post.status, post.body]).toEqual([409, { error: 'disabled' }]);
      expect(audits(r.db)).toEqual([]);
      expect((await r.call('GET', '/api/demo/history', r.cookies.admin)).body).toMatchObject({ history: { state: 'none' } });
    } finally {
      await r.cleanup();
    }
  });
});

// A history that has run to its end is made in a hook (a 28-day run is slower than the 7.5 s a new test may take)
describe('a finished history', () => {
  let r: Rig;
  let started: { status: number; body: unknown };
  beforeAll(async () => {
    r = await setup();
    started = await r.call('POST', '/api/demo/history', r.cookies.admin, { days: 28 });
    for (let i = 0; i < 3200; i += 1) {
      const state = ((await r.call('GET', '/api/demo/history', r.cookies.staff)).body as Partial<Get>).history?.state;
      if (state !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }, 120_000);
  afterAll(async () => {
    await r?.cleanup();
  });

  it('reads done with its counts, refuses a second start as generated, and the notice counts the flagged rows', async () => {
    expect(started.status).toBe(202);
    const get = (await r.call('GET', '/api/demo/history', r.cookies.staff)).body as Get;
    expect(get.available).toEqual({ ok: false, reason: 'generated' });
    expect(get.history).toMatchObject({ state: 'done', seed: 20_261_110, days: 28, from: '2026-10-13', to: '2026-11-09', done_through: '2026-11-09', error_class: null });
    expect(get.history.generated_at).not.toBeNull();
    // The counts are the rows' own: `conversations` counts the patient threads, and the callbacks' operations items are flagged beside them
    const flagged = (sql: string): number => r.db.prepare(sql).pluck().get() as number;
    expect(get.history.counts.conversations).toBe(flagged("SELECT COUNT(*) FROM conversations WHERE demo = 1 AND kind = 'patient'"));

    const again = await r.call('POST', '/api/demo/history', r.cookies.admin, { days: 28 });
    expect([again.status, again.body]).toEqual([409, { error: 'generated' }]);
    expect(audits(r.db)).toHaveLength(1);

    // The notice, for the window and for a range before it
    const range = (from: string, to: string) => r.call('GET', `/api/demo/notice?from=${from}&to=${to}`, r.cookies.staff);
    const whole = await range('2026-10-13T07:00:00.000Z', '2026-11-10T07:00:00.000Z');
    expect(whole.status).toBe(200);
    const notice = (whole.body as Notice).notice;
    expect(notice).toMatchObject({ from: '2026-10-13', to: '2026-11-09' });
    expect(notice?.conversations).toBe(flagged("SELECT COUNT(*) FROM conversations WHERE demo = 1 AND kind = 'patient'"));
    expect(notice?.calls).toBe(flagged('SELECT COUNT(*) FROM calls WHERE demo = 1'));
    expect(notice?.conversations).toBeGreaterThan(0);
    expect(notice?.calls).toBeGreaterThan(0);
    expect((await range('2026-01-01T07:00:00.000Z', '2026-01-08T07:00:00.000Z')).body).toEqual({ notice: null } satisfies Notice);

    // A range the route cannot read is 400
    for (const q of ['', 'from=2026-10-13T07:00:00.000Z', 'to=2026-10-13T07:00:00.000Z', 'from=yesterday&to=today', 'from=2026-11-10T07:00:00.000Z&to=2026-10-13T07:00:00.000Z', 'from=2026-10-13T07:00:00.000Z&to=2026-10-13T07:00:00.000Z']) {
      const bad = await r.call('GET', `/api/demo/notice?${q}`, r.cookies.staff);
      expect([bad.status, bad.body], q).toEqual([400, { error: 'invalid_request' }]);
    }
  });
});
