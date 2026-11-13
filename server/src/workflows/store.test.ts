import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, testAudience, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import { CADENCE_PRIORITY, OUTREACH_PRIORITIES } from '../contracts.js';
import { batchCaps } from '../gate/gate.js';
import { AUDIENCES } from './audiences.js';
import { PATTERN_ENGINES } from './engines.js';
import { WORKFLOW_SEEDS } from './seeds.js';
import { CAPS_SETTING, getWorkflow, insertWorkflow, keyFor, listWorkflows, saveSettings, seedWorkflows } from './store.js';
import { SettingsError } from './templates.js';
import type { WorkflowSeed } from './types.js';

let t: TmpDb | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

const admin = { kind: 'staff', id: 7 } as const;
const aud = testAudience();
const opts = { audiences: [aud] };

const seed = (key: string, over: Partial<WorkflowSeed> = {}): WorkflowSeed => ({
  key,
  name: `Seed ${key}`,
  description: 'A test seed.',
  pattern: 'cadence',
  kind: 'recall',
  settings: testCadence(),
  on_in_atlantic: true,
  banner: null,
  ...over,
});

const capsRaw = (db: TmpDb['db']): string | undefined =>
  (db.prepare('SELECT value FROM settings WHERE key = ?').get(CAPS_SETTING) as { value: string } | undefined)?.value;

describe('workflow store', () => {
  it('the registries are lists, CADENCE_PRIORITY is the gate order without waitlist_offer', () => {
    expect(CADENCE_PRIORITY).toEqual(OUTREACH_PRIORITIES.filter((p) => p !== 'waitlist_offer'));
    // Union-merged lists that later tasks each add a line to: pin their shape, never their length.
    const lists = [AUDIENCES.map((a) => a.key), WORKFLOW_SEEDS.map((s) => s.key), PATTERN_ENGINES.map((e) => e.pattern)];
    for (const keys of lists) expect(new Set(keys).size).toBe(keys.length);
    expect(PATTERN_ENGINES.map((e) => e.pattern)).toContain('cadence');
  });

  it('seeds each absent key once, on only under atlantic, never over an edit; an invalid seed is skipped by key and codes', () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    t = tmpDb();
    const cap = captureLogger();
    const bad = seed('wf_bad', { settings: testCadence({ daily_cap: 0 }) });
    const out = seedWorkflows(t.db, 'atlantic', [seed('wf_on'), seed('wf_off', { on_in_atlantic: false }), bad], { ...opts, log: cap.log });
    expect(out).toEqual({ written: ['wf_on', 'wf_off'], skipped: [{ key: 'wf_bad', codes: ['out_of_range'] }] });
    expect(listWorkflows(t.db).map((w) => [w.key, w.status, w.version])).toEqual([
      ['wf_on', 'on', 1],
      ['wf_off', 'off', 1],
    ]);
    const warned = cap.lines().filter((l) => l.msg === 'workflow seed skipped');
    expect(warned).toEqual([expect.objectContaining({ key: 'wf_bad', codes: ['out_of_range'] })]);
    expect(cap.text()).not.toContain('cleaning');

    // An edit, then a second seeding: the edit stands and nothing is written again.
    saveSettings(t.db, 'wf_on', testCadence({ daily_cap: 7 }), admin, opts);
    expect(seedWorkflows(t.db, 'atlantic', [seed('wf_on'), seed('wf_off')], opts).written).toEqual([]);
    const on = getWorkflow(t.db, 'wf_on');
    expect([on?.version, (on?.settings as { daily_cap: number }).daily_cap]).toEqual([2, 7]);

    // Under no profile a seed starts off.
    const t2 = tmpDb();
    try {
      seedWorkflows(t2.db, 'none', [seed('wf_on')], opts);
      expect(getWorkflow(t2.db, 'wf_on')?.status).toBe('off');
    } finally {
      t2.cleanup();
    }
  });

  it('a save writes an append-only version and the batch cap, keeping the other keys', () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    t = tmpDb();
    t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ other_flow: 3 }), CAPS_SETTING);
    seedWorkflows(t.db, 'none', [seed('wf_a')], opts);
    expect(batchCaps(t.db)).toEqual({ other_flow: 3, wf_a: 20 });
    saveSettings(t.db, 'wf_a', testCadence({ daily_cap: 12 }), admin, opts);
    expect(batchCaps(t.db)).toEqual({ other_flow: 3, wf_a: 12 });
    const versions = t.db.prepare('SELECT version, created_by_kind, created_by_id FROM workflow_versions ORDER BY version').all();
    expect(versions).toEqual([
      { version: 1, created_by_kind: 'system', created_by_id: null },
      { version: 2, created_by_kind: 'staff', created_by_id: 7 },
    ]);
    expect(() => t!.db.prepare("UPDATE workflow_versions SET settings = '{}'").run()).toThrow(/append-only/);
    expect(() => t!.db.prepare('DELETE FROM workflow_versions').run()).toThrow(/append-only/);
    // A refused save writes nothing.
    expect(() => saveSettings(t!.db, 'wf_a', testCadence({ daily_cap: 501 }), admin, opts)).toThrow(SettingsError);
    expect([getWorkflow(t.db, 'wf_a')?.version, batchCaps(t.db).wf_a]).toEqual([2, 12]);
  });

  it('an unreadable caps map is rebuilt from every cadence’s own cap, never the default, and logged', () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    t = tmpDb();
    seedWorkflows(t.db, 'none', [seed('wf_a'), seed('wf_b', { settings: testCadence({ daily_cap: 9 }) })], opts);
    t.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify([1, 2]), CAPS_SETTING);
    // The gate now holds every workflow at 0: wf_b is held.
    expect(batchCaps(t.db)).toEqual({});
    const cap = captureLogger();
    saveSettings(t.db, 'wf_a', testCadence({ daily_cap: 15 }), admin, { ...opts, log: cap.log });
    expect(JSON.parse(capsRaw(t.db) ?? 'null')).toEqual({ wf_a: 15, wf_b: 9 });
    expect(cap.lines()).toEqual([expect.objectContaining({ setting: 'outreach_batch_caps', rebuilt: true })]);
  });

  it('a workflow named Lifecycle never takes the key lifecycle', () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    t = tmpDb();
    // A created workflow's key is `<kind>_<n>` (FD-44's re-review): the name never reaches it. `lifecycle` is also a reserved
    // word, so no future key rule can hand out the segment that GET /api/workflows/lifecycle answers.
    const key = keyFor(t.db, 'recall');
    expect(key).toMatch(/^recall_\d+$/);
    insertWorkflow(t.db, { key, name: 'Lifecycle', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), admin);
    expect(getWorkflow(t.db, 'lifecycle')).toBeNull();
    expect(getWorkflow(t.db, key)?.name).toBe('Lifecycle');
  });
});
