import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import { getConversation, listEvents, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { openDb } from '../db/index.js';
import { setClockForTests } from '../lib/clock.js';
import { checkForItem, claimAction, clearException, getCheck, raiseException, upsertCheck } from './store.js';
import type { ExceptionCheck } from './types.js';

// Tuesday 2026-11-10 10:00 practice time.
const NOW = new Date('2026-11-10T17:00:00.000Z');
const VISIT = new Date('2026-11-12T15:00:00.000Z'); // Thursday 08:00
const ENGINE = { kind: 'workflow', key: 'eligibility' } as const;
const CHECK = { key: 'eligibility', ops_type: 'exc_eligibility' } as unknown as ExceptionCheck;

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

function failed(ref = 'appt:a1') {
  return upsertCheck(tmp.db, { check_key: 'eligibility', ref, patient_id: 'p_x1', appointment_id: 'a1', state: 'failed', reason: 'inactive', due_at: VISIT.toISOString() });
}
const raise = (row = failed()) =>
  raiseException(tmp.db, CHECK, row, { title: 'Coverage inactive · visit Thu, Nov 12 at 8:00 AM', team_key: 'billing', visitStart: VISIT }, ENGINE, NOW);
const items = (): number => tmp.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'").pluck().get() as number;

describe('the exception store', () => {
  it('a failure raises one item with the patient linked and the promise set; a second run raises nothing', () => {
    const first = raise();
    expect(first.status).toBe('open');
    expect(first.kind).toBe('operations');
    expect(first.ops_type).toBe('exc_eligibility');
    expect(first.ops_ref).toBe('exc:eligibility:appt:a1');
    expect(first.title).toBe('Coverage inactive · visit Thu, Nov 12 at 8:00 AM');
    expect(first.payload).toEqual({ check: 'eligibility', ref: 'appt:a1' });
    expect(first.patient_id).toBe('p_x1');
    expect(first.promise_kind).toBe('due');
    expect(first.promise_due_at).not.toBeNull();
    expect(checkForItem(tmp.db, first.id)?.ref).toBe('appt:a1');
    expect(getCheck(tmp.db, 'eligibility', 'appt:a1')?.conversation_id).toBe(first.id);
    const raised = listEvents(tmp.db, first.id).filter((e) => e.type === 'exception');
    expect(raised.map((e) => e.detail)).toEqual([{ check: 'eligibility', outcome: 'raised', reason: 'inactive', workflow: 'eligibility' }]);

    const eventsBefore = listEvents(tmp.db, first.id).length;
    const second = raise(failed());
    expect(second.id).toBe(first.id);
    expect(items()).toBe(1);
    expect(listEvents(tmp.db, first.id)).toHaveLength(eventsBefore);
  });

  it('after the item is resolved the same failure raises a new one', () => {
    const first = raise();
    expect(first.status).toBe('open');
    updateConversation(tmp.db, first.id, { status: 'resolved' }, ENGINE);
    const again = raise(failed());
    expect(again.id).not.toBe(first.id);
    expect(again.status).toBe('open');
    expect(items()).toBe(2);
    expect(getCheck(tmp.db, 'eligibility', 'appt:a1')?.conversation_id).toBe(again.id);
    expect(getConversation(tmp.db, first.id)?.status).toBe('resolved');
  });

  it('clearing resolves the item, writes the outcome and sets the row', () => {
    const item = raise();
    clearException(tmp.db, getCheck(tmp.db, 'eligibility', 'appt:a1') as never, 'verified', { kind: 'staff', id: 1 });
    expect(getConversation(tmp.db, item.id)?.status).toBe('resolved');
    expect(getCheck(tmp.db, 'eligibility', 'appt:a1')?.state).toBe('verified');
    const cleared = listEvents(tmp.db, item.id).filter((e) => e.type === 'exception' && e.detail.outcome === 'verified');
    expect(cleared).toHaveLength(1);
    expect(cleared[0]?.actor_kind).toBe('staff');
  });

  it('two action calls at once: one acts, the other is busy', () => {
    const row = failed();
    // A second connection to the same file, as a second process would hold.
    const other = openDb(tmp.file);
    try {
      const results = [claimAction(tmp.db, row.id, 60_000), claimAction(other, row.id, 60_000)];
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(results).toEqual([true, false]);
      // The lease is real time: it is taken until it lapses, then free again.
      expect(claimAction(other, row.id, 60_000)).toBe(false);
      setClockForTests(() => NOW.getTime() + 61_000);
      expect(claimAction(other, row.id, 60_000)).toBe(true);
    } finally {
      other.close();
    }
  });

  it('the lease runs on real time: a demo jump neither frees it at once nor holds it past its minute', async () => {
    const { setDemoOffsetMs } = await import('../lib/clock.js');
    const a = failed('appt:a1');
    const b = failed('appt:a2');
    expect(claimAction(tmp.db, a.id, 60_000)).toBe(true);
    setDemoOffsetMs(86_400_000); // the demo moves the practice a day ahead
    expect(claimAction(tmp.db, a.id, 60_000)).toBe(false); // no real time has passed: still held
    expect(claimAction(tmp.db, b.id, 60_000)).toBe(true); // taken while the practice is a day ahead
    setDemoOffsetMs(0); // the demo is reset
    setClockForTests(() => NOW.getTime() + 61_000); // a real minute later
    expect(claimAction(tmp.db, a.id, 60_000)).toBe(true);
    expect(claimAction(tmp.db, b.id, 60_000)).toBe(true);
  });
});
