import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { PatientLabel } from '../contracts.js';
import type { Appointment, Balance, Patient, TreatmentPlan } from '../integrations/contracts/pms.js';
import { addDays } from '../lib/time.js';
import { getCrmPatient } from './read.js';
import { LABEL_SQL, PATIENT_LABELS, patientLabels } from './labels.js';
import { applyFull } from './store.js';

// The SQL twin of each label rule against the pure rule, on a real mirror. The facts the pure rule reads are worked out
// here from the fixtures themselves, not by the code under test. Invented people only.
const BASE = '2026-11-10';
const DAYS = [BASE, addDays(BASE, 45), addDays(BASE, 400)];

/** A small seeded generator, so the mix is the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
  return { pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]! };
}

interface Fixture {
  patients: Patient[];
  appointments: Appointment[];
  plans: TreatmentPlan[];
  balances: Balance[];
  items: Item[];
}

/** One exception_checks row and its conversation: null is no conversation at all, a resolved one is closed. */
interface Item {
  patient_id: string | null;
  check_key: string;
  conversation: 'open' | 'snoozed' | 'resolved' | null;
}

function fixture(): Fixture {
  const r = rng(19);
  const f: Fixture = { patients: [], appointments: [], plans: [], balances: [], items: [] };
  let visitSeq = 0;
  const visit = (patientId: string, date: string, type: Appointment['type'], status: Appointment['status']) => {
    visitSeq += 1;
    f.appointments.push({
      id: `appt_${String(visitSeq).padStart(5, '0')}`,
      patient_id: patientId,
      provider_id: 'prov_1',
      operatory_id: 'op_1',
      date,
      start: '09:00',
      end: '10:00',
      type,
      procedures: [],
      status,
      booked_by: 'staff',
      note: null,
      created_at: '2024-01-01T10:00:00.000Z',
      updated_at: '2024-01-01T10:00:00.000Z',
    });
  };
  const recallOffsets = [null, 400, 76, 75, 31, 30, 0, -29, -30, -89, -90, -200, -500] as const;
  const hygiene = [null, null, 0, 10, 44, 45, 50, 399, 400, 500] as const;
  const hygieneStatus = ['scheduled', 'confirmed', 'cancelled', 'no_show'] as const;
  const otherFuture = [null, null, 0, 20, 45, 60, 400, 450] as const;
  const completed = [null, -10, -100, -495, -496, -540, -541, -700, -1000] as const;
  // Dentrix's own last visit, which may be older than the mirror's history.
  const lastVisit = [null, -100, -540, -541, -1200] as const;
  const created = [
    '2019-05-05T17:00:00.000Z',
    `${addDays(BASE, -89)}T12:00:00.000Z`,
    `${addDays(BASE, -90)}T12:00:00.000Z`,
    `${addDays(BASE, -90)}T06:30:00.000Z`,
    `${addDays(BASE, -91)}T12:00:00.000Z`,
    `${addDays(BASE, -45)}T06:59:00.000Z`,
    `${addDays(BASE, -45)}T07:00:00.000Z`,
    `${addDays(BASE, 310)}T06:30:00.000Z`,
    `${addDays(BASE, 310)}T07:30:00.000Z`,
  ] as const;
  const aging = [null, [100, 0, 0, 0], [0, 100, 0, 0], [0, 0, 100, 0], [0, 0, 0, 100], [0, 50, 0, 50], [10, 10, 10, 10]] as const;
  const plans = [null, 'open-proposed', 'open-done', 'closed-proposed'] as const;

  for (let i = 1; i <= 320; i++) {
    const id = `pat_${String(i).padStart(4, '0')}`;
    const recall = r.pick(recallOffsets);
    f.patients.push({
      id,
      first_name: `Name${i}`,
      last_name: `Family${i % 17}`,
      date_of_birth: '1980-01-02',
      phone: null,
      email: null,
      household_id: null,
      preferred_channel: 'sms',
      preferred_language: 'en',
      contact_prefs: { sms: true, email: true, phone: true },
      insurance: null,
      recall_type: recall === null ? null : r.pick(['prophy', 'perio_maint'] as const),
      recall_due: recall === null ? null : addDays(BASE, recall),
      last_visit: ((d) => (d === null ? null : addDays(BASE, d)))(r.pick(lastVisit)),
      medical_alert: false,
      status: r.pick(['active', 'active', 'active', 'inactive'] as const),
      created_at: r.pick(created),
      updated_at: '2024-01-01T10:00:00.000Z',
    });
    const h = r.pick(hygiene);
    if (h !== null) visit(id, addDays(BASE, h), r.pick(['prophy', 'perio_maint'] as const), r.pick(hygieneStatus));
    const o = r.pick(otherFuture);
    if (o !== null) visit(id, addDays(BASE, o), 'filling', r.pick(hygieneStatus));
    const c = r.pick(completed);
    if (c !== null) visit(id, addDays(BASE, c), r.pick(['prophy', 'crown_seat'] as const), 'completed');
    // A past visit that never happened is not a completed one.
    if (r.pick([true, false])) visit(id, addDays(BASE, -20), 'prophy', r.pick(['no_show', 'cancelled'] as const));
    const a = r.pick(aging);
    if (a !== null) {
      f.balances.push({ patient_id: id, as_of: BASE, total_cents: a[0] + a[1] + a[2] + a[3], aging: { d0_30: a[0], d31_60: a[1], d61_90: a[2], d90_plus: a[3] } });
    }
    const p = r.pick(plans);
    if (p !== null) {
      f.plans.push({
        id: `tp_${id}`,
        patient_id: id,
        created_on: '2026-09-01',
        status: p === 'closed-proposed' ? 'closed' : 'open',
        items: [
          { id: `ti_${id}`, cdt_code: 'D2740', description: 'Crown', tooth: '14', priority: 'A', fee_cents: 120_000, status: p === 'open-done' ? 'completed' : 'proposed' },
        ],
      });
    }
  }
  // Items come from a generator of their own, so the mix above stays what it was. A patient has, per check, none, one
  // open or snoozed item, a resolved or unlinked one, or a resolved one beside an open one; some rows belong to nobody.
  const ri = rng(125);
  const checks = ['eligibility', 'prior_auth_ahcccs', 'va_authorization', 'unsigned_notes'] as const;
  const mixes: Item['conversation'][][] = [[], [], ['open'], ['snoozed'], ['resolved'], [null], ['resolved', 'open'], [null, 'resolved']];
  for (const p of f.patients) {
    for (const key of checks) for (const c of ri.pick(mixes)) f.items.push({ patient_id: p.id, check_key: key, conversation: c });
  }
  for (const key of checks) f.items.push({ patient_id: null, check_key: key, conversation: 'open' });
  return f;
}

/** Writes the items as the exception engine leaves them: an operations conversation, linked from the check's row. */
function insertItems(t: TmpDb, items: Item[]): void {
  const at = '2026-11-01T17:00:00.000Z';
  const convo = t.db.prepare(
    "INSERT INTO conversations (kind, ops_type, ops_ref, title, status, last_activity_at, created_at, updated_at) VALUES ('operations', 'exception', ?, 'An item', ?, ?, ?, ?)",
  );
  const row = t.db.prepare(
    "INSERT INTO exception_checks (check_key, ref, patient_id, conversation_id, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'failed', ?, ?)",
  );
  items.forEach((i, n) => {
    const ref = `item:${n}`;
    const id = i.conversation === null ? null : Number(convo.run(`${i.check_key}:${ref}`, i.conversation, at, at, at).lastInsertRowid);
    row.run(i.check_key, ref, i.patient_id, id, at, at);
  });
}

/** The facts the pure rule reads, worked out from the fixture for one day. */
function expected(t: TmpDb, f: Fixture, today: string, label: PatientLabel): string[] {
  const live = (a: Appointment) => a.date >= today && a.status !== 'cancelled' && a.status !== 'no_show';
  const min = (xs: string[]) => (xs.length ? xs.reduce((m, x) => (x < m ? x : m)) : null);
  const max = (xs: string[]) => (xs.length ? xs.reduce((m, x) => (x > m ? x : m)) : null);
  return f.patients
    .filter((p) => {
      const mine = f.appointments.filter((a) => a.patient_id === p.id);
      const b = f.balances.find((x) => x.patient_id === p.id);
      const row = getCrmPatient(t.db, p.id)!;
      return patientLabels(
        {
          patient: row,
          balance: b ? { patient_id: b.patient_id, as_of: b.as_of, total_cents: b.total_cents, ...b.aging, synced_at: row.synced_at } : null,
          nextHygieneDate: min(mine.filter((a) => live(a) && (a.type === 'prophy' || a.type === 'perio_maint')).map((a) => a.date)),
          nextVisitDate: min(mine.filter(live).map((a) => a.date)),
          lastCompletedDate: max(mine.filter((a) => a.status === 'completed').map((a) => a.date)),
          openChecks: f.items.filter((i) => i.patient_id === p.id && (i.conversation === 'open' || i.conversation === 'snoozed')).map((i) => i.check_key),
        },
        today,
      ).includes(label);
    })
    .map((p) => p.id)
    .sort();
}

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

describe('the label rules in SQL', () => {
  it('LABEL_SQL selects exactly the patients patientLabels labels', () => {
    const f = fixture();
    const { items, ...mirrored } = f;
    applyFull(t.db, { head: 1, providers: [], ...mirrored, range: { from: '2020-01-01', to: '2030-01-01' } });
    insertItems(t, items);
    expect(t.db.prepare('SELECT COUNT(*) FROM crm_patients').pluck().get()).toBe(f.patients.length);
    // The dormant rule's edges are in the mix on the base day: active patients with nothing booked who were never seen,
    // and some whom only Dentrix's last visit has seen.
    const mineOf = (id: string) => f.appointments.filter((a) => a.patient_id === id);
    const idle = f.patients.filter(
      (p) => p.status === 'active' && !mineOf(p.id).some((a) => a.date >= BASE && a.status !== 'cancelled' && a.status !== 'no_show'),
    );
    const completed = (id: string) => mineOf(id).some((a) => a.status === 'completed');
    expect(idle.filter((p) => p.last_visit === null && !completed(p.id)).length, 'never seen').toBeGreaterThan(0);
    expect(idle.filter((p) => p.last_visit !== null && !completed(p.id)).length, 'seen by Dentrix only').toBeGreaterThan(0);

    for (const today of DAYS) {
      for (const label of PATIENT_LABELS) {
        const want = expected(t, f, today, label);
        // Not a vacuous match: on the base day every rule picks some patients and leaves some out.
        if (today === BASE) {
          expect(want.length, `${label} picks someone`).toBeGreaterThan(0);
          expect(want.length, `${label} leaves someone out`).toBeLessThan(f.patients.length);
        }
        const got = t.db.prepare(`SELECT p.id FROM crm_patients p WHERE :today = :today AND (${LABEL_SQL[label]}) ORDER BY p.id`).pluck().all({ today });
        expect(got, `${label} on ${today}`).toEqual(want);
      }
    }
  });
});
