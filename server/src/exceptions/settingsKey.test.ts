import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { checkSettings } from '../workflows/store.js';
import { SettingsError } from '../workflows/templates.js';
import { approvalSettings } from './approvals.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { eligibilitySettings } from './eligibility.js';
import { createExceptionEngine, exceptionEngine, settingsOf } from './engine.js';
import type { ExceptionCheck } from './types.js';

let tmp: TmpDb;
beforeEach(() => {
  tmp = tmpDb();
  createTeam(tmp.db, { key: 'clinical', name: 'Clinical' });
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
});
afterEach(() => tmp.cleanup());

const issuesOf = (fn: () => unknown): SettingsError['issues'] | null => {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof SettingsError) return err.issues;
    throw err;
  }
};

// A check shell: only its key and its settings matter here.
const shell = (key: string, settings: z.ZodType<{ team_key: string }>): ExceptionCheck =>
  ({ key, ops_type: `exc_${key}`, label: key, roles: [], settings, params: () => [], schedule: () => [], lines: [], run: async () => ({ checked: 0, failed: 0, cleared: 0, more: false }), view: async () => ({ checklist: [], facts: [], state_label: '' }) }) as ExceptionCheck;

describe('the exception engine\'s settings, by key', () => {
  it('settingsOf returns its input unchanged whatever the order of the checks: a bare team_key through [eligibility, an approval check] keeps no horizon_hours; an input no check accepts is refused', () => {
    const eligibility = shell('elig', eligibilitySettings);
    const approval = shell('appr', approvalSettings);
    for (const order of [[eligibility, approval], [approval, eligibility]]) {
      const schema = settingsOf(order);
      const bare = { team_key: 'front_office' };
      const parsed = schema.safeParse(bare);
      expect(parsed.success).toBe(true);
      // Eligibility's schema would add `horizon_hours: 72` to this; the tick hands the engine this output.
      expect(parsed.data).toEqual({ team_key: 'front_office' });
      // An input a check accepts comes back exactly as given, even when it leaves a default unset.
      expect(schema.safeParse({ team_key: 'billing', horizon_hours: 48 }).data).toEqual({ team_key: 'billing', horizon_hours: 48 });
      // No check accepts it: refused, and with the issues of the check listed first.
      const bad = schema.safeParse({ team_key: 'front_office', surprise: 1 });
      expect(bad.success).toBe(false);
      const firsts = order[0]?.settings.safeParse({ team_key: 'front_office', surprise: 1 }).error?.issues ?? [];
      expect(firsts.length).toBeGreaterThan(0);
      expect(bad.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual(firsts.map((i) => [i.path.join('.'), i.message]));
    }
  });

  it('settingsFor is the check\'s own schema with team_key an existing team, and null for a key with no check', () => {
    const own = exceptionEngine.settingsFor?.('unsigned_notes', tmp.db);
    expect(own).toBeTruthy();
    expect(own?.safeParse({ team_key: 'clinical', at: '05:00' }).success).toBe(true);
    // Defaults come from the check's own schema, not another's.
    expect(own?.safeParse({ team_key: 'clinical' }).data).toEqual({ team_key: 'clinical', at: '05:00' });
    const missing = own?.safeParse({ team_key: 'no_such_team', at: '05:00' });
    expect(missing?.success).toBe(false);
    expect(missing?.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([['team_key', 'unknown_team']]);
    expect(exceptionEngine.settingsFor?.('no_such_check', tmp.db)).toBeNull();
  });

  it("another check's settings are refused for a workflow, and an unknown team names team_key (A15, A16)", () => {
    // Eligibility's horizon_hours is no setting of the unsigned-notes check: the union accepted it, the key does not.
    expect(issuesOf(() => checkSettings(tmp.db, 'exception', { team_key: 'clinical', horizon_hours: 48 }, { key: 'unsigned_notes' }))).toEqual([{ path: 'settings', code: 'invalid' }]);
    expect(checkSettings(tmp.db, 'exception', { team_key: 'billing', horizon_hours: 48 }, { key: 'eligibility' })).toEqual({ team_key: 'billing', horizon_hours: 48 });
    expect(issuesOf(() => checkSettings(tmp.db, 'exception', { team_key: 'no_such_team', horizon_hours: 48 }, { key: 'eligibility' }))).toEqual([{ path: 'team_key', code: 'unknown_team' }]);
    // A key no check has is refused outright.
    expect(issuesOf(() => checkSettings(tmp.db, 'exception', { team_key: 'billing' }, { key: 'eligibility_2' }))).toEqual([{ path: 'settings', code: 'invalid' }]);
    // Every check's own seed settings pass by its own key.
    for (const c of EXCEPTION_CHECKS) expect(createExceptionEngine().settingsFor?.(c.key, tmp.db), c.key).not.toBeNull();
  });
});
