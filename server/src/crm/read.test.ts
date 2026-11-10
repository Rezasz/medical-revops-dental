import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Appointment, Patient } from '../integrations/contracts/pms.js';
import { findCrmPatientsByAddress, getCrmPatient, getSyncStatus, listCrmAppointments } from './read.js';
import { applyFull } from './store.js';

// Invented people only.
function invented(id: string, over: Partial<Patient> = {}): Patient {
  return {
    id,
    first_name: 'Tessa',
    last_name: 'Testwell',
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
    last_visit: null,
    medical_alert: false,
    status: 'active',
    created_at: '2024-01-01T10:00:00.000Z',
    updated_at: '2024-01-01T10:00:00.000Z',
    ...over,
  };
}

function visit(id: string, patientId: string, date: string, over: Partial<Appointment> = {}): Appointment {
  return {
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
    ...over,
  };
}

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

function mirror(patients: Patient[], appointments: Appointment[] = []): void {
  applyFull(t.db, { head: 7, providers: [], patients, appointments, plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });
}

describe('reading the CRM mirror', () => {
  it("a household's shared number finds every member", () => {
    mirror([
      invented('pat_a', { first_name: 'Orla', phone: '+16025550142', household_id: 'hh_1' }),
      invented('pat_b', { first_name: 'Pim', phone: '+16025550142', household_id: 'hh_1', date_of_birth: '2012-05-06' }),
      invented('pat_c', { first_name: 'Quin', phone: '+16025550143' }),
    ]);
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    expect(ids(findCrmPatientsByAddress(t.db, 'sms', '(602) 555-0142'))).toEqual(['pat_a', 'pat_b']);
    expect(ids(findCrmPatientsByAddress(t.db, 'whatsapp', '+16025550142'))).toEqual(['pat_a', 'pat_b']);
    expect(ids(findCrmPatientsByAddress(t.db, 'voice', '6025550142'))).toEqual(['pat_a', 'pat_b']);
    expect(ids(findCrmPatientsByAddress(t.db, 'sms', '+1 602 555 0143'))).toEqual(['pat_c']);
    // Not a number, or nobody's: nobody.
    expect(findCrmPatientsByAddress(t.db, 'sms', 'not a number')).toEqual([]);
    expect(findCrmPatientsByAddress(t.db, 'sms', '+16025550199')).toEqual([]);
    expect(findCrmPatientsByAddress(t.db, 'sms', '')).toEqual([]);
  });

  it('an email lookup ignores case', () => {
    // Dentrix keeps the address as it was typed; the mirror keeps it so too.
    mirror([invented('pat_a', { email: 'Tessa.Testwell@Example.com' }), invented('pat_b', { email: 'other.person@example.com' })]);
    expect(findCrmPatientsByAddress(t.db, 'email', 'tessa.testwell@EXAMPLE.COM').map((r) => r.id)).toEqual(['pat_a']);
    expect(findCrmPatientsByAddress(t.db, 'email', '  Tessa.Testwell@Example.com ').map((r) => r.id)).toEqual(['pat_a']);
    expect(getCrmPatient(t.db, 'pat_a')?.email).toBe('Tessa.Testwell@Example.com');
    expect(findCrmPatientsByAddress(t.db, 'email', 'nobody@example.com')).toEqual([]);
  });

  it('visits come newest first, without their notes', () => {
    mirror(
      [invented('pat_a')],
      [
        visit('v1', 'pat_a', '2025-03-01'),
        visit('v3', 'pat_a', '2026-12-01', { status: 'scheduled', note: 'invented note' }),
        visit('v2', 'pat_a', '2025-03-01', { start: '13:00', end: '14:00' }),
        visit('v4', 'pat_b', '2026-01-01'),
      ],
    );
    const rows = listCrmAppointments(t.db, 'pat_a');
    expect(rows.map((r) => r.id)).toEqual(['v3', 'v2', 'v1']);
    expect(rows[0]).toEqual({
      id: 'v3',
      patient_id: 'pat_a',
      provider_id: 'prov_hyg',
      date: '2026-12-01',
      start: '09:00',
      end: '10:00',
      type: 'prophy',
      procedures: ['D1110'],
      status: 'scheduled',
      booked_by: 'staff',
      pms_updated_at: '2024-01-01T10:00:00.000Z',
      synced_at: expect.any(String),
    });
    expect(getCrmPatient(t.db, 'pat_zz')).toBeNull();
    expect(getCrmPatient(t.db, 'pat_a')).toMatchObject({ id: 'pat_a', contact_sms: true, medical_alert: false, open_treatment_count: 0 });
  });

  it('the sync status before any run, and after one', () => {
    expect(getSyncStatus(t.db)).toEqual({
      last_seq: null,
      full_synced_at: null,
      last_run_at: null,
      last_run_kind: null,
      last_ok_at: null,
      last_error_class: null,
      last_counts: null,
      running: false,
    });
    mirror([invented('pat_a')]);
    expect(getSyncStatus(t.db)).toEqual({
      last_seq: 7,
      full_synced_at: expect.any(String),
      last_run_at: expect.any(String),
      last_run_kind: 'full',
      last_ok_at: expect.any(String),
      last_error_class: null,
      last_counts: { patients: 1, appointments: 0, plans: 0, balances: 0, removed: 0 },
      running: false,
    });
  });
});
