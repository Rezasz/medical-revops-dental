import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeDeps, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type SyncResult } from '../contracts.js';
import { parseEnv } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import type { MockModule } from '../mocks/app.js';
import { READ_TOOLS } from '../mocks/dentrix/read.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { WRITE_TOOLS } from '../mocks/dentrix/write.js';
import { startMocks } from '../mocks/harness.js';
import { mountMcpServer } from '../mocks/mcp.js';
import { getSyncStatus } from './read.js';
import { startCrmScheduler, type CrmRunners } from './scheduler.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The demo has moved the practice three days and five hours ahead of the real clock.
const OFFSET = 3 * 24 * HOUR + 5 * HOUR;
// Practice time when the scheduler starts: ten to two in the morning in Phoenix.
const PRACTICE_START = Date.parse('2026-11-10T01:50:00-07:00');

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  vi.useRealTimers();
  setClockForTests(null);
});

function setup(env: Partial<TestDeps['env']> = {}): TestDeps {
  vi.useFakeTimers({ now: PRACTICE_START - OFFSET, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  setDemoOffsetMs(OFFSET);
  const { deps, tmp } = makeDeps({ env: testEnv({ NODE_ENV: 'development', ...env }) });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  return deps;
}

const done = (kind: SyncResult['kind']): SyncResult => ({
  kind,
  ok: true,
  error_class: null,
  counts: { patients: 0, appointments: 0, plans: 0, balances: 0, removed: 0 },
  last_seq: 1,
});

/** Runners that write down when (in practice time) each run started, and finish at once unless held. */
function recordingRunners(hold?: Promise<void>) {
  const runs: { kind: 'full' | 'incremental'; date: string; time: string }[] = [];
  const run = (kind: 'full' | 'incremental') => async (): Promise<SyncResult> => {
    const at = localParts(now(), PRACTICE_TIME_ZONE);
    runs.push({ kind, date: at.date, time: at.time });
    if (hold) await hold;
    return done(kind);
  };
  const runners: CrmRunners = { full: run('full'), incremental: run('incremental') };
  return { runs, runners };
}

describe('the CRM sync scheduler', () => {
  it('an incremental sync every interval and a full one at 02:00 practice time', async () => {
    const deps = setup({ CRM_SYNC_INTERVAL_MS: 5 * MINUTE });
    const { runs, runners } = recordingRunners();
    const scheduler = startCrmScheduler(deps, runners);
    cleanups.push(() => scheduler.stop());

    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    const times = (kind: string) => runs.filter((r) => r.kind === kind).map((r) => `${r.date} ${r.time}`);
    expect(times('incremental')).toEqual(['01:50', '01:55', '02:00', '02:05', '02:10', '02:15', '02:20'].map((t) => `2026-11-10 ${t}`));
    expect(times('full')).toEqual(['2026-11-10 02:00']);

    // A day later: one more full, at the next 02:00, and an incremental every five minutes in between.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(times('full')).toEqual(['2026-11-10 02:00', '2026-11-11 02:00']);
    expect(times('incremental')).toHaveLength(7 + 288);
  });

  it('stop waits for the running sync', async () => {
    const deps = setup();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const { runs, runners } = recordingRunners(hold);
    const scheduler = startCrmScheduler(deps, runners);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toHaveLength(1);

    let stopped = false;
    const stopping = scheduler.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    // Stopped: nothing more runs.
    await vi.advanceTimersByTimeAsync(2 * 24 * HOUR);
    expect(runs).toHaveLength(1);
  });

  it('a nightly full sync that finds the lock busy is tried again at each check until it runs', async () => {
    const deps = setup({ CRM_SYNC_INTERVAL_MS: HOUR });
    const runs: { kind: 'full' | 'incremental'; time: string; ok: boolean }[] = [];
    // An admin's run holds the lock over 02:00 and the next minute.
    let busyLeft = 2;
    const record = (kind: 'full' | 'incremental', ok: boolean): SyncResult => {
      runs.push({ kind, time: localParts(now(), PRACTICE_TIME_ZONE).time, ok });
      return ok ? done(kind) : { kind, ok: false, error_class: 'busy', counts: done(kind).counts, last_seq: null };
    };
    const runners: CrmRunners = {
      incremental: async () => record('incremental', true),
      full: async () => record('full', !(busyLeft-- > 0)),
    };
    const scheduler = startCrmScheduler(deps, runners);
    cleanups.push(() => scheduler.stop());

    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(runs.filter((r) => r.kind === 'full')).toEqual([
      { kind: 'full', time: '02:00', ok: false },
      { kind: 'full', time: '02:01', ok: false },
      { kind: 'full', time: '02:02', ok: true },
    ]);
    // Once it ran, it is not due again until the next night.
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(runs.filter((r) => r.kind === 'full')).toHaveLength(3);
  });

  it('a busy nightly full whose retry runs past the next check runs once that night', async () => {
    const deps = setup({ CRM_SYNC_INTERVAL_MS: HOUR });
    const fulls: string[] = [];
    let first = true;
    const runners: CrmRunners = {
      incremental: async () => done('incremental'),
      // The first full finds the lock busy; every later one holds it for three minutes, so checks come while it runs.
      full: async () => {
        const at = localParts(now(), PRACTICE_TIME_ZONE);
        if (first) {
          first = false;
          fulls.push(`${at.date} ${at.time} busy`);
          return { ...done('full'), ok: false, error_class: 'busy', last_seq: null };
        }
        fulls.push(`${at.date} ${at.time} ok`);
        await new Promise((resolve) => setTimeout(resolve, 3 * MINUTE));
        return done('full');
      },
    };
    const scheduler = startCrmScheduler(deps, runners);
    cleanups.push(() => scheduler.stop());

    await vi.advanceTimersByTimeAsync(4 * HOUR);
    expect(fulls).toEqual(['2026-11-10 02:00 busy', '2026-11-10 02:01 ok']);
    // The next night's full still runs at 02:00, and once.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(fulls).toEqual(['2026-11-10 02:00 busy', '2026-11-10 02:01 ok', '2026-11-11 02:00 ok']);
  });

  it('a nightly check that finds a full still running queues no other', async () => {
    const deps = setup({ CRM_SYNC_INTERVAL_MS: HOUR });
    const fulls: string[] = [];
    let long = true;
    const runners: CrmRunners = {
      incremental: async () => done('incremental'),
      // The first night's full is still running when the next night's check comes round.
      full: async () => {
        const at = localParts(now(), PRACTICE_TIME_ZONE);
        fulls.push(`${at.date} ${at.time}`);
        const ms = long ? 24 * HOUR + 5 * MINUTE : MINUTE;
        long = false;
        await new Promise((resolve) => setTimeout(resolve, ms));
        return done('full');
      },
    };
    const scheduler = startCrmScheduler(deps, runners);
    cleanups.push(() => scheduler.stop());

    await vi.advanceTimersByTimeAsync(24 * HOUR + 30 * MINUTE);
    expect(fulls).toEqual(['2026-11-10 02:00']);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(fulls).toEqual(['2026-11-10 02:00', '2026-11-12 02:00']);
  });

  it('a nightly full that fails for a reason other than busy is not tried again that night', async () => {
    const deps = setup({ CRM_SYNC_INTERVAL_MS: HOUR });
    const fulls: string[] = [];
    const runners: CrmRunners = {
      incremental: async () => done('incremental'),
      // A run stopped at its 15-minute limit: tried again at every check, it would hold the lock all day.
      full: async () => {
        const at = localParts(now(), PRACTICE_TIME_ZONE);
        fulls.push(`${at.date} ${at.time}`);
        return { ...done('full'), ok: false, error_class: 'runaway', last_seq: null };
      },
    };
    const scheduler = startCrmScheduler(deps, runners);
    cleanups.push(() => scheduler.stop());

    await vi.advanceTimersByTimeAsync(4 * HOUR);
    expect(fulls).toEqual(['2026-11-10 02:00']);
    // The next night tries again, once.
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(fulls).toEqual(['2026-11-10 02:00', '2026-11-11 02:00']);
  });

  it('stop ends a running sync within 2 s, and a full sync stopped that way writes nothing', async () => {
    // Real timers and a real Dentrix whose patient list answers only once the test lets it.
    let open!: () => void;
    const gate = { held: true, hit: false, opened: new Promise<void>((resolve) => (open = resolve)) };
    const held: MockModule = {
      ...dentrixModule,
      register(app, ctx) {
        if (ctx.store.get('practice', 'practice') === null) dentrixModule.seed?.(ctx);
        const tools = READ_TOOLS.map((t) =>
          t.name === 'list_patients'
            ? {
                ...t,
                handler: async (args: unknown, c: typeof ctx) => {
                  gate.hit = true;
                  if (gate.held) await gate.opened;
                  return t.handler(args as never, c);
                },
              }
            : t,
        );
        mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...tools, ...WRITE_TOOLS] });
      },
    };
    const mocks = await startMocks({ modules: [held] });
    cleanups.push(() => mocks.close());
    const env = testEnv({ NODE_ENV: 'development', SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    const { deps, tmp } = makeDeps({ env });
    cleanups.push(async () => {
      await deps.connectors.close();
      tmp.cleanup();
    });
    seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
    cleanups.push(() => {
      gate.held = false;
      open();
    });

    // Never synced: the first run is a full sync, caught at its patient list.
    const scheduler = startCrmScheduler(deps);
    for (let i = 0; i < 200 && !gate.hit; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(gate.hit).toBe(true);

    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      scheduler.stop().then(() => 'stopped'),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve('still running'), 2_000))),
    ]);
    clearTimeout(timer);
    cleanups.push(async () => {
      gate.held = false;
      open();
      await scheduler.stop();
    });
    expect(outcome).toBe('stopped');
    for (const table of ['crm_patients', 'crm_appointments', 'crm_treatment_plans', 'crm_balances', 'crm_providers']) {
      expect(tmp.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get(), table).toBe(0);
    }
    expect(getSyncStatus(tmp.db)).toMatchObject({ last_seq: null, full_synced_at: null, last_ok_at: null, last_run_kind: 'full', last_error_class: 'aborted', running: false });
  });

  it('does not start under NODE_ENV=test', async () => {
    const deps = setup({ NODE_ENV: 'test' });
    const { runs, runners } = recordingRunners();
    const scheduler = startCrmScheduler(deps, runners);
    await vi.advanceTimersByTimeAsync(25 * HOUR);
    await scheduler.stop();
    expect(runs).toEqual([]);
  });

  it('CRM_SYNC_INTERVAL_MS defaults when blank and is at least a minute', () => {
    const base = {
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'pw',
      ADMIN_MOBILE: '+16025550123',
      WA_BUSINESS_NUMBER: '+16025550124',
      SESSION_SECRET: 'x'.repeat(40),
      SETTINGS_KEY: Buffer.alloc(32, 3).toString('base64'),
      PUBLIC_URL: 'https://example.com',
      DATA_DIR: '/data',
      OPENAI_API_KEY: 'sk-1',
      LLM_PROVIDER: 'openai',
      LLM_MODEL: 'gpt-test',
    };
    const interval = (value: string | undefined) => {
      const r = parseEnv({ ...base, CRM_SYNC_INTERVAL_MS: value });
      return r.ok ? r.env.CRM_SYNC_INTERVAL_MS : r.problems.join('; ');
    };
    expect(interval(undefined)).toBe(300_000);
    expect(interval('')).toBe(300_000);
    expect(interval('  ')).toBe(300_000);
    expect(interval('60000')).toBe(60_000);
    expect(interval('59999')).toMatch(/^CRM_SYNC_INTERVAL_MS /);
    expect(interval('soon')).toMatch(/^CRM_SYNC_INTERVAL_MS /);
    // .env.example ships it blank.
    const example = readFileSync(fileURLToPath(new URL('../../../.env.example', import.meta.url)), 'utf8').split('\n');
    expect(example).toContain('CRM_SYNC_INTERVAL_MS=');
  });
});
