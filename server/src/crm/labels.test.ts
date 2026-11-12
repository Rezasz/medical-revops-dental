import { describe, expect, it } from 'vitest';
import type { CrmBalanceRow, CrmPatientRow } from '../contracts.js';
import { addDays } from '../lib/time.js';
import { patientLabels, type PatientFacts } from './labels.js';

// Pure rules on in-memory rows. Invented people only.
const TODAY = '2026-11-10';

function row(over: Partial<CrmPatientRow> = {}): CrmPatientRow {
  return {
    id: 'pat_t1',
    first_name: 'Tessa',
    last_name: 'Testwell',
    date_of_birth: '1980-01-02',
    phone: '+16025550150',
    email: 'tessa@example.com',
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_sms: true,
    contact_email: true,
    contact_phone: true,
    insurance_carrier: null,
    insurance_plan_type: null,
    insurance_member_last4: null,
    recall_type: null,
    recall_due: null,
    last_visit: null,
    medical_alert: false,
    status: 'active',
    pms_created_at: '2020-01-01T17:00:00.000Z',
    pms_updated_at: '2020-01-01T17:00:00.000Z',
    open_treatment_count: 0,
    open_treatment_cents: 0,
    synced_at: '2026-11-10T17:00:00.000Z',
    ...over,
  };
}

function balance(aging: Partial<Pick<CrmBalanceRow, 'd0_30' | 'd31_60' | 'd61_90' | 'd90_plus'>>): CrmBalanceRow {
  const b = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, ...aging };
  return { patient_id: 'pat_t1', as_of: TODAY, total_cents: b.d0_30 + b.d31_60 + b.d61_90 + b.d90_plus, ...b, synced_at: '2026-11-10T17:00:00.000Z' };
}

/** A patient with no label: no recall, no balance, a visit booked, seen recently, registered long ago. */
function facts(over: { patient?: Partial<CrmPatientRow> } & Partial<Omit<PatientFacts, 'patient'>> = {}): PatientFacts {
  const { patient, ...rest } = over;
  return {
    patient: row(patient),
    balance: null,
    nextHygieneDate: null,
    nextVisitDate: addDays(TODAY, 10),
    lastCompletedDate: addDays(TODAY, -100),
    ...rest,
  };
}

const labels = (f: PatientFacts) => patientLabels(f, TODAY);
const recallDue = (dueInDays: number, more: Partial<Omit<PatientFacts, 'patient'>> = {}) =>
  facts({ patient: { recall_type: 'prophy', recall_due: addDays(TODAY, dueInDays) }, ...more });

describe('patient labels', () => {
  it('a plain patient has none', () => {
    expect(labels(facts())).toEqual([]);
  });

  it('recall due at today + 30, not at today + 31', () => {
    expect(labels(recallDue(30))).toEqual(['recall-due']);
    expect(labels(recallDue(31))).toEqual([]);
    expect(labels(recallDue(0))).toEqual(['recall-due']);
  });

  it('overdue 29, 30, 89 and 90 days', () => {
    expect(labels(recallDue(-29))).toEqual(['recall-due']);
    expect(labels(recallDue(-30))).toEqual(['recall-due', 'recall-30']);
    expect(labels(recallDue(-89))).toEqual(['recall-due', 'recall-30']);
    expect(labels(recallDue(-90))).toEqual(['recall-due', 'recall-90']);
    expect(labels(recallDue(-400))).toEqual(['recall-due', 'recall-90']);
  });

  it('a booked hygiene visit clears the recall labels; another visit does not', () => {
    for (const due of [20, -10, -45, -120]) {
      expect(labels(recallDue(due, { nextHygieneDate: addDays(TODAY, 5), nextVisitDate: addDays(TODAY, 5) })), String(due)).toEqual([]);
      expect(labels(recallDue(due, { nextHygieneDate: TODAY, nextVisitDate: TODAY })), String(due)).toEqual([]);
      expect(labels(recallDue(due, { nextHygieneDate: null, nextVisitDate: addDays(TODAY, 5) })), String(due)).toContain('recall-due');
    }
  });

  it('each balance bucket, independently', () => {
    expect(labels(facts({ balance: balance({ d0_30: 5_000 }) }))).toEqual([]);
    expect(labels(facts({ balance: balance({ d31_60: 1 }) }))).toEqual(['ar-30']);
    expect(labels(facts({ balance: balance({ d61_90: 1 }) }))).toEqual(['ar-60']);
    expect(labels(facts({ balance: balance({ d90_plus: 1 }) }))).toEqual(['ar-90']);
    expect(labels(facts({ balance: balance({ d31_60: 1, d90_plus: 9 }) }))).toEqual(['ar-30', 'ar-90']);
    expect(labels(facts({ balance: balance({ d0_30: 1, d31_60: 1, d61_90: 1, d90_plus: 1 }) }))).toEqual(['ar-30', 'ar-60', 'ar-90']);
    // A credit is not owed.
    expect(labels(facts({ balance: balance({ d31_60: -100 }) }))).toEqual([]);
  });

  it('open treatment', () => {
    expect(labels(facts({ patient: { open_treatment_count: 1, open_treatment_cents: 120_000 } }))).toEqual(['treatment-open']);
    expect(labels(facts({ patient: { open_treatment_count: 0, open_treatment_cents: 0 } }))).toEqual([]);
  });

  it('created 90 and 91 days ago, read as practice dates', () => {
    // 2026-11-10 - 90 days = 2026-08-12. 12:00Z is 05:00 that day in Phoenix; 06:30Z is 23:30 the day before.
    expect(addDays(TODAY, -90)).toBe('2026-08-12');
    expect(labels(facts({ patient: { pms_created_at: '2026-08-12T12:00:00.000Z' } }))).toEqual(['new-patient']);
    expect(labels(facts({ patient: { pms_created_at: '2026-08-12T06:30:00.000Z' } }))).toEqual([]);
    expect(labels(facts({ patient: { pms_created_at: '2026-08-11T12:00:00.000Z' } }))).toEqual([]);
    expect(labels(facts({ patient: { pms_created_at: '2026-11-10T20:00:00.000Z' } }))).toEqual(['new-patient']);
  });

  it('no completed visit makes a patient new, however old the record', () => {
    expect(labels(facts({ lastCompletedDate: null }))).toEqual(['new-patient']);
  });

  it('dormant at 541 days without a completed visit, not at 540; a future visit or inactive status clears it', () => {
    const none = { nextVisitDate: null, nextHygieneDate: null };
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -540) }))).toEqual([]);
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -541) }))).toEqual(['dormant']);
    expect(labels(facts({ ...none, lastCompletedDate: null }))).toEqual(['new-patient']);
    expect(labels(facts({ lastCompletedDate: addDays(TODAY, -541), nextVisitDate: addDays(TODAY, 3) }))).toEqual([]);
    expect(labels(facts({ lastCompletedDate: addDays(TODAY, -541), nextVisitDate: TODAY }))).toEqual([]);
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -541), patient: { status: 'inactive' } }))).toEqual([]);
  });

  it("Dentrix's last visit at 540 and 541 days, and the later of it and the mirror's visit counts", () => {
    const none = { nextVisitDate: null, nextHygieneDate: null, lastCompletedDate: null };
    expect(labels(facts({ ...none, patient: { last_visit: addDays(TODAY, -540) } }))).toEqual([]);
    expect(labels(facts({ ...none, patient: { last_visit: addDays(TODAY, -541) } }))).toEqual(['dormant']);
    // Either date being recent is a recent visit.
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -800), patient: { last_visit: addDays(TODAY, -100) } }))).toEqual([]);
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -100), patient: { last_visit: addDays(TODAY, -800) } }))).toEqual([]);
    expect(labels(facts({ ...none, lastCompletedDate: addDays(TODAY, -700), patient: { last_visit: addDays(TODAY, -800) } }))).toEqual(['dormant']);
  });

  it('a patient never seen is new, never dormant', () => {
    const never = facts({ nextVisitDate: null, nextHygieneDate: null, lastCompletedDate: null, patient: { last_visit: null } });
    expect(labels(never)).toEqual(['new-patient']);
  });

  it("a last visit older than the mirror's history counts: dormant, not new", () => {
    // The mirror keeps 1,100 days of visits; Dentrix remembers a visit 1,200 days ago.
    const lapsed = facts({ nextVisitDate: null, nextHygieneDate: null, lastCompletedDate: null, patient: { last_visit: addDays(TODAY, -1_200) } });
    expect(labels(lapsed)).toEqual(['dormant']);
  });

  it('labels come in one fixed order', () => {
    const all = facts({
      patient: {
        recall_type: 'perio_maint',
        recall_due: addDays(TODAY, -200),
        open_treatment_count: 2,
        pms_created_at: '2026-11-01T17:00:00.000Z',
        last_visit: addDays(TODAY, -800),
      },
      balance: balance({ d31_60: 1, d61_90: 1, d90_plus: 1 }),
      nextVisitDate: null,
      nextHygieneDate: null,
      lastCompletedDate: null,
    });
    expect(labels(all)).toEqual(['recall-due', 'recall-90', 'ar-30', 'ar-60', 'ar-90', 'treatment-open', 'new-patient', 'dormant']);
  });
  // The store rules (resolved, unlinked or another patient's items) are held by labels-sql.test.ts and
  // exceptionLabels.test.ts; the pure rule reads the check keys of the patient's open items.
  it('open exception items label the patient: eligibility, AHCCCS prior auth and VA; a missing field is none', () => {
    expect(labels(facts({ openChecks: ['eligibility'] }))).toEqual(['eligibility-exception']);
    expect(labels(facts({ openChecks: ['prior_auth_ahcccs'] }))).toEqual(['prior-auth-ahcccs']);
    expect(labels(facts({ openChecks: ['va_authorization'] }))).toEqual(['prior-auth-va']);
    expect(labels(facts({ openChecks: ['va_authorization', 'eligibility', 'prior_auth_ahcccs'] }))).toEqual([
      'eligibility-exception',
      'prior-auth-ahcccs',
      'prior-auth-va',
    ]);
    // Another check's item is no label, and the field is optional.
    expect(labels(facts({ openChecks: ['unsigned_notes'] }))).toEqual([]);
    expect(labels(facts({ openChecks: [] }))).toEqual([]);
    expect(labels(facts())).toEqual([]);
    const withTreatment = labels(facts({ patient: { open_treatment_count: 1 }, openChecks: ['eligibility'] }));
    expect(withTreatment).toEqual(['treatment-open', 'eligibility-exception']);
  });
});
