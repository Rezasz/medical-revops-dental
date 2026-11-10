import { describe, expect, it } from 'vitest';
import {
  DentrixDataset as DentrixDatasetSchema,
  type Appointment,
  type AppointmentType,
  type BlockKind,
  type DentrixDataset,
  type ScheduleBlock,
} from '../../integrations/contracts/pms.js';
import { FIRST_NAMES, LAST_NAMES } from './names.js';
import { generateDentrixDataset } from './generate.js';

const TODAY = '2026-11-10'; // a Tuesday
const SEED = 20261110;

// Independent copies of the spec's tables (plan FD-8), so the generator cannot agree with itself.
const ALLOWED: Record<BlockKind, readonly AppointmentType[]> = {
  hygiene: ['prophy', 'perio_maint', 'new_patient_exam'],
  major_production: ['crown_prep', 'crown_seat', 'implant_crown', 'bridge', 'denture', 'root_canal'],
  restorative: ['filling', 'extraction', 'crown_seat', 'consult'],
  emergency_reserve: ['emergency'],
  lunch: [],
};
const DURATION: Record<AppointmentType, number> = {
  prophy: 60, perio_maint: 60, new_patient_exam: 60, emergency: 30, crown_prep: 90, crown_seat: 30,
  implant_crown: 60, bridge: 90, denture: 60, filling: 60, root_canal: 90, extraction: 60, consult: 30,
};

const mins = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const dayMs = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const isWeekday = (d: string): boolean => {
  const w = new Date(dayMs(d)).getUTCDay();
  return w >= 1 && w <= 5;
};
const shift = (d: string, days: number): string => new Date(dayMs(d) + days * 86_400_000).toISOString().slice(0, 10);
const openDaysBefore = (d: string, n: number): string[] => {
  const out: string[] = [];
  for (let k = 1; out.length < n; k++) if (isWeekday(shift(d, -k))) out.push(shift(d, -k));
  return out;
};

const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });

describe('generateDentrixDataset', () => {
  it('is deterministic for a seed and a date', () => {
    const again = generateDentrixDataset({ seed: SEED, today: TODAY });
    expect(again).toEqual(ds);
    const other = generateDentrixDataset({ seed: SEED + 1, today: TODAY });
    expect(other).not.toEqual(ds);
    expect(other.patients.map((p) => p.last_name)).not.toEqual(ds.patients.map((p) => p.last_name));
  });

  it('returns fresh objects on every call', () => {
    const again = generateDentrixDataset({ seed: SEED, today: TODAY });
    expect(again.practice).not.toBe(ds.practice);
    expect(again.practice.address).not.toBe(ds.practice.address);
    again.providers.forEach((p, i) => expect(p).not.toBe(ds.providers[i]));
    again.operatories.forEach((o, i) => expect(o).not.toBe(ds.operatories[i]));
    expect(again.providers).not.toBe(ds.providers);
    expect(again.operatories).not.toBe(ds.operatories);
  });

  it('keeps the same people when only the date moves', () => {
    const later = generateDentrixDataset({ seed: SEED, today: '2026-11-17' });
    const key = (d: DentrixDataset) => d.patients.map((p) => [p.id, p.first_name, p.last_name, p.date_of_birth]);
    expect(key(later)).toEqual(key(ds));
    expect(later.appointments).not.toEqual(ds.appointments);
  });

  it('validates against the shared PMS schemas', () => {
    expect(() => DentrixDatasetSchema.parse(ds)).not.toThrow();
  });

  it('describes Atlantic Dental with one dentist, one hygienist and three operatories', () => {
    expect(ds.practice.name).toBe('Atlantic Dental');
    expect(ds.practice.time_zone).toBe('America/Phoenix');
    expect(ds.practice.phone).toBe('+16025550100');
    expect(ds.practice.email).toBe('frontdesk@example.com');
    expect(ds.providers.map((p) => [p.id, p.kind])).toEqual([
      ['prov_ashtiani', 'dentist'],
      ['prov_sales', 'hygienist'],
    ]);
    expect(ds.operatories.map((o) => [o.id, o.kind])).toEqual([
      ['op_1', 'doctor'],
      ['op_2', 'doctor'],
      ['op_hyg', 'hygiene'],
    ]);
  });

  it('makes 400 patients, 200 of them overdue for recall', () => {
    expect(ds.patients).toHaveLength(400);
    expect(ds.patients[0]?.id).toBe('pat_0001');
    expect(ds.patients[399]?.id).toBe('pat_0400');
    expect(new Set(ds.patients.map((p) => p.id)).size).toBe(400);
    const overdue = ds.patients.filter((p) => p.recall_due !== null && p.recall_due < TODAY);
    expect(overdue).toHaveLength(200);
    const days = overdue.map((p) => (dayMs(TODAY) - dayMs(p.recall_due as string)) / 86_400_000);
    expect(Math.min(...days)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...days)).toBeLessThanOrEqual(400);
    expect(days.filter((d) => d >= 90).length).toBeGreaterThan(30);
    const rest = ds.patients.filter((p) => p.recall_due !== null && p.recall_due >= TODAY);
    const within6m = rest.filter((p) => (p.recall_due as string) <= shift(TODAY, 183));
    expect(within6m.length / rest.length).toBeGreaterThan(0.7);
    const perio = ds.patients.filter((p) => p.recall_type === 'perio_maint').length;
    expect(perio / 400).toBeGreaterThan(0.1);
    expect(perio / 400).toBeLessThan(0.2);
  });

  it('keeps visit dates consistent with recall', () => {
    for (const p of ds.patients) {
      if (p.last_visit !== null) expect(p.last_visit <= TODAY).toBe(true);
      if (p.recall_due !== null) expect(p.recall_type).not.toBeNull();
    }
    const alerts = ds.patients.filter((p) => p.medical_alert).length;
    expect(alerts).toBeGreaterThan(20);
    expect(alerts).toBeLessThan(45);
  });

  it('last visit matches the newest completed appointment', () => {
    const windowStart = shift(TODAY, -21);
    const newest = new Map<string, string>();
    for (const a of ds.appointments) {
      if (a.status !== 'completed') continue;
      const seen = newest.get(a.patient_id);
      if (seen === undefined || a.date > seen) newest.set(a.patient_id, a.date);
    }
    expect(newest.size).toBeGreaterThan(50);
    for (const p of ds.patients) {
      const visit = newest.get(p.id);
      if (visit !== undefined) expect(p.last_visit, `${p.id} last visit`).toBe(visit);
      else if (p.last_visit !== null) expect(p.last_visit < windowStart, `${p.id} last visit ${p.last_visit} sits inside the window`).toBe(true);
    }
  });

  it('gives patients ages from 4 to 90 and a mix of languages and channels', () => {
    for (const p of ds.patients) {
      const age = (dayMs(TODAY) - dayMs(p.date_of_birth)) / (365.25 * 86_400_000);
      expect(age).toBeGreaterThanOrEqual(4);
      expect(age).toBeLessThanOrEqual(91);
    }
    const share = (f: (p: DentrixDataset['patients'][number]) => boolean) => ds.patients.filter(f).length / 400;
    expect(share((p) => p.preferred_language === 'en')).toBeCloseTo(0.8, 1);
    expect(share((p) => p.preferred_language === 'es')).toBeCloseTo(0.17, 1);
    expect(share((p) => p.preferred_language === 'fa')).toBeGreaterThan(0.01);
    expect(share((p) => p.preferred_channel === 'sms')).toBeGreaterThan(0.5);
    for (const c of ['email', 'phone', 'whatsapp'] as const) {
      expect(ds.patients.some((p) => p.preferred_channel === c)).toBe(true);
    }
    expect(share((p) => !p.contact_prefs.sms && p.phone !== null)).toBeGreaterThan(0.01);
    expect(share((p) => p.phone === null)).toBeGreaterThan(0.01);
    expect(share((p) => p.phone === null)).toBeLessThan(0.06);
  });

  it('never prefers a channel the patient cannot be reached on', () => {
    for (const p of ds.patients) {
      if (p.preferred_channel === 'email') expect(p.email).not.toBeNull();
      if (p.preferred_channel === 'sms') {
        expect(p.phone).not.toBeNull();
        expect(p.contact_prefs.sms).toBe(true);
      }
      if (p.preferred_channel === 'phone' || p.preferred_channel === 'whatsapp') expect(p.phone).not.toBeNull();
      expect(p.phone !== null || p.email !== null).toBe(true);
    }
  });

  it('uses fictional contact details', () => {
    for (const p of ds.patients) {
      if (p.phone !== null) expect(p.phone).toMatch(/^\+1(602|480|623|520)55501\d{2}$/);
      if (p.email !== null) expect(p.email.endsWith('@example.com')).toBe(true);
      expect(p.phone, `${p.id} has the practice's own number`).not.toBe(ds.practice.phone);
    }
    const withEmail = ds.patients.filter((p) => p.email !== null).length / 400;
    expect(withEmail).toBeGreaterThan(0.8);
    expect(withEmail).toBeLessThan(0.9);
    const emails = ds.patients.flatMap((p) => (p.email ? [p.email] : []));
    expect(new Set(emails).size).toBe(emails.length);
  });

  it('shares numbers across households', () => {
    const byPhone = new Map<string, string[]>();
    for (const p of ds.patients) if (p.phone) byPhone.set(p.phone, [...(byPhone.get(p.phone) ?? []), p.id]);
    const shared = [...byPhone.values()].filter((ids) => ids.length >= 2);
    expect(shared.length).toBeGreaterThanOrEqual(30);
    for (const ids of shared) {
      expect(ids.length).toBeLessThanOrEqual(4);
      const members = ds.patients.filter((p) => ids.includes(p.id));
      expect(new Set(members.map((m) => m.household_id)).size).toBe(1);
      expect(members[0]?.household_id).not.toBeNull();
    }
  });

  it('includes AHCCCS and VA patients', () => {
    const plans = ds.patients.map((p) => p.insurance?.plan_type ?? 'none');
    const count = (k: string) => plans.filter((p) => p === k).length;
    expect(count('ahcccs')).toBeGreaterThanOrEqual(40);
    expect(count('va')).toBeGreaterThanOrEqual(15);
    expect(count('none')).toBeGreaterThan(50);
    expect(count('ppo')).toBeGreaterThan(100);
    expect(count('hmo')).toBeGreaterThan(5);
    for (const p of ds.patients) if (p.insurance) expect(p.insurance.member_id_last4).toMatch(/^\d{4}$/);
  });

  it('has 35% of AR over 30 days', () => {
    expect(ds.balances.length).toBeGreaterThanOrEqual(100);
    expect(ds.balances.length).toBeLessThanOrEqual(140);
    let total = 0;
    let old = 0;
    for (const b of ds.balances) {
      const a = b.aging;
      expect(b.total_cents).toBe(a.d0_30 + a.d31_60 + a.d61_90 + a.d90_plus);
      expect(b.total_cents).toBeGreaterThan(0);
      expect(b.as_of).toBe(TODAY);
      total += b.total_cents;
      old += a.d31_60 + a.d61_90 + a.d90_plus;
    }
    expect(old / total).toBeGreaterThanOrEqual(0.32);
    expect(old / total).toBeLessThanOrEqual(0.38);
    expect(new Set(ds.balances.map((b) => b.patient_id)).size).toBe(ds.balances.length);
  });

  it('has about 45 open plans across A, B and C', () => {
    const open = ds.treatment_plans.filter((t) => t.status === 'open');
    expect(open.length).toBeGreaterThanOrEqual(40);
    expect(open.length).toBeLessThanOrEqual(50);
    const priorities = new Set(open.flatMap((t) => t.items.map((i) => i.priority)));
    expect([...priorities].sort()).toEqual(['A', 'B', 'C']);
    for (const plan of open) {
      expect(plan.items.some((i) => i.status === 'proposed')).toBe(true);
      const ageDays = (dayMs(TODAY) - dayMs(plan.created_on)) / 86_400_000;
      expect(ageDays).toBeGreaterThanOrEqual(7);
      expect(ageDays).toBeLessThanOrEqual(200);
      for (const item of plan.items) expect(item.fee_cents).toBeGreaterThan(0);
    }
    expect(new Set(open.map((t) => t.patient_id)).size).toBe(open.length);
  });

  it('follows the roadmap template on a Monday', () => {
    const monday = '2026-11-09';
    const mine = (provider: string): ScheduleBlock[] =>
      ds.blocks.filter((b) => b.date === monday && b.provider_id === provider).sort((a, b) => mins(a.start) - mins(b.start));
    expect(mine('prov_ashtiani').map((b) => [b.operatory_id, b.start, b.end, b.kind, b.hold_until])).toEqual([
      ['op_1', '08:00', '10:00', 'major_production', null],
      ['op_1', '10:00', '11:00', 'restorative', null],
      ['op_1', '11:00', '12:00', 'emergency_reserve', '13:00'],
      ['op_1', '12:00', '13:00', 'lunch', null],
      ['op_1', '13:00', '15:00', 'major_production', null],
      ['op_1', '15:00', '16:00', 'emergency_reserve', '13:00'],
    ]);
    expect(mine('prov_sales').map((b) => [b.operatory_id, b.start, b.end, b.kind, b.hold_until])).toEqual([
      ['op_hyg', '07:30', '12:00', 'hygiene', null],
      ['op_hyg', '12:00', '13:00', 'lunch', null],
      ['op_hyg', '13:00', '16:30', 'hygiene', null],
    ]);
  });

  it('opens Monday to Friday for 21 days either side and sets hold_until only on reserves', () => {
    const dates = new Set(ds.blocks.map((b) => b.date));
    const expected: string[] = [];
    for (let k = -21; k <= 21; k++) if (isWeekday(shift(TODAY, k))) expected.push(shift(TODAY, k));
    expect([...dates].sort()).toEqual(expected);
    expect(new Set(ds.blocks.map((b) => b.id)).size).toBe(ds.blocks.length);
    for (const b of ds.blocks) {
      expect(b.hold_until !== null).toBe(b.kind === 'emergency_reserve');
      expect(mins(b.end)).toBeGreaterThan(mins(b.start));
    }
  });

  it('places every appointment in an allowed block without overlaps', () => {
    const live = ds.appointments.filter((a) => a.status !== 'cancelled');
    expect(live.length).toBeGreaterThan(250);
    for (const a of live) {
      expect(a.booked_by).toBe('staff');
      expect(mins(a.end) - mins(a.start)).toBe(DURATION[a.type]);
      const block = ds.blocks.find(
        (b) => b.date === a.date && b.provider_id === a.provider_id && mins(b.start) <= mins(a.start) && mins(a.end) <= mins(b.end),
      );
      expect(block, `${a.id} has a containing block`).toBeDefined();
      expect(block?.operatory_id).toBe(a.operatory_id);
      expect(ALLOWED[block?.kind ?? 'lunch']).toContain(a.type);
      expect(a.date >= shift(TODAY, -21) && a.date <= shift(TODAY, 21)).toBe(true);
    }
    const byChair = new Map<string, Appointment[]>();
    for (const a of live) {
      const k = `${a.provider_id}|${a.date}`;
      byChair.set(k, [...(byChair.get(k) ?? []), a]);
    }
    for (const list of byChair.values()) {
      list.sort((x, y) => mins(x.start) - mins(y.start));
      for (let i = 1; i < list.length; i++) {
        expect(mins((list[i] as Appointment).start)).toBeGreaterThanOrEqual(mins((list[i - 1] as Appointment).end));
      }
    }
    const patientDay = live.map((a) => `${a.patient_id}|${a.date}`);
    expect(new Set(patientDay).size).toBe(patientDay.length);
    const patientIds = new Set(ds.patients.map((p) => p.id));
    for (const a of ds.appointments) expect(patientIds.has(a.patient_id)).toBe(true);
    expect(new Set(ds.appointments.map((a) => a.id)).size).toBe(ds.appointments.length);
  });

  it('fills about 70 percent of block time', () => {
    const live = ds.appointments.filter((a) => a.status !== 'cancelled' && a.type !== 'emergency');
    const booked = live.reduce((s, a) => s + mins(a.end) - mins(a.start), 0);
    const work = ds.blocks
      .filter((b) => b.kind !== 'lunch' && b.kind !== 'emergency_reserve')
      .reduce((s, b) => s + mins(b.end) - mins(b.start), 0);
    expect(booked / work).toBeGreaterThan(0.6);
    expect(booked / work).toBeLessThan(0.8);
  });

  it('marks the past as visited and the future as booked', () => {
    const past = ds.appointments.filter((a) => a.date < TODAY);
    const future = ds.appointments.filter((a) => a.date >= TODAY);
    expect(past.filter((a) => a.status === 'completed').length / past.length).toBeGreaterThan(0.7);
    expect(past.some((a) => a.status === 'no_show')).toBe(true);
    expect(past.some((a) => a.status === 'cancelled')).toBe(true);
    for (const a of past) expect(['completed', 'no_show', 'cancelled']).toContain(a.status);
    for (const a of future) expect(['scheduled', 'confirmed', 'cancelled']).toContain(a.status);
    expect(future.some((a) => a.status === 'confirmed')).toBe(true);
  });

  it('leaves open chair time, unconfirmed visits and a held emergency reserve today', () => {
    const focus = [TODAY, ...Array.from({ length: 6 }, (_, i) => shift(TODAY, i + 1))].filter(isWeekday).slice(0, 2);
    for (const day of focus) {
      const live = ds.appointments.filter((a) => a.date === day && a.status !== 'cancelled');
      expect(live.filter((a) => a.status === 'scheduled').length, `${day} unconfirmed`).toBeGreaterThanOrEqual(3);
      expect(ds.appointments.some((a) => a.date === day && a.status === 'cancelled'), `${day} cancellation`).toBe(true);
      // an hour of free chair time in the working blocks, per provider
      for (const provider of ['prov_ashtiani', 'prov_sales']) {
        const blocks = ds.blocks.filter(
          (b) => b.date === day && b.provider_id === provider && (b.kind === 'hygiene' || b.kind === 'major_production' || b.kind === 'restorative'),
        );
        const free = (b: ScheduleBlock): number => {
          const used = live
            .filter((a) => a.provider_id === provider && mins(a.start) >= mins(b.start) && mins(a.end) <= mins(b.end))
            .reduce((s, a) => s + mins(a.end) - mins(a.start), 0);
          return mins(b.end) - mins(b.start) - used;
        };
        expect(blocks.reduce((s, b) => s + free(b), 0), `${day} ${provider} open time`).toBeGreaterThanOrEqual(60);
      }
    }
    const reserves = ds.blocks.filter((b) => b.date === focus[0] && b.kind === 'emergency_reserve');
    expect(reserves.length).toBeGreaterThan(0);
    // only a reserve still held at its start counts: the 15:00 block is released at 13:00, before it opens
    const emptyHeld = reserves.filter(
      (b) =>
        b.hold_until !== null &&
        b.hold_until > b.start &&
        !ds.appointments.some((a) => a.date === b.date && a.provider_id === b.provider_id && a.status !== 'cancelled' && mins(a.start) < mins(b.end) && mins(a.end) > mins(b.start)),
    );
    expect(emptyHeld.length).toBeGreaterThanOrEqual(1);
  });

  it('has about 15 waitlist entries, 2 of them emergencies', () => {
    expect(ds.waitlist.length).toBeGreaterThanOrEqual(12);
    expect(ds.waitlist.length).toBeLessThanOrEqual(18);
    expect(ds.waitlist.filter((w) => w.emergency)).toHaveLength(2);
    const ids = new Set(ds.patients.map((p) => p.id));
    for (const w of ds.waitlist) {
      expect(ids.has(w.patient_id)).toBe(true);
      expect(w.preferred_days.length).toBeGreaterThan(0);
      if (w.preferred_from && w.preferred_to) expect(mins(w.preferred_from)).toBeLessThan(mins(w.preferred_to));
      if (w.preferred_to) expect(mins(w.preferred_to), `${w.id} preferred_to`).toBeLessThanOrEqual(mins('16:30'));
      if (w.emergency) expect(w.appointment_type).toBe('emergency');
    }
  });

  it('keeps zero to four documents per patient', () => {
    const per = new Map<string, number>();
    for (const d of ds.documents) per.set(d.patient_id, (per.get(d.patient_id) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(4);
    expect(ds.documents.length).toBeGreaterThan(200);
    expect(ds.patients.some((p) => !per.has(p.id))).toBe(true);
    expect(new Set(ds.documents.map((d) => d.id)).size).toBe(ds.documents.length);
    const createdOn = new Map(ds.patients.map((p) => [p.id, p.created_at.slice(0, 10)] as const));
    for (const d of ds.documents) expect(d.created_on >= (createdOn.get(d.patient_id) ?? ''), `${d.id} predates its patient`).toBe(true);
  });

  it('has an incomplete note from the previous open day', () => {
    const [previous] = openDaysBefore(TODAY, 1);
    const last7 = new Set(openDaysBefore(TODAY, 7));
    expect(ds.incomplete_notes.length).toBeGreaterThanOrEqual(3);
    expect(ds.incomplete_notes.length).toBeLessThanOrEqual(6);
    expect(ds.incomplete_notes.some((n) => n.date === previous)).toBe(true);
    for (const n of ds.incomplete_notes) {
      expect(n.provider_id).toBe('prov_ashtiani');
      expect(last7.has(n.date)).toBe(true);
      const appt = ds.appointments.find((a) => a.id === n.appointment_id);
      expect(appt?.status).toBe('completed');
      expect(appt?.patient_id).toBe(n.patient_id);
      expect(appt?.date).toBe(n.date);
    }
    expect(new Set(ds.incomplete_notes.map((n) => n.appointment_id)).size).toBe(ds.incomplete_notes.length);
  });

  it('holds up on a weekend anchor and another seed', () => {
    for (const today of ['2026-11-14', '2026-11-15', '2027-01-01']) {
      const d = generateDentrixDataset({ seed: 3, today });
      expect(() => DentrixDatasetSchema.parse(d)).not.toThrow();
      expect(d.patients.filter((p) => p.recall_due !== null && p.recall_due < today)).toHaveLength(200);
      expect(d.incomplete_notes.length).toBeGreaterThanOrEqual(3);
      expect(d.treatment_plans.filter((t) => t.status === 'open').length).toBeGreaterThanOrEqual(40);
    }
  });
});

describe('invented names', () => {
  it('lists at least 120 distinct first and last names, none of them the staff', () => {
    expect(new Set(FIRST_NAMES).size).toBeGreaterThanOrEqual(120);
    expect(new Set(LAST_NAMES).size).toBeGreaterThanOrEqual(120);
    const reserved = ['ashtiani', 'sales', 'benita', 'erika', 'jordan', 'lee', 'dana', 'marisol', 'atlantic'];
    for (const n of [...FIRST_NAMES, ...LAST_NAMES]) {
      expect(n).toMatch(/^[A-Z][a-z]+$/);
      expect(reserved).not.toContain(n.toLowerCase());
    }
  });
});
