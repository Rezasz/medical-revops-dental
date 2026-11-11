import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Db } from '../db/core.js';
import { createCase, createSuite, endRun, fileCase, getRun, insertRun, markInterrupted, passedOnSetup } from './store.js';

let tmp: TmpDb | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
  restore?.();
  restore = null;
});

function suiteWithCase(db: Db, name: string): number {
  const suite = createSuite(db, { name, lang: null });
  if (!suite) throw new Error('suite not made');
  const c = createCase(db, { title: 'Asks the hours', channel: 'sms', patient_id: null, inputs: ['When do you open?'], expect: {}, created_by: null });
  fileCase(db, suite.id, c.id, 50);
  return suite.id;
}

const run = (db: Db, suiteId: number, fingerprint: string, state: 'passed' | 'failed' | 'stopped' | null): number => {
  const r = insertRun(db, { suite_id: suiteId, model: 'openai:gpt-test', setup_fingerprint: fingerprint, cases_total: 1 });
  if (state) endRun(db, r.id, state, state === 'stopped' ? 'staff' : null);
  return r.id;
};

describe('suite store', () => {
  it("passedOnSetup holds only when the suite's latest run passed on that fingerprint", () => {
    restore = freezeClock('2026-11-10T10:00:00-07:00');
    tmp = tmpDb();
    const { db } = tmp;
    const suite = suiteWithCase(db, 'Booking');
    const other = suiteWithCase(db, 'Money');
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);

    expect(passedOnSetup(db, suite, A), 'never run').toBe(false);
    run(db, suite, A, 'passed');
    expect(passedOnSetup(db, suite, A), 'a pass on A').toBe(true);
    expect(passedOnSetup(db, suite, B), 'a pass on A, asked for B').toBe(false);
    // Another suite's pass is not this suite's.
    expect(passedOnSetup(db, other, A)).toBe(false);

    run(db, suite, A, 'failed');
    expect(passedOnSetup(db, suite, A), 'a pass on A, then a failure on A').toBe(false);
    run(db, suite, B, 'passed');
    expect(passedOnSetup(db, suite, A), 'the latest passed on B').toBe(false);
    expect(passedOnSetup(db, suite, B)).toBe(true);
    // A stopped run, or one still running, is the latest and is no pass.
    run(db, suite, B, 'stopped');
    expect(passedOnSetup(db, suite, B), 'stopped').toBe(false);
    run(db, suite, B, 'passed');
    run(db, suite, B, null);
    expect(passedOnSetup(db, suite, B), 'running').toBe(false);
  });

  it('markInterrupted turns each running run interrupted and counts them', () => {
    restore = freezeClock('2026-11-10T10:00:00-07:00');
    tmp = tmpDb();
    const { db } = tmp;
    const one = suiteWithCase(db, 'Booking');
    const two = suiteWithCase(db, 'Money');
    const passed = run(db, one, 'a'.repeat(64), 'passed');
    const runningOne = run(db, one, 'a'.repeat(64), null);
    const runningTwo = run(db, two, 'a'.repeat(64), null);

    expect(markInterrupted(db)).toBe(2);
    for (const id of [runningOne, runningTwo]) {
      expect(getRun(db, id), String(id)).toMatchObject({ state: 'interrupted', stop_reason: null, finished_at: '2026-11-10T17:00:00.000Z' });
    }
    expect(getRun(db, passed)).toMatchObject({ state: 'passed' });
    expect(markInterrupted(db), 'none left running').toBe(0);
  });
});
