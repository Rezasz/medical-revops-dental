import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { getWorkflow, seedWorkflows } from '../workflows/store.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { CONTENT_APPROVAL_SEED, REVIEW_REPLY_APPROVAL_SEED, approvalSettings } from './approvals.js';
import { EXCEPTION_ACTIONS } from './actions.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { settingsOf } from './engine.js';
import { RECORDS_SEED, recordsSettings } from './records.js';
import { UNSIGNED_NOTES_SEED, unsignedNotesSettings } from './unsignedNotes.js';

// The four seeds of FD-57, their `ops_type`s and settings (decisions 2-4 of PM consult 29), checked at the places a
// slip would show: the seed list, the engine's settings union, the check list and a real seeding.
const FOUR = [RECORDS_SEED, UNSIGNED_NOTES_SEED, CONTENT_APPROVAL_SEED, REVIEW_REPLY_APPROVAL_SEED];
const OPS = { records_requests: 'exc_records', unsigned_notes: 'exc_unsigned_note', content_approval: 'exc_content_approval', review_reply_approval: 'exc_review_reply_approval' } as const;

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  restore?.();
  restore = undefined;
});

describe('the records, unsigned-note and approval seeds', () => {
  it('are the contract table: keys, names, pattern, settings, banners, on in Atlantic', () => {
    expect(FOUR.map((s) => ({ key: s.key, name: s.name, pattern: s.pattern, kind: s.kind, on: s.on_in_atlantic, settings: s.settings, banner: s.banner }))).toEqual([
      { key: 'records_requests', name: 'Records requests', pattern: 'exception', kind: null, on: true, settings: { team_key: 'front_office', due_business_days: 2 }, banner: null },
      { key: 'unsigned_notes', name: 'Unsigned clinical notes', pattern: 'exception', kind: null, on: true, settings: { team_key: 'clinical', at: '05:00' }, banner: null },
      { key: 'content_approval', name: 'Content approval', pattern: 'exception', kind: null, on: true, settings: { team_key: 'front_office' }, banner: 'Posts arrive here once Content is set up.' },
      { key: 'review_reply_approval', name: 'Review-reply approval', pattern: 'exception', kind: null, on: true, settings: { team_key: 'front_office' }, banner: 'Review replies arrive here once Reputation is set up.' },
    ]);
    // A created workflow's key ends `_<digits>` (FD-119), and a seed whose key a create took is skipped: none may look like one.
    for (const s of FOUR) expect(s.key).not.toMatch(/_\d+$/);
    // Each is one line of the shared seed list.
    for (const s of FOUR) expect(WORKFLOW_SEEDS).toContain(s);
    expect(new Set(WORKFLOW_SEEDS.map((s) => s.key)).size).toBe(WORKFLOW_SEEDS.length);
  });

  it('each queue has its own ops_type, so an item opens as its own check', () => {
    for (const [key, ops] of Object.entries(OPS)) expect(EXCEPTION_CHECKS.find((c) => c.key === key)?.ops_type).toBe(ops);
    // FD-54 finds an item's check by ops_type: two checks sharing one would answer for each other's items.
    const types = EXCEPTION_CHECKS.map((c) => c.ops_type);
    expect(new Set(types).size).toBe(types.length);
    // Every check of the four is found for its actions, and no action is listed for a check that does not exist.
    const keys = new Set(EXCEPTION_CHECKS.map((c) => c.key));
    for (const a of EXCEPTION_ACTIONS) for (const k of a.checks) expect(keys.has(k)).toBe(true);
    expect(new Set(EXCEPTION_ACTIONS).size).toBe(EXCEPTION_ACTIONS.length);
    const roles = Object.fromEntries(EXCEPTION_CHECKS.map((c) => [c.key, c.roles]));
    expect(roles).toMatchObject({ records_requests: [], unsigned_notes: ['pms'], content_approval: [], review_reply_approval: [] });
  });

  it("parse back unchanged through the engine's settings union and through their own check's schema", () => {
    const union = settingsOf(EXCEPTION_CHECKS);
    for (const s of FOUR) {
      const own = EXCEPTION_CHECKS.find((c) => c.key === s.key)?.settings.safeParse(s.settings);
      expect(own?.success, s.key).toBe(true);
      expect(own?.data, s.key).toEqual(s.settings);
      const through = union.safeParse(s.settings);
      expect(through.success, s.key).toBe(true);
      // The union takes the first schema that fits: a seed read back with another check's default added is changed.
      expect(through.data, s.key).toEqual(s.settings);
    }
  });

  it('settings are strict and bounded', () => {
    expect(recordsSettings.safeParse({ team_key: 'front_office' }).data).toEqual({ team_key: 'front_office', due_business_days: 2 });
    for (const bad of [0, 31, 1.5, '2']) expect(recordsSettings.safeParse({ team_key: 'front_office', due_business_days: bad }).success).toBe(false);
    expect(recordsSettings.safeParse({ team_key: 'front_office', due_business_days: 30, extra: 1 }).success).toBe(false);
    expect(unsignedNotesSettings.safeParse({ team_key: 'clinical' }).data).toEqual({ team_key: 'clinical', at: '05:00' });
    for (const bad of ['5am', '24:00', '05:60']) expect(unsignedNotesSettings.safeParse({ team_key: 'clinical', at: bad }).success).toBe(false);
    expect(approvalSettings.safeParse({ team_key: 'front_office', horizon_hours: 72 }).success).toBe(false);
    expect(approvalSettings.safeParse({}).success).toBe(false);
  });

  it('seed as written and run without the engine refusing any of them', async () => {
    restore = freezeClock('2026-11-10T11:59:00.000Z');
    const logs = captureLogger();
    made = makeDeps({ log: logs.log });
    const { deps } = made;
    createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
    createTeam(deps.db, { key: 'clinical', name: 'Clinical' });
    const res = seedWorkflows(deps.db, 'atlantic', FOUR);
    expect(res.written).toEqual(FOUR.map((s) => s.key));
    expect(res.skipped).toEqual([]);
    for (const s of FOUR) expect(getWorkflow(deps.db, s.key)).toMatchObject({ status: 'on', pattern: 'exception', settings: s.settings });
    await deps.scheduler.tick();
    expect(logs.lines().filter((l) => l.msg === 'exception run refused')).toEqual([]);
    expect(deps.db.prepare("SELECT COUNT(*) FROM exception_runs WHERE job = 'engine'").pluck().get()).toBe(0);
  });
});
