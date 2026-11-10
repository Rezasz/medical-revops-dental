import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { Appointment, ScheduleBlock } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { addDays } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { DEFAULT_SCHEDULING_RULES, getSchedulingRules } from './rules.js';
import { findSlotsFor } from './service.js';

const TODAY = '2026-11-10'; // a Tuesday, 08:30 in Phoenix
const SEED = 20261110;

let t: TestApp | undefined;
let mocks: RunningMocks | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  await mocks?.close();
  mocks = undefined;
  setClockForTests(null);
});

/** The app's own database and connector registry, with the pms connector pointing at the in-process mock Dentrix. */
async function withDentrix(): Promise<TestApp> {
  // Frozen before the mocks start: the dataset is generated around today, and its free time stops at now.
  setClockForTests(() => Date.parse(`${TODAY}T08:30:00-07:00`));
  mocks = await startMocks({ modules: [dentrixModule], seed: SEED });
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  t = await buildTestApp({ env });
  expect(seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY)).created).toEqual(['pms']);
  return t;
}

const hm = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const live = (a: Appointment): boolean => a.status !== 'cancelled';

/** Appointments and blocks over the dataset window (21 days either side of today), in the tools' own page sizes. */
async function windowOf(app: TestApp): Promise<{ appointments: Appointment[]; blocks: ScheduleBlock[] }> {
  const pms = app.deps.connectors.forRole('pms')!;
  const from = addDays(TODAY, -21);
  const to = addDays(TODAY, 21);
  const appointments = await pms.call('list_appointments', { from, to });
  const early = await pms.call('list_schedule_blocks', { from, to: addDays(TODAY, -1) });
  const late = await pms.call('list_schedule_blocks', { from: TODAY, to });
  if (!appointments.ok || !early.ok || !late.ok) throw new Error('the mock Dentrix did not answer');
  return { appointments: appointments.value.appointments, blocks: [...early.value.blocks, ...late.value.blocks] };
}

describe('the scheduling service', () => {
  it("every mock appointment sits in a block its default rule allows, with the rule's length", async () => {
    const app = await withDentrix();
    const { appointments, blocks } = await windowOf(app);
    const rules = getSchedulingRules(app.db);
    const providers = await app.deps.connectors.forRole('pms')!.call('list_providers', {});
    if (!providers.ok) throw new Error('no providers');
    const kindOf = new Map(providers.value.providers.map((p) => [p.id, p.kind]));

    const checked = appointments.filter(live);
    // A window with nothing in it would pass vacuously.
    expect(checked.length).toBeGreaterThan(100);
    const problems: string[] = [];
    for (const a of checked) {
      const rule = rules.types.find((r) => r.type === a.type)!;
      const block = blocks.find((b) => b.provider_id === a.provider_id && b.date === a.date && b.start <= a.start && a.end <= b.end);
      if (!block) problems.push(`${a.id}: in no block`);
      else if (!rule.blocks.some((k) => k === block.kind)) problems.push(`${a.id}: ${a.type} in ${block.kind}`);
      if (hm(a.end) - hm(a.start) !== rule.minutes) problems.push(`${a.id}: ${a.type} lasts ${hm(a.end) - hm(a.start)}`);
      if (!('kind' in rule.provider) || kindOf.get(a.provider_id) !== rule.provider.kind) problems.push(`${a.id}: ${a.type} with the wrong provider`);
    }
    expect(problems).toEqual([]);
    // Every type the dataset books has a rule of its own.
    for (const type of new Set(checked.map((a) => a.type))) expect(DEFAULT_SCHEDULING_RULES.types.map((r) => r.type)).toContain(type);
  });

  it('slots found through the mock Dentrix overlap no appointment', async () => {
    const app = await withDentrix();
    const outcome = await findSlotsFor(app.deps, { type: 'prophy', from: TODAY, to: addDays(TODAY, 6) });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.slots).toHaveLength(3);

    const { appointments, blocks } = await windowOf(app);
    for (const s of outcome.slots) {
      const block = blocks.find((b) => b.id === s.block_id);
      expect(block?.kind, 'the slot sits in a hygiene block').toBe('hygiene');
      expect(s.block_kind).toBe('hygiene');
      expect(s.provider_id).toBe(block?.provider_id);
      expect(hm(s.start)).toBeGreaterThanOrEqual(hm(block!.start));
      expect(hm(s.end)).toBeLessThanOrEqual(hm(block!.end));
      // Nothing is offered that starts sooner than the two hours of notice from 08:30.
      if (s.date === TODAY) expect(hm(s.start)).toBeGreaterThanOrEqual(hm('10:30'));
      const clash = appointments.filter(live).filter((a) => a.date === s.date && (a.provider_id === s.provider_id || a.operatory_id === s.operatory_id) && a.start < s.end && s.start < a.end);
      expect(clash, `${s.date} ${s.start}`).toEqual([]);
    }
  });

  it('no pms connector gives no_pms', async () => {
    const bare = await buildTestApp();
    try {
      expect(await findSlotsFor(bare.deps, { type: 'prophy', from: TODAY, to: TODAY })).toEqual({ ok: false, code: 'no_pms' });
    } finally {
      await bare.cleanup();
    }
  });

  it('a connector error comes back as its code', async () => {
    const app = await withDentrix();
    const unknown = await findSlotsFor(app.deps, { type: 'prophy', from: TODAY, to: TODAY, provider_id: 'prov_nobody' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).not.toBe('no_pms');
  });
});
