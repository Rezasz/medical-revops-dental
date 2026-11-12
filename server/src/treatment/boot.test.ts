import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, freezeClock, testEnv, type TestApp } from '../../test/helpers.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { wireServices } from '../services.js';
import { listScenarios } from '../assistant/scenarios.js';

let t: TestApp | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  restore?.();
  restore = undefined;
});

const stepsOf = (app: TestApp): string => app.db.prepare("SELECT steps FROM scenarios WHERE key = 'treatment_followup'").pluck().get() as string;

describe('boot: the treatment scenario upgrade', () => {
  it('wireServices under atlantic teaches the seeded scenario record_treatment_reason; under none it leaves it', async () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    t = await buildTestApp({ env: testEnv({ INSTALL_PROFILE: 'none' }) });
    seedAtlanticSetup(t.db);
    const seeded = stepsOf(t);
    expect(seeded).not.toContain('record_treatment_reason');

    wireServices(t.deps, { keep: ['chatModel', 'connectors'] });
    expect(stepsOf(t)).toBe(seeded);

    t.deps.env = testEnv({ INSTALL_PROFILE: 'atlantic' });
    wireServices(t.deps, { keep: ['chatModel', 'connectors'] });
    expect(stepsOf(t)).toContain('@record_treatment_reason');
    expect(listScenarios(t.db).find((s) => s.key === 'treatment_followup')?.steps).toBe(stepsOf(t));

    // A second boot changes nothing.
    const stamp = t.db.prepare("SELECT updated_at FROM scenarios WHERE key = 'treatment_followup'").pluck().get();
    const upgraded = stepsOf(t);
    wireServices(t.deps, { keep: ['chatModel', 'connectors'] });
    expect(stepsOf(t)).toBe(upgraded);
    expect(t.db.prepare("SELECT updated_at FROM scenarios WHERE key = 'treatment_followup'").pluck().get()).toBe(stamp);
  });
});
