import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addCrmPatient, makeDeps, testAudience, testCadence, testEnv, tmpDb, type TestDeps } from '../../test/helpers.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { openDb, type Db } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { startMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { getPracticeProfile } from '../practice/profile.js';
import { claimDaily, createScheduler } from './scheduler.js';
import { insertWorkflow } from './store.js';
import type { PatternEngine } from './types.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const TODAY = '2026-11-10'; // a Tuesday: the window is 08:00–19:00
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

function freeze(at: Date): void {
  const ms = at.getTime();
  setClockForTests(() => ms);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('the workflow scheduler', () => {
  it('a tick during a tick waits, then runs once more', async () => {
    freeze(phx(TODAY, '10:00'));
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    insertWorkflow(tmp.db, { key: 'wf_probe', name: 'Probe', description: '', pattern: 'exception', kind: null, status: 'on', seeded: false, banner: null }, {}, { kind: 'system' });
    const gates: { promise: Promise<void>; resolve: () => void }[] = [];
    let running = 0;
    let most = 0;
    const engine: PatternEngine<Record<string, never>> = {
      pattern: 'exception',
      settings: z.strictObject({}),
      async tick() {
        running += 1;
        most = Math.max(most, running);
        const g = deferred();
        gates.push(g);
        await g.promise;
        running -= 1;
      },
      live: () => {
        throw new Error('unused');
      },
    };
    const scheduler = createScheduler(deps, { engines: [engine as PatternEngine] });

    const first = scheduler.tick();
    await flush();
    expect(gates).toHaveLength(1);
    const second = scheduler.tick();
    await flush();
    // The second waits for the first: its engine has not been called yet.
    expect(gates).toHaveLength(1);
    gates[0]?.resolve();
    expect(await first).toMatchObject({ workflows: 1 });
    await flush();
    expect(gates).toHaveLength(2);
    gates[1]?.resolve();
    expect(await second).toMatchObject({ workflows: 1 });
    expect(most).toBe(1);

    // stop() waits for the running tick.
    const third = scheduler.tick();
    await flush();
    let stopped = false;
    const stopping = scheduler.stop().then(() => {
      stopped = true;
    });
    await flush();
    expect(stopped).toBe(false);
    gates[2]?.resolve();
    await third;
    await stopping;
    expect(stopped).toBe(true);
    expect(gates).toHaveLength(3);
  });

  it('a start after a stop ticks the engines again, with a live signal (FD-157)', async () => {
    freeze(phx(TODAY, '10:00'));
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    insertWorkflow(tmp.db, { key: 'wf_probe', name: 'Probe', description: '', pattern: 'exception', kind: null, status: 'on', seeded: false, banner: null }, {}, { kind: 'system' });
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
    const scheduler = createScheduler(deps, { engines: [engine as PatternEngine] });
    scheduler.start();
    await scheduler.stop();
    // Stopped and not started again (shutdown): a tick runs nothing.
    expect(await scheduler.tick()).toMatchObject({ workflows: 0 });
    // The demo reset starts it again: the next tick runs the workflow's engine, and its signal is not the stopped one.
    scheduler.start();
    cleanups.push(() => scheduler.stop());
    expect(await scheduler.tick()).toMatchObject({ workflows: 1 });
    expect(aborted).toEqual([false]);
  });

  it('demo time moves due runs', async () => {
    freeze(phx(TODAY, '10:00'));
    const realAt = realNowMs();
    const mocks = await startMocks({ modules: [messagingModule] });
    cleanups.push(() => mocks.close());
    const secret = (n: string): string => mocks.ctx.secret(n);
    const env = testEnv({
      SEED_CONNECTORS: 'mocks',
      MOCKS_URL: mocks.url,
      MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
      MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
      MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
      MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
    });
    const { deps, tmp }: { deps: TestDeps; tmp: { db: Db; cleanup(): void } } = makeDeps({ env });
    cleanups.push(async () => {
      await deps.connectors.close();
      tmp.cleanup();
    });
    seedChannelsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
    deps.channels.reload();
    setOutreachPaused(tmp.db, false);
    deps.scheduler = createScheduler(deps, { audiences: [testAudience()] });
    // Due tomorrow at 10:00 practice time.
    addCrmPatient(tmp.db, { id: 'p_demo', phone: '+16025550161', recall_due: '2026-11-11', contact_email: false });
    insertWorkflow(
      tmp.db,
      { key: 'wf_demo', name: 'Demo', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null },
      testCadence(),
      { kind: 'system' },
    );
    const sent = (): number => listMockMessages(mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound').length;

    await deps.scheduler.tick();
    expect(sent()).toBe(0);
    expect(tmp.db.prepare("SELECT next_due_at FROM workflow_runs WHERE subject_id = 'p_demo'").pluck().get()).toBe(phx('2026-11-11', '10:00').toISOString());

    // The demo jumps the practice a day ahead; real time stays where it was.
    setDemoOffsetMs(86_400_000);
    await deps.scheduler.tick();
    expect(realNowMs()).toBe(realAt);
    expect(sent()).toBe(1);
  });

  it('claimDaily is true once per practice day after its time, and once after a jump of several days', () => {
    freeze(phx(TODAY, '06:00'));
    const tmp = tmpDb();
    cleanups.push(() => tmp.cleanup());
    const other = openDb(tmp.file);
    cleanups.push(() => {
      other.close();
    });
    const profile = getPracticeProfile(tmp.db);
    const claim = (db: Db, date: string, time: string): boolean => claimDaily(db, 'probe_daily', '07:00', phx(date, time), profile);

    expect(claim(tmp.db, TODAY, '06:59')).toBe(false);
    expect(claim(tmp.db, TODAY, '07:00')).toBe(true);
    // A second process on the same file never takes the same day.
    expect(claim(other, TODAY, '07:01')).toBe(false);
    expect(claim(tmp.db, TODAY, '18:00')).toBe(false);
    expect(claim(tmp.db, '2026-11-11', '06:30')).toBe(false);
    expect(claim(other, '2026-11-11', '07:30')).toBe(true);
    expect(claim(tmp.db, '2026-11-11', '23:59')).toBe(false);
    // A jump of several days: true once, then not again that day.
    expect(claim(tmp.db, '2026-11-16', '09:00')).toBe(true);
    expect(claim(other, '2026-11-16', '09:05')).toBe(false);
    expect(claim(tmp.db, '2026-11-16', '20:00')).toBe(false);
    // Another key has its own day.
    expect(claimDaily(tmp.db, 'probe_other', '07:00', phx('2026-11-16', '09:00'), profile)).toBe(true);
  });
});
