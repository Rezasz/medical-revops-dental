import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { PatientLabel } from '../contracts.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { LABEL_SQL } from './labels.js';
import { listPatients, patientRecordOf } from './queries.js';
import { applyFull } from './store.js';

// The exception labels through the list and the record, on a real mirror and real exception rows. Invented people only.
const TODAY = '2026-11-10';
const AT = '2026-11-01T17:00:00.000Z';

function person(n: number): Patient {
  return {
    id: `pat_x${n}`,
    first_name: `First${n}`,
    last_name: `Last${n}`,
    date_of_birth: '1980-01-02',
    phone: null,
    email: null,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: null,
    recall_type: null,
    recall_due: null,
    // seen recently and registered long ago, so no other label applies
    last_visit: '2026-09-01',
    medical_alert: false,
    status: 'active',
    created_at: '2019-01-01T17:00:00.000Z',
    updated_at: '2019-01-01T17:00:00.000Z',
  };
}

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
  applyFull(t.db, { head: 1, providers: [], patients: [1, 2, 3, 4].map(person), appointments: [], plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });
});
afterEach(() => t.cleanup());

let seq = 0;
/** A check row for a patient with an operations item in `status`, or with no item at all. */
function item(patientId: string, checkKey: string, status: 'open' | 'snoozed' | 'resolved' | null, ref?: string): void {
  seq += 1;
  const id =
    status === null
      ? null
      : Number(
          t.db
            .prepare("INSERT INTO conversations (kind, ops_type, ops_ref, title, status, last_activity_at, created_at, updated_at) VALUES ('operations', 'exception', ?, 'An item', ?, ?, ?, ?)")
            .run(`${checkKey}:${seq}`, status, AT, AT, AT).lastInsertRowid,
        );
  t.db
    .prepare("INSERT INTO exception_checks (check_key, ref, patient_id, conversation_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'failed', ?, ?)")
    .run(checkKey, ref ?? `appt:${seq}`, patientId, id, AT, AT);
}

const listed = (id: string): PatientLabel[] => listPatients(t.db, { filter: 'all', limit: 100 }, TODAY).patients.find((p) => p.id === id)!.labels;
const recorded = (id: string): PatientLabel[] => patientRecordOf(t.db, id, TODAY)!.practice.labels;

describe('exception labels', () => {
  it('the list and the record carry the exception labels', () => {
    // pat_x1: all three checks open (VA at stage 2 beside stage 1), one of them snoozed.
    item('pat_x1', 'eligibility', 'open');
    item('pat_x1', 'prior_auth_ahcccs', 'snoozed');
    item('pat_x1', 'va_authorization', 'open', 'appt:1');
    item('pat_x1', 'va_authorization', 'open', 'appt:1:record');
    // pat_x2: every item resolved or never linked, and a check no label reads.
    item('pat_x2', 'eligibility', 'resolved');
    item('pat_x2', 'prior_auth_ahcccs', null);
    item('pat_x2', 'va_authorization', 'resolved');
    item('pat_x2', 'unsigned_notes', 'open');
    // pat_x3: a resolved item beside an open one of the same check; only VA is open.
    item('pat_x3', 'va_authorization', 'resolved');
    item('pat_x3', 'va_authorization', 'open');
    item('pat_x3', 'eligibility', 'resolved');
    // pat_x4 has nothing of its own; the others' open items are not its.

    const all: [string, PatientLabel[]][] = [
      ['pat_x1', ['eligibility-exception', 'prior-auth-ahcccs', 'prior-auth-va']],
      ['pat_x2', []],
      ['pat_x3', ['prior-auth-va']],
      ['pat_x4', []],
    ];
    for (const [id, want] of all) {
      expect(listed(id), `list ${id}`).toEqual(want);
      expect(recorded(id), `record ${id}`).toEqual(want);
    }
  });

  it('a label follows its item: resolving it takes the label off', () => {
    item('pat_x1', 'prior_auth_ahcccs', 'open');
    expect(recorded('pat_x1')).toEqual(['prior-auth-ahcccs']);
    t.db.prepare("UPDATE conversations SET status = 'resolved'").run();
    expect(recorded('pat_x1')).toEqual([]);
    expect(listed('pat_x1')).toEqual([]);
  });
});

// A row linked to a conversation that is not an operations item (a patient thread, still open) is not an open item
// (exceptions/live.ts), in the read and in its SQL twin.
describe('exception labels: only operations conversations are items', () => {
  it('a row linked to a patient conversation gives no label, in the pure read and in LABEL_SQL', () => {
    const convo = Number(
      t.db
        .prepare("INSERT INTO conversations (kind, channel, address, patient_id, status, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', '+16025550123', 'pat_x1', 'open', ?, ?, ?)")
        .run(AT, AT, AT).lastInsertRowid,
    );
    for (const key of ['eligibility', 'prior_auth_ahcccs', 'va_authorization']) {
      t.db
        .prepare("INSERT INTO exception_checks (check_key, ref, patient_id, conversation_id, state, created_at, updated_at) VALUES (?, ?, 'pat_x1', ?, 'failed', ?, ?)")
        .run(key, `appt:${key}`, convo, AT, AT);
    }
    const labels: PatientLabel[] = ['eligibility-exception', 'prior-auth-ahcccs', 'prior-auth-va'];
    expect(recorded('pat_x1')).toEqual([]);
    expect(listed('pat_x1')).toEqual([]);
    for (const label of labels) {
      const got = t.db.prepare(`SELECT p.id FROM crm_patients p WHERE :today = :today AND (${LABEL_SQL[label]})`).pluck().all({ today: TODAY });
      expect(got, `${label} in SQL`).toEqual([]);
    }
  });
});
