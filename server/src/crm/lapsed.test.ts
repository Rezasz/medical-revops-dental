import { afterEach, expect, it } from 'vitest';
import { buildTestApp, testEnv } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Patient } from '../integrations/contracts/pms.js';
import { demoOffsetMs, setDemoOffsetMs } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import { startMocks } from '../mocks/harness.js';
import { listPatients } from './queries.js';
import { runFullSync } from './sync.js';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

// FD-95: the mock's lapsed patients are what the Dormant filter lists, from the mock to the CRM mirror. Only counts and
// ids are checked; the mock's people are fictional and nothing here prints them.
it("the mock's lapsed patients are the Dormant filter", async () => {
  const mocks = await startMocks();
  cleanups.push(() => mocks.close());
  const offset = demoOffsetMs();
  cleanups.push(() => setDemoOffsetMs(offset));
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect(await runFullSync(t.deps)).toMatchObject({ ok: true, kind: 'full' });

  // Who the mock lapsed, read from its own store by the rule in the plan, not by the filter under test.
  const today = mocks.ctx.today();
  const windowStart = addDays(today, -21);
  const dormantSince = addDays(today, -540);
  const visits = mocks.store.list<Appointment>('appointment');
  const booked = new Set(visits.filter((a) => a.date >= windowStart).map((a) => a.patient_id));
  const lapsed = mocks.store
    .list<Patient>('patient')
    .filter((p) => p.status === 'active' && p.last_visit !== null && p.last_visit < dormantSince && !booked.has(p.id))
    .map((p) => p.id)
    .sort();
  expect(lapsed).toHaveLength(30);

  const page = listPatients(t.db, { filter: 'dormant', limit: 100 }, today);
  expect(page.patients.map((p) => p.id).sort()).toEqual(lapsed);
  expect(page.counts.dormant).toBe(30);
  expect(page.next_cursor).toBeNull();
  // the filter's label is on each of them
  for (const p of page.patients) expect(p.labels).toContain('dormant');
});
