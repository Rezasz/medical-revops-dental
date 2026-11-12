import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { exceptionEngine } from './engine.js';
import { eligibilityCheck } from './eligibility.js';
import { exceptionLive } from './live.js';
import { clearException, getCheck, raiseException, saveRunState, upsertCheck } from './store.js';
import type { WorkflowRecord } from '../workflows/types.js';

// Tuesday 2026-11-10 10:00 practice time.
const NOW = new Date('2026-11-10T17:00:00.000Z');
const DAY = 86_400_000;
const ENGINE = { kind: 'workflow', key: 'eligibility' } as const;
const WF: WorkflowRecord<{ team_key: string }> = { id: 1, key: 'eligibility', pattern: 'exception', kind: null, name: 'Insurance eligibility', status: 'on', version: 1, settings: { team_key: 'billing' } };

let tmp: TmpDb;
let restore: () => void;
beforeEach(() => {
  restore = freezeClock(NOW.toISOString());
  tmp = tmpDb();
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
  addCrmPatient(tmp.db, { id: 'p_x1' });
});
afterEach(() => {
  tmp.cleanup();
  restore();
});

/** One failure found `daysAgo` days ago for the visit `ref`, with the line it failed on. */
function fail(ref: string, reason: string, line: string, daysAgo: number): number {
  const at = new Date(NOW.getTime() - daysAgo * DAY);
  setClockForTests(() => at.getTime());
  const row = upsertCheck(tmp.db, { check_key: 'eligibility', ref, patient_id: 'p_x1', appointment_id: ref, state: 'failed', reason, checked_at: at.toISOString(), data: { line } });
  const item = raiseException(tmp.db, eligibilityCheck, row, { title: `${reason} · visit`, team_key: 'billing', visitStart: new Date(NOW.getTime() + 2 * DAY) }, ENGINE, at);
  setClockForTests(() => NOW.getTime());
  return item.id;
}
const verified = (ref: string, daysAgo: number): void => {
  upsertCheck(tmp.db, { check_key: 'eligibility', ref, patient_id: 'p_x1', appointment_id: ref, state: 'verified', checked_at: new Date(NOW.getTime() - daysAgo * DAY).toISOString() });
};

describe('exception live', () => {
  it('counts by line, reason and outcome over 7 days', () => {
    // Inside the week: four failures (three inactive, one no subscriber), two of them cleared; four visits that verified.
    fail('appt:i1', 'inactive', 'active', 3);
    fail('appt:i2', 'inactive', 'active', 2);
    fail('appt:n1', 'no_subscriber', 'subscriber', 1);
    const open = fail('appt:i3', 'inactive', 'active', 0);
    clearException(tmp.db, getCheck(tmp.db, 'eligibility', 'appt:i1') as never, 'verified', ENGINE);
    clearException(tmp.db, getCheck(tmp.db, 'eligibility', 'appt:n1') as never, 'self_pay', ENGINE);
    for (const r of ['v1', 'v2', 'v3', 'v4']) verified(`appt:${r}`, 1);
    // Older than a week: counted nowhere but in the open total, if it is still open.
    const old = fail('appt:old', 'no_subscriber', 'subscriber', 9);
    verified('appt:vold', 8);

    const live = exceptionLive(tmp.db, WF, NOW);
    expect(live).toMatchObject({
      at: NOW.toISOString(),
      check: 'eligibility',
      checked_7d: 8, // the four failures' checks and four that verified; the two older rows are out
      failed_7d: 4,
      open: 3, // i2, i3 and the old one
      cleared_7d: 2,
      by_reason: { inactive: 3, no_subscriber: 1 },
      by_outcome: { verified: 1, self_pay: 1 },
    });
    // i2 and i3 fail the active line, the old item the subscriber line; the other lines hold nothing.
    expect(live.lines).toEqual([
      expect.objectContaining({ id: 'answered', failing_open: 0 }),
      expect.objectContaining({ id: 'subscriber', failing_open: 1 }),
      expect.objectContaining({ id: 'active', failing_open: 2 }),
      expect.objectContaining({ id: 'frequency', failing_open: 0 }),
    ]);
    // The old item's promise has long been missed, and the one raised just now is on track.
    expect(live.at_risk).toBe(2); // i2 (due yesterday evening or earlier) and the old one
    expect(open).toBeGreaterThan(0);
    expect(old).toBeGreaterThan(0);
  });

  it('says whether the connector is there, when it last ran and when it runs next', () => {
    const none = exceptionLive(tmp.db, WF, NOW);
    expect(none).toMatchObject({ connected: false, schedule: 'Every 15 minutes while the office is open', last_run_at: null, last_error_class: null, next_run_at: NOW.toISOString() });
    const id = createIntegration(tmp.db, { kind: 'connector', provider: 'mcp', role: 'eligibility', name: 'Eligibility (test)', config: { url: 'http://127.0.0.1:9/mcp/eligibility' } }).id;
    expect(exceptionLive(tmp.db, WF, NOW).connected).toBe(false); // created, not enabled
    setEnabled(tmp.db, id, true);
    saveRunState(tmp.db, 'eligibility', 'scan', { last_run_at: NOW.toISOString(), last_error_class: 'ConnectorUnavailable' });
    expect(exceptionLive(tmp.db, WF, NOW)).toMatchObject({
      connected: true,
      last_run_at: NOW.toISOString(),
      last_error_class: 'ConnectorUnavailable',
      next_run_at: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
    });
    // After closing the next run is the next opening: Friday 16:30 closes, so Monday 07:30.
    const friday = new Date('2026-11-14T00:30:00.000Z'); // Friday 17:30 practice time
    expect(exceptionLive(tmp.db, WF, friday).next_run_at).toBe(new Date('2026-11-16T14:30:00.000Z').toISOString());
  });

  it("the live view lists the check's own actions by name and label, and an unknown check lists none", () => {
    // Written out, not read from EXCEPTION_ACTIONS: the order is the registry's, and no other check's action is among them.
    expect(exceptionLive(tmp.db, WF, NOW).actions).toEqual([
      { name: 'mark_verified', label: 'Mark verified' },
      { name: 'recheck', label: 'Check again' },
      { name: 'self_pay', label: 'Patient will pay themselves' },
    ]);
    expect(exceptionLive(tmp.db, { ...WF, key: 'no_such_check' }, NOW).actions).toEqual([]);
  });

  it("the engine's live, params and figures read the same counts", () => {
    fail('appt:i1', 'inactive', 'active', 1);
    fail('appt:i2', 'inactive', 'active', 0);
    clearException(tmp.db, getCheck(tmp.db, 'eligibility', 'appt:i1') as never, 'verified', ENGINE);
    verified('appt:v1', 1);
    expect(exceptionEngine.live(tmp.db, WF, NOW)).toEqual({ pattern: 'exception', exception: exceptionLive(tmp.db, WF, NOW) });
    expect(exceptionEngine.figures?.(tmp.db, WF, NOW)).toEqual([
      { value: '1', label: 'open' },
      { value: '1', label: 'cleared this week' },
      { value: '2 of 3', label: 'failed' },
    ]);
    expect(exceptionEngine.params?.(tmp.db, WF).map((p) => [p.name, p.type])).toEqual([['team_key', 'enum'], ['horizon_hours', 'int']]);
    expect(exceptionEngine.params?.(tmp.db, { ...WF, key: 'no_such_check' })).toEqual([]);
  });
});
