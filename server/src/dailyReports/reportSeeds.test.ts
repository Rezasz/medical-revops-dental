import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { getWorkflow, seedWorkflows } from '../workflows/store.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { reportSettingsFor } from './engine.js';
import { REPORT_KINDS } from './kinds.js';
import { AR_AGING_SEED, TREATMENT_LIST_SEED, WEEKLY_SUMMARY_SEED } from './reportSeeds.js';

let t: TmpDb | undefined;
let restore: (() => void) | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
  restore?.();
  restore = undefined;
});

const SEEDS = [TREATMENT_LIST_SEED, AR_AGING_SEED, WEEKLY_SUMMARY_SEED];
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];

describe('the FD-52 report seeds', () => {
  it('the treatment list, AR aging and the weekly summary: team, time, days and push as written, on in Atlantic', () => {
    expect(SEEDS.map((s) => [s.key, s.name, s.pattern, s.kind, s.settings, s.on_in_atlantic, s.banner])).toEqual([
      ['treatment_list', 'Treatment list', 'report', null, { team_key: 'front_office', at: '06:00', days: WEEKDAYS, push: 'off' }, true, null],
      ['ar_aging', 'AR aging', 'report', null, { team_key: 'billing', at: '06:00', days: WEEKDAYS, push: 'off' }, true, null],
      ['weekly_summary', 'Weekly summary', 'report', null, { team_key: null, at: '07:30', days: ['mon'], push: 'on' }, true, null],
    ]);
    // Each is on the list the app seeds from, and none of the keys ends in `_<digits>`.
    for (const s of SEEDS) {
      expect(WORKFLOW_SEEDS, s.key).toContain(s);
      expect(s.key, s.key).not.toMatch(/_\d+$/);
      expect(REPORT_KINDS.map((k) => k.key), s.key).toContain(s.key);
    }
  });

  it("each seed reads back unchanged through its kind's settings schema, stored and on", () => {
    restore = freezeClock('2026-11-16T14:30:00.000Z');
    t = tmpDb();
    const db = t.db;
    createTeam(db, { key: 'front_office', name: 'Front Office' });
    createTeam(db, { key: 'billing', name: 'Billing' });
    expect(seedWorkflows(db, 'atlantic', SEEDS).written).toEqual(['treatment_list', 'ar_aging', 'weekly_summary']);
    for (const s of SEEDS) {
      const kind = REPORT_KINDS.find((k) => k.key === s.key);
      if (!kind) throw new Error(`no kind for ${s.key}`);
      const parsed = reportSettingsFor(kind, db).safeParse(s.settings);
      expect(parsed.success, s.key).toBe(true);
      expect(parsed.data, s.key).toEqual(s.settings);
      const stored = getWorkflow(db, s.key);
      expect(stored?.settings, s.key).toEqual(s.settings);
      expect(stored?.status, s.key).toBe('on');
    }
    // The nightly two may be moved to the evening; the weekly summary is an admins kind with no team.
    expect(REPORT_KINDS.filter((k) => k.evening).map((k) => k.key)).toEqual(['treatment_list', 'ar_aging']);
    const weekly = REPORT_KINDS.find((k) => k.key === 'weekly_summary');
    expect(weekly?.audience).toBe('admins');
    expect(reportSettingsFor(weekly as never, db).safeParse({ ...WEEKLY_SUMMARY_SEED.settings as object, team_key: 'billing' }).success).toBe(false);
  });
});
