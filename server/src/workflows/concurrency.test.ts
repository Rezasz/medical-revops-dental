import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, makeDeps, testAudience, testCadence, testEnv, tmpDb } from '../../test/helpers.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { openDb } from '../db/index.js';
import { setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { startMocks } from '../mocks/harness.js';
import { listMockMessages, messagingModule } from '../mocks/messaging/module.js';
import { createScheduler } from './scheduler.js';
import { insertWorkflow } from './store.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

describe('two schedulers', () => {
  it('two schedulers on two connections tick at once and every step is sent exactly once', async () => {
    const at = zonedInstant('2026-11-10', '10:00', PRACTICE_TIME_ZONE).getTime();
    setClockForTests(() => at);
    const mocks = await startMocks({ modules: [messagingModule] });
    cleanups.push(() => mocks.close());
    const env = testEnv({
      SEED_CONNECTORS: 'mocks',
      MOCKS_URL: mocks.url,
      MOCK_SMS_API_KEY: mocks.ctx.secret('MOCK_SMS_API_KEY'),
      MOCK_SMS_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SMS_WEBHOOK_SECRET'),
    });
    const tmp = tmpDb();
    const second = openDb(tmp.file);
    const a = makeDeps({ env }, tmp).deps;
    const b = makeDeps({ env }, { ...tmp, db: second, cleanup: () => second.close() }).deps;
    cleanups.push(async () => {
      await a.connectors.close();
      await b.connectors.close();
      second.close();
      tmp.cleanup();
    });
    seedChannelsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
    a.channels.reload();
    b.channels.reload();
    setOutreachPaused(tmp.db, false);
    for (let i = 0; i < 40; i += 1) {
      addCrmPatient(tmp.db, { id: `c_${String(i).padStart(2, '0')}`, phone: `+160255501${String(i).padStart(2, '0')}`, recall_due: '2026-11-10', contact_email: false });
    }
    insertWorkflow(tmp.db, { key: 'wf_race', name: 'Race', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, testCadence({ daily_cap: 100 }), {
      kind: 'system',
    });
    const aud = testAudience();
    a.scheduler = createScheduler(a, { audiences: [aud] });
    b.scheduler = createScheduler(b, { audiences: [aud] });

    for (let round = 0; round < 6; round += 1) await Promise.all([a.scheduler.tick(), b.scheduler.tick()]);

    const outbox = listMockMessages(mocks.ctx, { channel: 'sms' }).filter((m) => m.direction === 'outbound');
    const refOf = new Map((tmp.db.prepare('SELECT id, client_ref FROM send_log').all() as { id: number; client_ref: string }[]).map((r) => [`send_${r.id}`, r.client_ref]));
    const perRef = new Map<string, number>();
    for (const m of outbox) {
      const ref = refOf.get(m.client_ref ?? '') ?? 'unknown';
      perRef.set(ref, (perRef.get(ref) ?? 0) + 1);
    }
    expect(outbox).toHaveLength(40);
    expect(perRef.size).toBe(40);
    expect([...perRef.values()].every((n) => n === 1)).toBe(true);
    expect([...perRef.keys()].every((ref) => /^wf:\d+:s1:1$/.test(ref))).toBe(true);
    expect(tmp.db.prepare("SELECT COUNT(*) FROM workflow_run_steps WHERE outcome = 'sent'").pluck().get()).toBe(40);
    expect(tmp.db.prepare('SELECT COUNT(*) FROM workflow_runs').pluck().get()).toBe(40);
  });
});
