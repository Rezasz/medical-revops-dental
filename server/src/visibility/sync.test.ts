import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freezeClock, makeDeps, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { demoOffsetMs, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import type { MockModule } from '../mocks/app.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { readingsOn, scoresFrom, SEED_QUESTIONS } from '../mocks/visibility/data.js';
import { visibilityModule } from '../mocks/visibility/module.js';
import { syncState } from './store.js';
import { startVisibilitySync, syncVisibility, syncVisibilityAfterChange, visibilitySyncRunning } from './sync.js';

const T0 = '2026-11-10T17:00:00.000Z'; // Tuesday 10:00 in Phoenix
const SEED = 20261110;
const DAY = 86_400_000;
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
  setClockForTests(null);
  setDemoOffsetMs(0);
});

/** The visibility module, counting each tool call it receives by name (a hook in the module's own scope). */
function countingVisibility(): { module: MockModule; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  return {
    calls,
    module: {
      ...visibilityModule,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const body = req.body as { method?: string; params?: { name?: string } } | undefined;
          const name = body?.params?.name;
          if (body?.method === 'tools/call' && name) calls.set(name, (calls.get(name) ?? 0) + 1);
        });
        return visibilityModule.register(app, ctx);
      },
    },
  };
}

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  calls: Map<string, number>;
  scoreRows(): { metric: string; date: string; value: number }[];
  count(sql: string): number;
}

async function rig(opts: { connector?: boolean; freeze?: boolean } = {}): Promise<Rig> {
  if (opts.freeze !== false) restore = freezeClock(T0);
  const counter = countingVisibility();
  const mocks = await startMocks({ modules: [counter.module], seed: SEED });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_VISIBILITY_TOKEN: opts.connector === false ? undefined : mocks.token('visibility') });
  const { deps } = makeDeps({ env });
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  return {
    deps,
    mocks,
    calls: counter.calls,
    scoreRows: () => deps.db.prepare('SELECT metric, date, value FROM visibility_scores ORDER BY metric, date').all() as ReturnType<Rig['scoreRows']>,
    count: (sql) => deps.db.prepare(sql).pluck().get() as number,
  };
}

const signal = () => AbortSignal.timeout(20_000);
const get = (r: Rig, tool: string): number => r.calls.get(tool) ?? 0;

describe('the visibility sync', () => {
  it('a sync stores 12 weeks of scores and the questions in one transaction', async () => {
    const r = await rig();
    expect(await syncVisibility(r.deps, signal())).toBe('ok');
    expect(get(r, 'get_scores')).toBe(1);
    expect(get(r, 'list_tracked_queries')).toBe(1);

    // 4 scores × 12 weekly points, the oldest 11 weeks before today, and the 12 seeded questions.
    const rows = r.scoreRows();
    expect(rows).toHaveLength(48);
    expect([...new Set(rows.map((x) => x.date))]).toEqual(['2026-08-25', '2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22', '2026-09-29', '2026-10-06', '2026-10-13', '2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10']);
    expect(r.count('SELECT COUNT(*) FROM visibility_queries')).toBe(12);
    expect(syncState(r.deps.db)).toEqual({ as_of: '2026-11-10', last_ok_at: T0, last_try_at: T0, error_class: null });

    // Today's points are the provider's four scores over the twelve questions read today.
    const today = scoresFrom(SEED_QUESTIONS.map((q) => readingsOn(SEED, q.id, ['2026-11-10'])[0]!));
    for (const [metric, value] of Object.entries(today)) {
      expect(rows.find((x) => x.metric === metric && x.date === '2026-11-10')?.value, metric).toBe(value);
    }

    // The writes are one transaction: a question row the database refuses undoes the points written before it.
    const before = JSON.stringify(rows);
    r.deps.db.exec("CREATE TRIGGER refuse_queries BEFORE INSERT ON visibility_queries BEGIN SELECT RAISE(ABORT, 'refused'); END");
    setDemoOffsetMs(DAY); // tomorrow: every point would move
    expect(await syncVisibility(r.deps, signal())).toBe('failed');
    expect(JSON.stringify(r.scoreRows())).toBe(before);
    expect(r.count('SELECT COUNT(*) FROM visibility_queries')).toBe(12);
    expect(syncState(r.deps.db).as_of).toBe('2026-11-10');
  });

  it('a failed sync keeps the old data and records the error class', async () => {
    const r = await rig();
    await syncVisibility(r.deps, signal());
    const rows = JSON.stringify(r.scoreRows());
    const questions = JSON.stringify(r.deps.db.prepare('SELECT * FROM visibility_queries ORDER BY id').all());

    // The provider goes away; a day later the next sync fails and changes nothing but the try.
    await r.mocks.close();
    up.splice(0);
    setDemoOffsetMs(DAY);
    expect(await syncVisibility(r.deps, signal())).toBe('failed');
    expect(JSON.stringify(r.scoreRows())).toBe(rows);
    expect(JSON.stringify(r.deps.db.prepare('SELECT * FROM visibility_queries ORDER BY id').all())).toBe(questions);
    expect(syncState(r.deps.db)).toEqual({ as_of: '2026-11-10', last_ok_at: T0, last_try_at: '2026-11-11T17:00:00.000Z', error_class: 'unavailable' });
  });

  it('the tick syncs once a practice day after 06:15; a demo-time jump to the next day syncs again', async () => {
    restore = null;
    let clockMs = Date.parse('2026-11-10T12:00:00.000Z'); // 05:00 in Phoenix
    setClockForTests(() => clockMs);
    const r = await rig({ freeze: false });
    await syncVisibility(r.deps, signal()); // data already there, so the start does not sync
    expect(get(r, 'get_scores')).toBe(1);

    const job = startVisibilitySync(r.deps, 5);
    let stopped = false;
    stops.push(async () => {
      if (!stopped) await job.stop();
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(get(r, 'get_scores')).toBe(1);

    // 06:20: one sync. Later that day: none.
    clockMs = Date.parse('2026-11-10T13:20:00.000Z');
    await vi.waitFor(() => expect(syncState(r.deps.db).last_ok_at).toBe('2026-11-10T13:20:00.000Z'), { timeout: 8000, interval: 10 });
    expect(get(r, 'get_scores')).toBe(2);
    clockMs = Date.parse('2026-11-10T22:00:00.000Z');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(get(r, 'get_scores')).toBe(2);

    // A demo-time jump of one day, to 07:00: the next practice day syncs once more.
    expect(demoOffsetMs()).toBe(0);
    setDemoOffsetMs(DAY);
    clockMs = Date.parse('2026-11-10T14:00:00.000Z');
    await vi.waitFor(() => expect(syncState(r.deps.db).as_of).toBe('2026-11-11'), { timeout: 8000, interval: 10 });
    expect(get(r, 'get_scores')).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(get(r, 'get_scores')).toBe(3);
    await job.stop();
    stopped = true;
  });

  it('syncs at start only when no data has been read', async () => {
    const r = await rig();
    const job = startVisibilitySync(r.deps, 60_000);
    stops.push(() => job.stop());
    await vi.waitFor(() => expect(syncState(r.deps.db).as_of).toBe('2026-11-10'), { timeout: 8000, interval: 10 });
    expect(get(r, 'get_scores')).toBe(1);
    await job.stop();
    // A second start finds the data and leaves the provider alone.
    const again = startVisibilitySync(r.deps, 60_000);
    stops.push(() => again.stop());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(get(r, 'get_scores')).toBe(1);
  });

  it('two refreshes at once make one provider call', async () => {
    const r = await rig();
    const both = await Promise.all([syncVisibility(r.deps, signal()), syncVisibility(r.deps, signal())]);
    expect(both).toEqual(['ok', 'ok']);
    expect([get(r, 'get_scores'), get(r, 'list_tracked_queries')]).toEqual([1, 1]);
    expect(visibilitySyncRunning(r.deps.db)).toBe(false);
    // Once it has finished, the next call is a new sync.
    expect(await syncVisibility(r.deps, signal())).toBe('ok');
    expect(get(r, 'get_scores')).toBe(2);
  });

  it('no connector, no sync', async () => {
    const r = await rig({ connector: false });
    expect(await syncVisibility(r.deps, signal())).toBe('no_connector');
    const job = startVisibilitySync(r.deps, 5);
    stops.push(() => job.stop());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([get(r, 'get_scores'), get(r, 'list_tracked_queries')]).toEqual([0, 0]);
    expect(r.count('SELECT COUNT(*) FROM visibility_scores') + r.count('SELECT COUNT(*) FROM visibility_queries')).toBe(0);
    expect(syncState(r.deps.db)).toEqual({ as_of: null, last_ok_at: null, last_try_at: null, error_class: null });
  });

  it('stop() waits for a sync in flight, and no tick follows', async () => {
    const r = await rig();
    // The provider call hangs until the sync is aborted, and then takes 60 ms to answer, so stop() has something to wait for.
    const real = r.deps.connectors;
    let calls = 0;
    r.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'visibility' || client === null) return client;
        return {
          ...client,
          call: (_name: string, _args: unknown, s: AbortSignal) => {
            calls += 1;
            return new Promise((resolve) => s.addEventListener('abort', () => setTimeout(() => resolve({ ok: false, code: 'timeout' }), 60)));
          },
        };
      }) as typeof real.forRole,
    };
    const job = startVisibilitySync(r.deps, 5);
    stops.push(() => job.stop());
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 4000, interval: 10 });
    expect(visibilitySyncRunning(r.deps.db)).toBe(true);
    await job.stop();
    expect(visibilitySyncRunning(r.deps.db)).toBe(false);
    // A shutdown is not the provider's fault: nothing is recorded.
    expect(syncState(r.deps.db)).toEqual({ as_of: null, last_ok_at: null, last_try_at: null, error_class: null });

    // No tick follows, even with the day's slot open.
    setClockForTests(() => Date.parse('2026-11-11T13:20:00.000Z'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBe(1);
    expect(r.count("SELECT COUNT(*) FROM workflow_daily WHERE key = 'visibility:sync'")).toBe(0);
  });
  it('a claimed day whose sync fails is given back, so the next tick tries again, and a landed sync keeps the day', async () => {
    let clockMs = Date.parse('2026-11-10T12:00:00.000Z'); // 05:00 in Phoenix
    setClockForTests(() => clockMs);
    const r = await rig({ freeze: false });
    await syncVisibility(r.deps, signal()); // data already there, so the start does not sync
    const real = r.deps.connectors;
    let fail = true;
    let attempts = 0;
    r.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'visibility' || client === null) return client;
        return {
          ...client,
          call: (name: string, args: unknown, s: AbortSignal) => {
            if (name === 'get_scores') attempts += 1;
            return fail ? Promise.resolve({ ok: false, code: 'unavailable' }) : (client.call as (n: string, a: unknown, s: AbortSignal) => Promise<unknown>)(name, args, s);
          },
        };
      }) as typeof real.forRole,
    };
    const job = startVisibilitySync(r.deps, 5);
    stops.push(() => job.stop());
    // 06:20: the first tick claims the day and fails; the claim is given back, so a later tick calls the provider again.
    clockMs = Date.parse('2026-11-10T13:20:00.000Z');
    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3), { timeout: 8000, interval: 10 });
    expect(syncState(r.deps.db).error_class).toBe('unavailable');
    // The provider is back: one sync lands, and the day stays claimed.
    fail = false;
    await vi.waitFor(() => expect(syncState(r.deps.db).last_ok_at).toBe('2026-11-10T13:20:00.000Z'), { timeout: 8000, interval: 10 });
    const landed = attempts;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(attempts).toBe(landed);
  });

  it('a sync after a change waits out one already running, then runs its own', async () => {
    const r = await rig();
    const real = r.deps.connectors;
    let scoreCalls = 0;
    r.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'visibility' || client === null) return client;
        return {
          ...client,
          call: async (name: string, args: unknown, s: AbortSignal) => {
            if (name === 'get_scores') {
              scoreCalls += 1;
              await new Promise((resolve) => setTimeout(resolve, 120)); // the running sync is slow, so the second caller arrives while it runs
            }
            return (client.call as (n: string, a: unknown, s: AbortSignal) => Promise<unknown>)(name, args, s);
          },
        };
      }) as typeof real.forRole,
    };
    const running = syncVisibility(r.deps, signal());
    expect(visibilitySyncRunning(r.deps.db)).toBe(true);
    const after = syncVisibilityAfterChange(r.deps, signal());
    expect(await Promise.all([running, after])).toEqual(['ok', 'ok']);
    expect(scoreCalls).toBe(2);
  });
});
