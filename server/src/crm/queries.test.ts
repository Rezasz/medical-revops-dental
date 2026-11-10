import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { PATIENT_FILTERS, type PatientFilter, type PatientListItem } from '../contracts.js';
import type { Appointment, Balance, Patient, TreatmentPlan } from '../integrations/contracts/pms.js';
import { addDays } from '../lib/time.js';
import { InvalidCursorError, listPatients } from './queries.js';
import { getCrmPatient } from './read.js';
import { applyFull } from './store.js';

// Search, paging and filter counts on a real mirror. Invented people only.
const TODAY = '2026-11-10';

let seq = 0;
function person(over: Partial<Patient> = {}): Patient {
  seq += 1;
  return {
    id: `pat_q${String(seq).padStart(4, '0')}`,
    first_name: `First${seq}`,
    last_name: `Last${seq}`,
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
    created_at: '2019-01-01T17:00:00.000Z',
    updated_at: '2019-01-01T17:00:00.000Z',
    ...over,
  };
}

let visitSeq = 0;
function visit(patientId: string, date: string, over: Partial<Appointment> = {}): Appointment {
  visitSeq += 1;
  return {
    id: `appt_q${String(visitSeq).padStart(5, '0')}`,
    patient_id: patientId,
    provider_id: 'prov_1',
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

function mirror(patients: Patient[], extra: { appointments?: Appointment[]; plans?: TreatmentPlan[]; balances?: Balance[] } = {}): void {
  applyFull(t.db, {
    head: 1,
    providers: [],
    patients,
    appointments: extra.appointments ?? [],
    plans: extra.plans ?? [],
    balances: extra.balances ?? [],
    range: { from: '2020-01-01', to: '2030-01-01' },
  });
}

const ids = (items: PatientListItem[]) => items.map((p) => p.id);
const search = (q: string, filter: PatientFilter = 'all') => ids(listPatients(t.db, { q, filter, limit: 100 }, TODAY).patients);

/** Every page of a listing, in order. */
function walk(q: { q?: string; filter?: PatientFilter; limit: number }): PatientListItem[] {
  const all: PatientListItem[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 1_000; i++) {
    const page = listPatients(t.db, { ...q, ...(cursor ? { cursor } : {}) }, TODAY);
    expect(page.patients.length).toBeLessThanOrEqual(q.limit);
    all.push(...page.patients);
    if (page.next_cursor === null) return all;
    cursor = page.next_cursor;
  }
  throw new Error('paging did not end');
}

describe('patient search', () => {
  it('search finds a patient by name without accents, by phone digits and by email', () => {
    const joaquin = person({ first_name: 'Joaquín', last_name: 'Núñez', phone: '+16025550142', email: 'jnunez@example.com' });
    const joan = person({ first_name: 'Joan', last_name: 'Nunnally', phone: '+14805550143', email: 'joan.n@example.com' });
    const maria = person({ first_name: 'María', last_name: 'Quintero', phone: null, email: 'mquintero@example.com' });
    mirror([joaquin, joan, maria]);

    expect(search('joaquin')).toEqual([joaquin.id]);
    expect(search('NÚÑEZ')).toEqual([joaquin.id]);
    expect(search('  joaquin   nunez ')).toEqual([joaquin.id]);
    expect(search('nunez joaquin')).toEqual([joaquin.id]);
    expect(search('nun')).toEqual([joaquin.id, joan.id]);
    expect(search('maria')).toEqual([maria.id]);
    // Every token must match.
    expect(search('joan quintero')).toEqual([]);

    expect(search('5550142')).toEqual([joaquin.id]);
    expect(search('6025550142')).toEqual([joaquin.id]);
    expect(search('(602) 555-0142')).toEqual([joaquin.id]);
    expect(search('602-555-0142')).toEqual([joaquin.id]);
    expect(search('+1 480 555 0143')).toEqual([joan.id]);
    expect(search('0143')).toEqual([joan.id]);

    expect(search('mquintero@example.com')).toEqual([maria.id]);
    expect(search('MQuintero@Example.com')).toEqual([maria.id]);
    expect(search('joan.n@')).toEqual([joan.id]);
    expect(search('nobody-like-this')).toEqual([]);
    // An empty query is no query.
    expect(search('   ')).toHaveLength(3);
    expect(search('')).toHaveLength(3);
  });

  it('a name with a bracketed or dashed phone finds the patient', () => {
    const joaquin = person({ first_name: 'Joaquín', last_name: 'Núñez', phone: '+16025550142' });
    const joan = person({ first_name: 'Joan', last_name: 'Nunnally', phone: '+14805550143' });
    mirror([joaquin, joan]);

    expect(search('joaquin (602) 555-0142')).toEqual([joaquin.id]);
    expect(search('Núñez (602)')).toEqual([joaquin.id]);
    expect(search('joaquin 602-555-0142')).toEqual([joaquin.id]);
    expect(search('(480) joan')).toEqual([joan.id]);
    // Every token still has to match.
    expect(search('joan (602) 555-0142')).toEqual([]);
    expect(search('joaquin (480)')).toEqual([]);
  });

  it('a query with % or _ matches them literally', () => {
    const percent = person({ first_name: 'Ada', last_name: 'Per%cent' });
    const bracken = person({ first_name: 'Ada', last_name: 'Bracken', email: 'axb@example.com' });
    const under = person({ first_name: 'Ada', last_name: 'Lowe', email: 'a_b@example.com' });
    const slash = person({ first_name: 'Ada', last_name: 'Slashby' });
    mirror([percent, bracken, under, slash]);

    expect(search('%')).toEqual([percent.id]);
    expect(search('r%c')).toEqual([percent.id]);
    expect(search('_')).toEqual([under.id]);
    expect(search('a_b')).toEqual([under.id]);
    expect(search('\\')).toEqual([]);
    expect(search('ada')).toHaveLength(4);
  });
});

describe('patient paging', () => {
  it('paging returns every patient once', () => {
    const names: [string, string][] = [
      ['Ana', 'Smith'],
      ['ana', 'Smith'],
      ['Ana', 'Smith'],
      ['Bo', 'smith'],
      ['Cy', 'de la Cruz'],
      ['Cy', 'De La Cruz'],
      ['Dee', 'Óscarson'],
      ['Dee', 'Oscarson'],
      ['Ed', 'Ávila'],
      ['Eve', 'Zimmer'],
      ['Fay', 'Adams'],
    ];
    const patients: Patient[] = [];
    for (let i = 0; i < 41; i++) {
      const [first, last] = names[i % names.length]!;
      patients.push(person({ first_name: first, last_name: last }));
    }
    mirror(patients);

    for (const limit of [1, 5, 7, 41, 100]) {
      const all = walk({ limit });
      expect(ids(all).sort(), `limit ${limit}`).toEqual(patients.map((p) => p.id).sort());
      expect(new Set(ids(all)).size).toBe(patients.length);
      // Ordered by last name, first name (ignoring case and accents), then id.
      const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      const key = (p: PatientListItem) => [fold(p.last_name), fold(p.first_name), p.id] as const;
      for (let i = 1; i < all.length; i++) {
        const [a, b] = [key(all[i - 1]!), key(all[i]!)];
        const cmp = a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] !== b[1] ? (a[1] < b[1] ? -1 : 1) : a[2] < b[2] ? -1 : 1;
        expect(cmp, `${a.join('/')} before ${b.join('/')}`).toBe(-1);
      }
    }

    // Stable under new rows: patients added mid-walk, before and after the cursor, never repeat or drop the others.
    const first = listPatients(t.db, { limit: 10 }, TODAY);
    expect(first.next_cursor).not.toBeNull();
    // The cursor is opaque and carries no name.
    const decoded = Buffer.from(first.next_cursor!, 'base64url').toString('utf8');
    for (const [firstName, lastName] of names) {
      expect(decoded).not.toContain(lastName);
      expect(decoded).not.toContain(firstName);
    }
    const added = [person({ first_name: 'Aaron', last_name: 'Aardvark' }), person({ first_name: 'Zed', last_name: 'Zzyzx' })];
    mirror([...patients, ...added]);
    const seen = ids(first.patients);
    let cursor: string | null = first.next_cursor;
    while (cursor) {
      const page = listPatients(t.db, { limit: 10, cursor }, TODAY);
      seen.push(...ids(page.patients));
      cursor = page.next_cursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    for (const p of patients) expect(seen).toContain(p.id);
    expect(seen).toContain(added[1]!.id);

    expect(() => listPatients(t.db, { limit: 10, cursor: 'not a cursor' }, TODAY)).toThrow(InvalidCursorError);
  });

  it('a cursor whose patient has left the mirror is refused, not restarted', () => {
    const patients = Array.from({ length: 7 }, () => person());
    mirror(patients);
    const first = listPatients(t.db, { limit: 3 }, TODAY);
    expect(first.next_cursor).not.toBeNull();
    const anchor = first.patients[2]!.id;

    // The anchor leaves Dentrix, and the next full sync takes them out of the mirror.
    mirror(patients.filter((p) => p.id !== anchor));
    expect(getCrmPatient(t.db, anchor)).toBeNull();
    expect(() => listPatients(t.db, { limit: 3, cursor: first.next_cursor! }, TODAY)).toThrow(InvalidCursorError);
    // The others are still listed from the start.
    expect(ids(listPatients(t.db, { limit: 10 }, TODAY).patients)).toHaveLength(6);
  });
});

describe('filter counts', () => {
  it('each filter count equals its list\'s length', () => {
    const patients: Patient[] = [];
    const appointments: Appointment[] = [];
    const plans: TreatmentPlan[] = [];
    const balances: Balance[] = [];
    for (let i = 0; i < 60; i++) {
      const p = person({
        last_name: `Family${i % 4}`,
        recall_type: i % 3 === 0 ? null : 'prophy',
        recall_due: i % 3 === 0 ? null : addDays(TODAY, [-200, -95, -40, 10, 60][i % 5]!),
        insurance: i % 7 === 0 ? { carrier: 'State Plan', plan_type: 'ahcccs', member_id_last4: '1111' } : i % 11 === 0 ? { carrier: 'Federal', plan_type: 'va', member_id_last4: '2222' } : null,
        created_at: i % 9 === 0 ? `${addDays(TODAY, -20)}T17:00:00.000Z` : '2019-01-01T17:00:00.000Z',
        status: i % 13 === 0 ? 'inactive' : 'active',
      });
      patients.push(p);
      if (i % 4 !== 0) appointments.push(visit(p.id, addDays(TODAY, i % 8 === 1 ? -800 : -100)));
      if (i % 6 === 0) appointments.push(visit(p.id, addDays(TODAY, 14), { status: 'scheduled' }));
      if (i % 5 === 0) {
        balances.push({ patient_id: p.id, as_of: TODAY, total_cents: 300, aging: { d0_30: 0, d31_60: i % 2 ? 100 : 0, d61_90: i % 3 ? 100 : 0, d90_plus: 100 } });
      }
      if (i % 4 === 1) {
        plans.push({
          id: `tp_${p.id}`,
          patient_id: p.id,
          created_on: '2026-09-01',
          status: 'open',
          items: [{ id: `ti_${p.id}`, cdt_code: 'D2740', description: 'Crown', tooth: '3', priority: 'A', fee_cents: 99_000, status: 'proposed' }],
        });
      }
    }
    mirror(patients, { appointments, plans, balances });

    for (const q of [undefined, 'family1', 'first1']) {
      const { counts } = listPatients(t.db, { ...(q ? { q } : {}), limit: 5 }, TODAY);
      expect(Object.keys(counts).sort()).toEqual([...PATIENT_FILTERS].sort());
      for (const filter of PATIENT_FILTERS) {
        const all = walk({ ...(q ? { q } : {}), filter, limit: 7 });
        expect(counts[filter], `${filter} for ${q ?? 'no query'}`).toBe(all.length);
        // The same counts whichever filter is shown.
        expect(listPatients(t.db, { ...(q ? { q } : {}), filter, limit: 5 }, TODAY).counts).toEqual(counts);
      }
      if (q === undefined) {
        expect(counts.all).toBe(patients.length);
        for (const filter of PATIENT_FILTERS) expect(counts[filter], filter).toBeGreaterThan(0);
      }
    }
    // A listed patient carries the labels its filter selects.
    for (const item of walk({ filter: 'overdue_90', limit: 50 })) expect(item.labels).toContain('recall-90');
    for (const item of walk({ filter: 'balance_60', limit: 50 })) expect(item.labels).toContain('ar-60');
    for (const item of walk({ filter: 'dormant', limit: 50 })) expect(item.labels).toContain('dormant');
  });
});
