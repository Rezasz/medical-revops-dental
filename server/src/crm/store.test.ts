import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { Patient, type Appointment, type Balance, type TreatmentPlan } from '../integrations/contracts/pms.js';
import { normalisePhone } from '../lib/phone.js';
import { findCrmPatientsByAddress, getCrmPatient, getSyncStatus, listCrmAppointments } from './read.js';
import { applyChangesPage, applyFull, applyPatientOverview, crmLock, CursorMovedError, searchText, type ChangesPage } from './store.js';

// Invented people only.
const person = (id: string, over: Partial<Patient> = {}): Patient => ({
  id,
  first_name: 'Tessa',
  last_name: 'Testwell',
  date_of_birth: '1980-01-02',
  phone: '+16025550150',
  email: 'tessa@example.com',
  household_id: null,
  preferred_channel: 'sms',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: true },
  insurance: { carrier: 'Invented Mutual', plan_type: 'ppo', member_id_last4: '4321' },
  recall_type: 'prophy',
  recall_due: '2027-01-05',
  last_visit: '2026-07-05',
  medical_alert: true,
  status: 'active',
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
  ...over,
});

const visit = (id: string, patientId: string, date: string): Appointment => ({
  id,
  patient_id: patientId,
  provider_id: 'prov_hyg',
  operatory_id: 'op_1',
  date,
  start: '09:00',
  end: '10:00',
  type: 'prophy',
  procedures: ['D1110'],
  status: 'completed',
  booked_by: 'staff',
  note: null,
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
});

const plan = (id: string, patientId: string, status: TreatmentPlan['status'], fees: [number, 'proposed' | 'completed'][]): TreatmentPlan => ({
  id,
  patient_id: patientId,
  created_on: '2026-09-01',
  status,
  items: fees.map(([fee, s], i) => ({ id: `${id}_${i}`, cdt_code: 'D2740', description: 'Crown', tooth: '14', priority: 'A', fee_cents: fee, status: s })),
});

const balance = (patientId: string, total: number): Balance => ({
  patient_id: patientId,
  as_of: '2026-11-09',
  total_cents: total,
  aging: { d0_30: total, d31_60: 0, d61_90: 0, d90_plus: 0 },
});

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const page = (over: Partial<ChangesPage>): ChangesPage => ({
  from: 10,
  to: 20,
  patients: [],
  removedPatients: [],
  appointments: [],
  removedAppointments: [],
  planOwners: [],
  removedPlans: [],
  balances: null,
  ...over,
});

function seed(): void {
  applyFull(t.db, {
    head: 10,
    providers: [{ id: 'prov_hyg', name: 'Invented Hygienist', kind: 'hygienist', title: 'RDH', color: '#00aa00' }],
    patients: [person('pat_a'), person('pat_b', { first_name: 'Ulla' })],
    appointments: [visit('v1', 'pat_a', '2026-07-05'), visit('v2', 'pat_b', '2026-07-06')],
    plans: [plan('tp1', 'pat_a', 'open', [[120_000, 'proposed'], [9_000, 'completed']]), plan('tp2', 'pat_a', 'closed', [[50_000, 'proposed']])],
    balances: [balance('pat_a', 4_500)],
    range: { from: '2026-01-01', to: '2026-12-31' },
  });
}

describe('the CRM store', () => {
  it('search holds the names, phone digits and email, lower-cased without accents', () => {
    expect(searchText({ first_name: 'José', last_name: 'Núñez-Ölund', phone: '+16025550150', email: 'Jose.N@Example.com' })).toBe(
      'jose nunez-olund 16025550150 jose.n@example.com',
    );
    expect(searchText({ first_name: 'Ana', last_name: 'Lee', phone: null, email: null })).toBe('ana lee');
  });

  it('open treatment counts proposed items in open plans only', () => {
    seed();
    expect(getCrmPatient(t.db, 'pat_a')).toMatchObject({ open_treatment_count: 1, open_treatment_cents: 120_000 });
    expect(getCrmPatient(t.db, 'pat_b')).toMatchObject({ open_treatment_count: 0, open_treatment_cents: 0 });
    // A page that replaces pat_a's plans recomputes them; a patient upsert keeps them.
    applyChangesPage(t.db, page({ patients: [person('pat_a', { email: 'tessa.new@example.com' })], planOwners: [{ patientId: 'pat_a', plans: [plan('tp3', 'pat_a', 'open', [[7_000, 'proposed'], [3_000, 'proposed']])] }] }));
    expect(getCrmPatient(t.db, 'pat_a')).toMatchObject({ email: 'tessa.new@example.com', open_treatment_count: 2, open_treatment_cents: 10_000 });
    expect(t.db.prepare("SELECT id FROM crm_treatment_plans WHERE patient_id = 'pat_a'").pluck().all()).toEqual(['tp3']);
  });

  it('a page whose cursor moved writes nothing', () => {
    seed();
    const moved = page({ from: 9, patients: [person('pat_a', { email: 'never.written@example.com' })], balances: [] });
    expect(() => applyChangesPage(t.db, moved)).toThrow(CursorMovedError);
    expect(getCrmPatient(t.db, 'pat_a')?.email).toBe('tessa@example.com');
    expect(t.db.prepare('SELECT COUNT(*) FROM crm_balances').pluck().get()).toBe(1);
    expect(getSyncStatus(t.db).last_seq).toBe(10);
    applyChangesPage(t.db, page({ patients: [person('pat_a', { email: 'written.once@example.com' })] }));
    expect(getCrmPatient(t.db, 'pat_a')?.email).toBe('written.once@example.com');
    expect(getSyncStatus(t.db).last_seq).toBe(20);
  });

  it('a removed patient takes every row of theirs, even fetched on the same page', () => {
    seed();
    const counts = applyChangesPage(t.db, page({ appointments: [visit('v9', 'pat_a', '2026-08-01')], removedPatients: ['pat_a'] }));
    expect(getCrmPatient(t.db, 'pat_a')).toBeNull();
    expect(listCrmAppointments(t.db, 'pat_a')).toEqual([]);
    expect(t.db.prepare("SELECT COUNT(*) FROM crm_treatment_plans WHERE patient_id = 'pat_a'").pluck().get()).toBe(0);
    expect(t.db.prepare("SELECT COUNT(*) FROM crm_balances WHERE patient_id = 'pat_a'").pluck().get()).toBe(0);
    expect(counts.removed).toBe(6); // two visits, two plans, a balance and the patient
    expect(getCrmPatient(t.db, 'pat_b')).not.toBeNull();
  });

  it("a patient's overview replaces their open plans and balance, and leaves older history", () => {
    seed();
    applyPatientOverview(t.db, { patient: person('pat_a'), visits: [visit('v5', 'pat_a', '2026-12-01')], openPlans: [], balance: null });
    expect(listCrmAppointments(t.db, 'pat_a').map((a) => a.id)).toEqual(['v5', 'v1']);
    expect(t.db.prepare("SELECT id FROM crm_treatment_plans WHERE patient_id = 'pat_a'").pluck().all()).toEqual(['tp2']);
    expect(t.db.prepare("SELECT COUNT(*) FROM crm_balances WHERE patient_id = 'pat_a'").pluck().get()).toBe(0);
    expect(getCrmPatient(t.db, 'pat_a')).toMatchObject({ open_treatment_count: 0 });
  });

  it('two spellings of one number find both patients', () => {
    // One invented UK number, with its trunk 0 kept and without: the connector takes both, and they are one number.
    const kept = '+4402071234567';
    const plain = '+442071234567';
    for (const phone of [kept, plain]) expect(Patient.safeParse(person('pat_x', { phone })).success, phone).toBe(true);
    expect(normalisePhone(kept)).toBe(plain);

    // One holder through a full sync, the other through a page of changes that moves them onto the number.
    applyFull(t.db, {
      head: 10,
      providers: [],
      patients: [person('pat_a', { phone: kept }), person('pat_b', { first_name: 'Ulla', phone: '+16025550151' })],
      appointments: [],
      plans: [],
      balances: [],
      range: { from: '2026-01-01', to: '2026-12-31' },
    });
    applyChangesPage(t.db, page({ patients: [person('pat_b', { first_name: 'Ulla', phone: plain })] }));
    const holders = (channel: 'sms' | 'whatsapp', address: string) => findCrmPatientsByAddress(t.db, channel, address).map((p) => p.id);
    for (const channel of ['sms', 'whatsapp'] as const) {
      for (const address of [plain, kept]) expect(holders(channel, address), `${channel} ${address}`).toEqual(['pat_a', 'pat_b']);
    }
    expect([getCrmPatient(t.db, 'pat_a')?.phone, getCrmPatient(t.db, 'pat_b')?.phone]).toEqual([plain, plain]);

    // A one-patient refresh that sends the other spelling writes the same form.
    applyPatientOverview(t.db, { patient: person('pat_b', { first_name: 'Ulla', phone: kept }), visits: [], openPlans: [], balance: null });
    expect(getCrmPatient(t.db, 'pat_b')?.phone).toBe(plain);
    for (const channel of ['sms', 'whatsapp'] as const) expect(holders(channel, plain), channel).toEqual(['pat_a', 'pat_b']);
    // The search column keeps the digits as Dentrix sent them.
    expect(t.db.prepare("SELECT search FROM crm_patients WHERE id = 'pat_a'").pluck().get()).toContain('4402071234567');
  });

  it('a phone the normaliser refuses is stored as sent and matches no thread', () => {
    // An invented number with one digit too many: the connector's pattern takes it, the phone library does not.
    const refused = '+160255501500';
    expect(Patient.safeParse(person('pat_x', { phone: refused })).success).toBe(true);
    expect(normalisePhone(refused)).toBeNull();

    applyFull(t.db, {
      head: 10,
      providers: [],
      patients: [person('pat_a', { phone: refused }), person('pat_b', { first_name: 'Ulla', phone: '+16025550151' })],
      appointments: [],
      plans: [],
      balances: [],
      range: { from: '2026-01-01', to: '2026-12-31' },
    });
    expect(getCrmPatient(t.db, 'pat_a')?.phone).toBe(refused);
    // Through a page of changes too.
    applyChangesPage(t.db, page({ patients: [person('pat_b', { first_name: 'Ulla', phone: refused })] }));
    expect(getCrmPatient(t.db, 'pat_b')?.phone).toBe(refused);

    for (const channel of ['sms', 'whatsapp', 'voice'] as const) {
      for (const address of [refused, refused.slice(1)]) expect(findCrmPatientsByAddress(t.db, channel, address), `${channel} ${address}`).toEqual([]);
    }
  });

  it('the run lock hands over in turn and gives up after its wait', async () => {
    const lock = crmLock(t.db);
    expect(crmLock(t.db)).toBe(lock);
    expect(await lock.acquire(10)).toBe(true);
    expect(lock.held()).toBe(true);
    const waiting = lock.acquire(5_000);
    expect(await lock.acquire(20)).toBe(false);
    let idle = false;
    void lock.idle().then(() => (idle = true));
    lock.release();
    expect(await waiting).toBe(true);
    expect(lock.held()).toBe(true);
    await Promise.resolve();
    expect(idle).toBe(false);
    lock.release();
    await Promise.resolve();
    expect(idle).toBe(true);
    expect(lock.held()).toBe(false);
  });
});
