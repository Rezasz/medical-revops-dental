import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DentrixDataset as DentrixDatasetSchema,
  type Appointment,
  type AppointmentType,
  type BlockKind,
  type DentrixDataset,
  type ScheduleBlock,
} from '../../integrations/contracts/pms.js';
import { ATLANTIC_STAFF } from '../../seed/atlantic.js';
import { FIRST_NAMES, LAST_NAMES } from './names.js';
import { buildPhotoConsents, generateDentrixDataset } from './generate.js';

const TODAY = '2026-11-10'; // a Tuesday
const PHOTO_CONSENT = 'Photo and marketing consent';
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

/** FD-95: who looks lapsed to the Dormant filter and the Reactivation workflow, read from the finished dataset alone. */
const looksLapsed = (data: DentrixDataset, today: string): DentrixDataset['patients'] => {
  const booked = new Set(data.appointments.filter((a) => a.date >= shift(today, -21)).map((a) => a.patient_id));
  return data.patients.filter((p) => p.status === 'active' && p.last_visit !== null && p.last_visit < shift(today, -540) && !booked.has(p.id));
};

/** The practice (America/Phoenix) is UTC-7 all year, so its wall clock is a fixed shift of the UTC one. */
const PHOENIX_MS = 7 * 3_600_000;
const localStamp = (iso: string): string => new Date(Date.parse(iso) - PHOENIX_MS).toISOString();
const localDay = (iso: string): string => localStamp(iso).slice(0, 10);
const localMinute = (iso: string): number => mins(localStamp(iso).slice(11, 16));

const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });

describe('generateDentrixDataset', () => {
  // FD-113: one generation per test, so each stays well inside the timeout on a loaded machine
  it('is deterministic for a seed and a date', () => {
    const again = generateDentrixDataset({ seed: SEED, today: TODAY });
    expect(again).toEqual(ds);
  });

  it('is not the same dataset for another seed', () => {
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
    // FD-95: the 400-day bound holds for the 170 overdue patients that are not lapsed
    const lapsedIds = new Set(looksLapsed(ds, TODAY).map((p) => p.id));
    const notLapsed = overdue.filter((p) => !lapsedIds.has(p.id));
    expect(notLapsed).toHaveLength(170);
    expect(Math.max(...notLapsed.map((p) => (dayMs(TODAY) - dayMs(p.recall_due as string)) / 86_400_000))).toBeLessThanOrEqual(400);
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
    // the window's own appointments; FD-91's `apt_h` history is checked below against the template
    const live = ds.appointments.filter((a) => a.status !== 'cancelled' && !a.id.startsWith('apt_h'));
    expect(live.length).toBeGreaterThan(250);
    for (const a of live) {
      // stream 78 gives the recent bookings to the assistant and the online page
      expect(['staff', 'assistant', 'online']).toContain(a.booked_by);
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
    const live = ds.appointments.filter((a) => a.status !== 'cancelled' && a.type !== 'emergency' && !a.id.startsWith('apt_h'));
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
    // FD-75's photo consents are a stream of their own, counted in the test below.
    const charted = ds.documents.filter((d) => d.title !== PHOTO_CONSENT);
    const per = new Map<string, number>();
    for (const d of charted) per.set(d.patient_id, (per.get(d.patient_id) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(4);
    expect(charted.length).toBeGreaterThan(200);
    expect(ds.patients.some((p) => !per.has(p.id))).toBe(true);
    expect(new Set(ds.documents.map((d) => d.id)).size).toBe(ds.documents.length);
    const createdOn = new Map(ds.patients.map((p) => [p.id, p.created_at.slice(0, 10)] as const));
    for (const d of ds.documents) expect(d.created_on >= (createdOn.get(d.patient_id) ?? ''), `${d.id} predates its patient`).toBe(true);
  });

  it('gives about 4% of patients, at least 6, a photo consent from 24 months back at most (FD-75)', () => {
    for (const v of [{ seed: SEED, today: TODAY, data: ds }, ...[{ seed: 3, today: '2026-11-10' }, { seed: 1, today: '2027-03-01' }].map((x) => ({ ...x, data: generateDentrixDataset(x) }))]) {
      const photo = v.data.documents.filter((d) => d.title === PHOTO_CONSENT);
      const active = v.data.patients.filter((p) => p.status === 'active');
      // 4% of the active patients, rounded, and never fewer than 6
      expect(photo.length, `${v.seed} ${v.today}`).toBe(Math.max(6, Math.round(active.length * 0.04)));
      expect(new Set(photo.map((d) => d.patient_id)).size).toBe(photo.length);
      const activeIds = new Set(active.map((p) => p.id));
      for (const d of photo) {
        expect(d.kind).toBe('consent');
        expect(d.id).toMatch(/^doc_pc_\d{3}$/);
        expect(activeIds.has(d.patient_id)).toBe(true);
        expect(d.created_on <= shift(v.today, -5) && d.created_on >= shift(v.today, -700), d.id).toBe(true);
      }
    }
    expect(ds.documents.filter((d) => d.title === PHOTO_CONSENT)).toHaveLength(16);
  });

  it('puts patients with a recent cosmetic visit first among the photo consents (FD-75)', () => {
    const base = ds.appointments.find((a) => a.status === 'completed')!;
    const visit = (patient_id: string, date: string, procedures: string[], status: Appointment['status'] = 'completed'): Appointment => ({ ...base, id: `x_${patient_id}_${date}`, patient_id, date, procedures, status });
    const [a, b, c, d] = ds.patients.filter((p) => p.status === 'active').slice(-4).map((p) => p.id) as [string, string, string, string];
    const picked = buildPhotoConsents(SEED, ds.patients, [
      visit(a, shift(TODAY, -30), ['D9972']),
      visit(b, shift(TODAY, -179), ['D1110', 'D2962']),
      // too long ago, not completed, or no cosmetic code: not first
      visit(c, shift(TODAY, -181), ['D8090']),
      visit(d, shift(TODAY, -10), ['D9975'], 'scheduled'),
    ], TODAY);
    expect(picked.slice(0, 2).map((x) => x.patient_id).sort()).toEqual([a, b].sort());
    expect(picked.slice(2).map((x) => x.patient_id)).not.toContain(a);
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

  it.each(['2026-11-14', '2026-11-15', '2027-01-01'])('holds up on a weekend anchor and another seed: %s', (today) => {
    const d = generateDentrixDataset({ seed: 3, today });
    expect(() => DentrixDatasetSchema.parse(d)).not.toThrow();
    expect(d.patients.filter((p) => p.recall_due !== null && p.recall_due < today)).toHaveLength(200);
    expect(d.incomplete_notes.length).toBeGreaterThanOrEqual(3);
    expect(d.treatment_plans.filter((t) => t.status === 'open').length).toBeGreaterThanOrEqual(40);
  });
});

// ------------------------------------------------------------------------------------------------ FD-91 history

const HISTORY_END = shift(TODAY, -22); // the day before the window
const isHistory = (a: Appointment): boolean => a.id.startsWith('apt_h');
const HISTORY: Appointment[] = ds.appointments.filter(isHistory);
const HYGIENE: readonly AppointmentType[] = ['prophy', 'perio_maint', 'new_patient_exam'];
const INTERVAL = { prophy: 180, perio_maint: 90 } as const;
const gap = (from: string, to: string): number => Math.round((dayMs(to) - dayMs(from)) / 86_400_000);
const byPatient = (list: readonly Appointment[]): Map<string, Appointment[]> => {
  const out = new Map<string, Appointment[]>();
  for (const a of list) out.set(a.patient_id, [...(out.get(a.patient_id) ?? []), a]);
  for (const v of out.values()) v.sort((x, y) => x.date.localeCompare(y.date) || x.start.localeCompare(y.start));
  return out;
};

/** Whole years on a day, counted from the birthday (an independent copy of the generator's rule). */
const ageOnDay = (dob: string, day: string): number => {
  let age = Number(day.slice(0, 4)) - Number(dob.slice(0, 4));
  if (day.slice(5) < dob.slice(5)) age -= 1;
  return age;
};

/** Where each recall patient's hygiene chain starts, read from the finished dataset and the window's own visits. */
interface ChainHead {
  /** last_visit: seen before the window; window: their earliest completed window hygiene visit; recall_due: seen in
   *  the window through a non-hygiene visit, so the hygiene date before it is recall_due minus the interval. */
  kind: 'last_visit' | 'window' | 'recall_due';
  date: string;
  visit: Appointment | null;
}
function chainHeads(data: DentrixDataset, today: string): { heads: Map<string, ChainHead>; newPatients: Set<string> } {
  const windowStart = shift(today, -21);
  const firstHygiene = new Map<string, Appointment>();
  for (const a of data.appointments) {
    if (isHistory(a) || a.status !== 'completed' || !HYGIENE.includes(a.type)) continue;
    const had = firstHygiene.get(a.patient_id);
    if (had === undefined || a.date < had.date) firstHygiene.set(a.patient_id, a);
  }
  const heads = new Map<string, ChainHead>();
  const newPatients = new Set<string>();
  for (const p of data.patients) {
    if (p.recall_type === null || p.last_visit === null || p.recall_due === null) continue;
    const seen = firstHygiene.get(p.id);
    // not from recall_type: the window sets it for a new patient's first exam
    if (seen?.type === 'new_patient_exam') newPatients.add(p.id);
    else if (p.last_visit < windowStart) heads.set(p.id, { kind: 'last_visit', date: p.last_visit, visit: null });
    else if (seen !== undefined) heads.set(p.id, { kind: 'window', date: seen.date, visit: seen });
    else heads.set(p.id, { kind: 'recall_due', date: shift(p.recall_due, -INTERVAL[p.recall_type]), visit: null });
  }
  return { heads, newPatients };
}

/** The default dataset plus other seeds and dates, so a rule is not checked on one lucky draw. */
const VARIANTS = [
  { seed: SEED, today: TODAY },
  { seed: 1, today: '2026-11-10' },
  { seed: 3, today: '2026-11-10' },
  { seed: 1, today: '2027-03-01' },
  { seed: 3, today: '2026-06-06' },
].map((v) => ({ ...v, data: v.seed === SEED && v.today === TODAY ? ds : generateDentrixDataset(v) }));

describe('visit history before the window (FD-91)', () => {
  it('history leaves everything else byte-identical', () => {
    // FD-91 computed this on main at 5d33d52, before history. FD-95 then changed 30 patient records (status, last_visit,
    // recall_due, updated_at), so the constant is recomputed with the same command on the build of FD-95's generator
    // (`pnpm --filter server build`, then in server/):
    //   node --input-type=module -e "import { createHash } from 'node:crypto';
    //     import { generateDentrixDataset } from './dist/mocks/dentrix/generate.js';
    //     const ds = generateDentrixDataset({ seed: 20261110, today: '2026-11-10' });
    //     const json = JSON.stringify({ ...ds, appointments: ds.appointments.filter((a) => !a.id.startsWith('apt_h')) });
    //     console.log(createHash('sha256').update(json).digest('hex'));"
    // FD-78's stream 78 then re-marked the bookings made in the last 91 days (booked_by, created_at, and updated_at where
    // it began equal), so this constant was recomputed with the command above on its build. Before recomputing, the old
    // and new datasets were diffed field by field for nine seed and date pairs: only those three fields of those bookings differ.
    const BEFORE_FD91 = '50b696b8acea43f83e78fe746db520eef3f8cc3ddbb38edf0bfcd2c5fc448024';
    // a guard that passes with no history added would prove nothing
    expect(HISTORY.length).toBeGreaterThan(1000);
    // FD-75's photo consents come from a stream of their own (derive(seed, 31)): without them nothing else moved.
    const rest = JSON.stringify({ ...ds, appointments: ds.appointments.filter((a) => !isHistory(a)), documents: ds.documents.filter((d) => d.title !== PHOTO_CONSENT) });
    expect(createHash('sha256').update(rest).digest('hex')).toBe(BEFORE_FD91);
  });

  it("every recall patient's last_visit is their latest completed visit", () => {
    const completed = byPatient(ds.appointments.filter((a) => a.status === 'completed'));
    let withHistory = 0;
    for (const p of ds.patients) {
      if (p.recall_type === null) continue;
      const visits = completed.get(p.id) ?? [];
      const newest = visits[visits.length - 1]?.date ?? null;
      expect(newest, `${p.id} newest completed visit`).toBe(p.last_visit);
      if (HISTORY.some((a) => a.patient_id === p.id)) withHistory += 1;
    }
    expect(withHistory).toBeGreaterThan(200);
    // no recall type, no hygiene history
    const noRecall = new Set(ds.patients.filter((p) => p.recall_type === null).map((p) => p.id));
    expect(noRecall.size).toBeGreaterThan(0);
    expect(HISTORY.filter((a) => noRecall.has(a.patient_id) && HYGIENE.includes(a.type))).toEqual([]);
  });

  it('history follows the recall interval back three years, and misses are made up', () => {
    const patients = new Map(ds.patients.map((p) => [p.id, p] as const));
    const { heads } = chainHeads(ds, TODAY);
    const hygiene = byPatient(HISTORY.filter((a) => a.provider_id === 'prov_sales'));
    const checked = { prophy: 0, perio_maint: 0 };
    const kinds = { last_visit: 0, window: 0, recall_due: 0 };
    let misses = 0;
    let madeUp = 0;
    let longest = 0;
    const lists: Appointment[][] = [];
    for (const [id, head] of heads) {
      const p = patients.get(id) as (typeof ds.patients)[number];
      const type = p.recall_type as 'prophy' | 'perio_maint';
      kinds[head.kind] += 1;
      const history = hygiene.get(id) ?? [];
      expect(history.length, `${id} has hygiene history (${head.kind})`).toBeGreaterThan(0);
      // a perio_maint patient's visits before the 18th birthday are prophies
      for (const a of history) {
        const expected = type === 'perio_maint' && ageOnDay(p.date_of_birth, a.date) >= 18 ? 'perio_maint' : 'prophy';
        expect(a.type, `${a.id} type`).toBe(expected);
      }
      // the window's own first hygiene visit is the end of a window patient's chain
      const list = head.visit === null ? history : [...history, head.visit];
      lists.push(list);
      // a make-up is a visit 7 to 21 days after a missed one; every other visit is on the recall rhythm
      const isMakeUp = (i: number): boolean => {
        const before = list[i - 1];
        return before !== undefined && before.status !== 'completed' && gap(before.date, (list[i] as Appointment).date) <= 21;
      };
      const regular = list.filter((_, i) => !isMakeUp(i));
      for (let i = 1; i < regular.length; i++) {
        const g = gap((regular[i - 1] as Appointment).date, (regular[i] as Appointment).date);
        expect(Math.abs(g - INTERVAL[type]), `${id} gap ${g}`).toBeLessThanOrEqual(14);
      }
      if (regular.length >= 3) checked[type] += 1;
      // the chain ends on its head: last_visit, the window visit, or (recall_due) within a few days of recall_due - interval
      const last = list[list.length - 1] as Appointment;
      expect(last.status).toBe('completed');
      if (head.kind === 'recall_due') {
        expect(Math.abs(gap(last.date, head.date)), `${id} anchor near recall_due - interval`).toBeLessThanOrEqual(4);
        expect(last.date <= HISTORY_END).toBe(true);
      } else {
        expect(last.date).toBe(head.date);
      }
      longest = Math.max(longest, gap((list[0] as Appointment).date, last.date));
      for (const a of history) {
        if (a === history[history.length - 1] && head.kind !== 'window') continue; // the anchor keeps its date
        expect(a.date >= shift(TODAY, -1095) && a.date <= HISTORY_END, `${a.id} inside history`).toBe(true);
        // a window patient's first visit before the window is placed even when it predates the patient record, as an
        // anchor is; every other visit starts on or after the patient's first day
        const first = head.kind === 'window' && gap(a.date, head.date) <= INTERVAL[type] + 14;
        expect(first || a.date >= p.created_at.slice(0, 10), `${a.id} not before the patient existed`).toBe(true);
      }
      // misses and their make-ups
      list.forEach((a, i) => {
        if (a.status === 'completed' || isMakeUp(i)) return;
        misses += 1;
        const next = list.find((_, j) => j > i && !isMakeUp(j)) as Appointment;
        const made = list.find((b) => b.status === 'completed' && gap(a.date, b.date) >= 7 && gap(a.date, b.date) <= 21);
        if (made !== undefined) {
          madeUp += 1;
          expect(gap(made.date, next.date), `${a.id} make-up leaves 30 days before the next visit`).toBeGreaterThanOrEqual(30);
        } else {
          expect(gap(a.date, next.date), `${a.id} has no make-up, so the next visit is close`).toBeLessThan(37);
        }
      });
    }
    expect(kinds.last_visit).toBeGreaterThan(100);
    expect(kinds.window).toBeGreaterThan(20);
    expect(kinds.recall_due).toBeGreaterThan(20);
    expect(checked.prophy).toBeGreaterThan(50);
    expect(checked.perio_maint).toBeGreaterThan(10);
    expect(misses).toBeGreaterThan(100);
    expect(madeUp).toBeGreaterThan(100);
    expect(longest).toBeGreaterThan(900);
    // the window's mix among the visits that are not a patient's last_visit or a make-up: 84 / 7 / 9
    const rhythm = lists.flatMap((l) => l.filter((_, i) => i < l.length - 1 && !(i > 0 && (l[i - 1] as Appointment).status !== 'completed' && gap((l[i - 1] as Appointment).date, (l[i] as Appointment).date) <= 21)));
    const share = (s: Appointment['status']): number => rhythm.filter((a) => a.status === s).length / rhythm.length;
    expect(share('completed')).toBeGreaterThan(0.8);
    expect(share('completed')).toBeLessThan(0.88);
    expect(share('no_show')).toBeGreaterThan(0.04);
    expect(share('no_show')).toBeLessThan(0.1);
    expect(share('cancelled')).toBeGreaterThan(0.06);
    expect(share('cancelled')).toBeLessThan(0.12);
  });

  it("history visits sit in the template's blocks and never overlap per provider or operatory", () => {
    // The template is read from the window's own blocks (Monday to Friday are identical).
    const monday = ds.blocks.filter((b) => b.date === '2026-11-09');
    expect(monday.length).toBeGreaterThan(5);
    const patients = new Map(ds.patients.map((p) => [p.id, p] as const));
    const seen = new Map<string, Appointment[]>();
    let closedDay = 0;
    for (const a of HISTORY) {
      expect(['staff', 'assistant', 'online']).toContain(a.booked_by);
      expect(a.date <= HISTORY_END, `${a.id} before the window`).toBe(true);
      expect(mins(a.end) - mins(a.start)).toBe(DURATION[a.type]);
      const block = monday.find((b) => b.provider_id === a.provider_id && mins(b.start) <= mins(a.start) && mins(a.end) <= mins(b.end));
      expect(block, `${a.id} has a containing block`).toBeDefined();
      expect(block?.operatory_id).toBe(a.operatory_id);
      expect(ALLOWED[block?.kind ?? 'lunch']).toContain(a.type);
      expect((mins(a.start) - mins(block?.start ?? '00:00')) % 30, `${a.id} on the 30-minute grid`).toBe(0);
      // the one exception: a last_visit that falls on a closed day keeps its date
      if (!isWeekday(a.date)) {
        closedDay += 1;
        expect(a.date, `${a.id} on a closed day`).toBe(patients.get(a.patient_id)?.last_visit);
      }
      for (const key of [`p|${a.provider_id}|${a.date}`, `o|${a.operatory_id}|${a.date}`]) seen.set(key, [...(seen.get(key) ?? []), a]);
    }
    for (const list of seen.values()) {
      list.sort((x, y) => mins(x.start) - mins(y.start));
      for (let i = 1; i < list.length; i++) {
        expect(mins((list[i] as Appointment).start)).toBeGreaterThanOrEqual(mins((list[i - 1] as Appointment).end));
      }
    }
    expect(closedDay).toBeGreaterThan(0);
    expect(closedDay).toBeLessThan(HISTORY.length * 0.12);
    // a patient is in one chair a day
    const patientDay = HISTORY.map((a) => `${a.patient_id}|${a.date}`);
    expect(new Set(patientDay).size).toBe(patientDay.length);
  });

  it('numbers history visits in date order and stamps them like the window', () => {
    expect(HISTORY.length).toBeGreaterThan(1000);
    expect(HISTORY.map((a) => a.id)).toEqual(HISTORY.map((_, i) => `apt_h${String(i + 1).padStart(4, '0')}`));
    for (let i = 1; i < HISTORY.length; i++) expect((HISTORY[i] as Appointment).date >= (HISTORY[i - 1] as Appointment).date).toBe(true);
    const patients = new Map(ds.patients.map((p) => [p.id, p] as const));
    for (const a of HISTORY) {
      const p = patients.get(a.patient_id) as (typeof ds.patients)[number];
      expect(a.updated_at).toBe(`${a.date}T23:00:00.000Z`);
      // 3 to 40 days ahead, unless that is before the patient existed: then the day they were created
      // practice-local: stream 78 can move a booking's time to the evening, which is the next UTC day
      const lead = gap(localDay(a.created_at), a.date);
      const clamped = localDay(a.created_at) === p.created_at.slice(0, 10);
      expect(clamped || (lead >= 3 && lead <= 40), `${a.id} created ${lead} days before`).toBe(true);
      if (a.type === 'prophy') {
        // by age on the visit day: a child grown past 14 since is still coded as a child's cleaning back then
        expect(a.procedures, `${a.id} procedures`).toEqual(ageOnDay(p.date_of_birth, a.date) < 14 ? ['D1120'] : ['D1110']);
      }
      if (a.type === 'perio_maint') expect(a.procedures).toEqual(['D4910']);
    }
    // the window keeps its own ids
    expect(ds.appointments.filter((a) => a.id.startsWith('appt_'))).toHaveLength(ds.appointments.length - HISTORY.length);
  });

  it('every recall patient has hygiene history, chained back from where the window leaves off', () => {
    const counts = { last_visit: 0, window: 0, recall_due: 0, newPatients: 0 };
    for (const { seed, today, data } of VARIANTS) {
      const { heads, newPatients } = chainHeads(data, today);
      const hygieneHistory = new Map<string, Appointment[]>();
      for (const a of data.appointments) {
        if (isHistory(a) && HYGIENE.includes(a.type)) hygieneHistory.set(a.patient_id, [...(hygieneHistory.get(a.patient_id) ?? []), a]);
      }
      for (const [id, head] of heads) {
        const list = (hygieneHistory.get(id) ?? []).sort((x, y) => x.date.localeCompare(y.date));
        expect(list.length, `${seed} ${today} ${id} (${head.kind}) has hygiene history`).toBeGreaterThan(0);
        counts[head.kind] += 1;
        const newest = list[list.length - 1] as Appointment;
        if (head.kind === 'last_visit') expect(newest.date).toBe(head.date);
        if (head.kind === 'recall_due') {
          expect(newest.status, `${id} anchor`).toBe('completed');
          expect(Math.abs(gap(newest.date, head.date)), `${id} anchor near recall_due - interval`).toBeLessThanOrEqual(4);
        }
        if (head.kind === 'window') {
          // chained from the window visit (the interval test checks the gaps), not from the pre-window date it replaced:
          // so never two completed hygiene visits days apart
          for (const a of list) if (a.status === 'completed') expect(gap(a.date, head.date), `${a.id} close to the window visit`).toBeGreaterThan(30);
        }
      }
      counts.newPatients += newPatients.size;
    }
    expect(counts.last_visit).toBeGreaterThan(100);
    expect(counts.window).toBeGreaterThan(50);
    expect(counts.recall_due).toBeGreaterThan(50);
  });

  it('a new patient, whose first visit is in the window, has no history at all', () => {
    // read from the window's visits, not from recall_type: the window gives a new patient 'prophy' once seen
    let seen = 0;
    for (const { seed, today, data } of VARIANTS) {
      const { newPatients } = chainHeads(data, today);
      seen += newPatients.size;
      const exam = new Set(data.appointments.filter((a) => !isHistory(a) && a.type === 'new_patient_exam' && a.status === 'completed').map((a) => a.patient_id));
      for (const id of newPatients) expect(exam.has(id), `${id} has a completed new-patient exam`).toBe(true);
      const withHistory = data.appointments.filter((a) => isHistory(a) && newPatients.has(a.patient_id));
      expect(withHistory.map((a) => `${seed} ${today} ${a.patient_id} ${a.type} ${a.date}`)).toEqual([]);
    }
    expect(seen).toBeGreaterThan(10);
  });

  it('a child is coded D1120 for every visit made before the 14th birthday, whatever their age today', () => {
    let grownSince = 0;
    for (const { today, data } of VARIANTS) {
      const born = new Map(data.patients.map((p) => [p.id, p.date_of_birth] as const));
      for (const a of data.appointments) {
        if (!isHistory(a) || a.type !== 'prophy') continue;
        const dob = born.get(a.patient_id) as string;
        const child = ageOnDay(dob, a.date) < 14;
        if (child && ageOnDay(dob, today) >= 14) grownSince += 1;
        expect(a.procedures, `${a.id} at ${ageOnDay(dob, a.date)}`).toEqual(child ? ['D1120'] : ['D1110']);
      }
    }
    expect(grownSince, 'visits of a child who has turned 14 since').toBeGreaterThan(5);
  });

  it('no perio_maint visit is booked before the patient turns 18; those visits are prophies', () => {
    let underage = 0;
    for (const { data } of VARIANTS) {
      const born = new Map(data.patients.map((p) => [p.id, p] as const));
      for (const a of data.appointments) {
        if (!isHistory(a) || !HYGIENE.includes(a.type)) continue;
        const p = born.get(a.patient_id) as (typeof data.patients)[number];
        if (ageOnDay(p.date_of_birth, a.date) >= 18) continue;
        underage += 1;
        expect(a.type, `${a.id} at ${ageOnDay(p.date_of_birth, a.date)}`).toBe('prophy');
      }
    }
    expect(underage, 'hygiene visits before the 18th birthday').toBeGreaterThan(5);
  });

  it("a booking is never stamped before the patient's record exists", () => {
    let clamped = 0;
    for (const { seed, today, data } of VARIANTS) {
      const created = new Map(data.patients.map((p) => [p.id, p.created_at] as const));
      for (const a of data.appointments) {
        if (!isHistory(a)) continue;
        const since = created.get(a.patient_id) as string;
        expect(a.created_at >= since, `${seed} ${today} ${a.id} created ${a.created_at}, patient ${since}`).toBe(true);
        if (a.created_at.slice(0, 10) === since.slice(0, 10)) clamped += 1;
      }
    }
    expect(clamped, 'stamps held at the patient creation day').toBeGreaterThan(5);
  });

  it("stream 78: about 35 % assistant and 5 % online among the last 91 days' bookings, at believable times, deterministic", () => {
    const since = shift(TODAY, -91);
    // A booking made before the cut-off keeps its original 15:00Z stamp; the rest are judged on their local day.
    const recent = ds.appointments.filter((a) => localDay(a.created_at) >= since);
    const older = ds.appointments.filter((a) => localDay(a.created_at) < since);
    expect(recent.length).toBeGreaterThan(300);
    expect(older.length).toBeGreaterThan(300);

    const share = (channel: Appointment['booked_by']): number => recent.filter((a) => a.booked_by === channel).length / recent.length;
    // "about": a few hundred bookings, so a share wanders by two or three points
    expect(share('assistant')).toBeGreaterThan(0.28);
    expect(share('assistant')).toBeLessThan(0.42);
    expect(share('online')).toBeGreaterThan(0.02);
    expect(share('online')).toBeLessThan(0.08);

    // Older bookings, and the staff's own, are exactly as the generator built them: 08:00 practice time, staff.
    for (const a of older) expect(a.booked_by, `${a.id} older`).toBe('staff');
    for (const a of recent.filter((x) => x.booked_by === 'staff')) expect(a.created_at, `${a.id} staff`).toMatch(/T15:00:00\.000Z$/);

    // Times of day, in the practice's own wall clock. The assistant: 40 % after hours (17:00-21:30 or 06:00-07:25), the
    // rest in office hours. Online: anywhere from 06:00 to 22:00.
    const assistant = recent.filter((a) => a.booked_by === 'assistant');
    const afterHours = (m: number): boolean => (m >= 17 * 60 && m <= 21 * 60 + 30) || (m >= 6 * 60 && m <= 7 * 60 + 25);
    for (const a of assistant) {
      const m = localMinute(a.created_at);
      expect(afterHours(m) || (m >= 8 * 60 && m <= 16 * 60 + 59), `${a.id} assistant at ${a.created_at}`).toBe(true);
    }
    const night = assistant.filter((a) => afterHours(localMinute(a.created_at))).length / assistant.length;
    expect(night).toBeGreaterThan(0.3);
    expect(night).toBeLessThan(0.5);
    expect(assistant.some((a) => localMinute(a.created_at) >= 17 * 60)).toBe(true);
    expect(assistant.some((a) => localMinute(a.created_at) < 8 * 60)).toBe(true);
    const online = recent.filter((a) => a.booked_by === 'online');
    for (const a of online) expect(localMinute(a.created_at), `${a.id} online`).toBeGreaterThanOrEqual(6 * 60);
    for (const a of online) expect(localMinute(a.created_at), `${a.id} online`).toBeLessThanOrEqual(22 * 60);
    expect(online.some((a) => localMinute(a.created_at) >= 17 * 60)).toBe(true);
    expect(online.some((a) => localMinute(a.created_at) < 8 * 60)).toBe(true);

    // A marked booking never ends before it began, and keeps its day (the stamp moves within it). The staff's own
    // history can: a visit placed before its patient's record existed is stamped at the record's first day.
    for (const a of recent.filter((x) => x.booked_by !== 'staff')) expect(a.updated_at >= a.created_at, `${a.id} updated before created`).toBe(true);
    expect(recent.every((a) => a.booked_by === 'staff' || localDay(a.created_at) >= since)).toBe(true);
    // updated_at followed created_at where the two began equal: a still-scheduled window booking ends equal.
    expect(assistant.filter((a) => a.status === 'scheduled' && a.updated_at === a.created_at).length).toBeGreaterThan(5);

    // Deterministic: the same seed and day give the same channels and times, another seed does not.
    const again = generateDentrixDataset({ seed: SEED, today: TODAY });
    expect(again.appointments.map((a) => [a.id, a.booked_by, a.created_at, a.updated_at])).toEqual(
      ds.appointments.map((a) => [a.id, a.booked_by, a.created_at, a.updated_at]),
    );
    const other = generateDentrixDataset({ seed: SEED + 1, today: TODAY });
    const channels = (d: DentrixDataset): string => d.appointments.map((a) => a.booked_by[0]).join('');
    expect(channels(other)).not.toBe(channels(ds));
  });

  it('completed treatment items have a completed visit with their code', () => {
    const patients = new Map(ds.patients.map((p) => [p.id, p] as const));
    const claimed = new Set<string>();
    const { newPatients } = chainHeads(ds, TODAY);
    let items = 0;
    let withoutVisit = 0;
    for (const plan of ds.treatment_plans) {
      if (plan.created_on >= shift(TODAY, -21)) continue;
      for (const item of plan.items) {
        if (item.status !== 'completed') continue;
        items += 1;
        const visit = HISTORY.find(
          (a) =>
            !claimed.has(a.id) &&
            a.patient_id === plan.patient_id &&
            a.provider_id === 'prov_ashtiani' &&
            a.procedures.length === 1 &&
            a.procedures[0] === item.cdt_code,
        );
        // A visit later than the patient's last_visit would break "last_visit is the latest completed visit", and
        // last_visit cannot move: an item whose plan is newer than the last visit keeps no visit.
        const last = patients.get(plan.patient_id)?.last_visit ?? null;
        if (newPatients.has(plan.patient_id)) {
          expect(visit, `${item.id} is a new patient's: no history`).toBeUndefined();
          withoutVisit += 1;
          continue;
        }
        if (last === null || last < shift(plan.created_on, 7)) {
          expect(visit, `${item.id} would post-date last_visit`).toBeUndefined();
          withoutVisit += 1;
          continue;
        }
        expect(visit, `${item.id} has a visit`).toBeDefined();
        const v = visit as Appointment;
        claimed.add(v.id);
        expect(v.status).toBe('completed');
        expect(gap(plan.created_on, v.date)).toBeGreaterThanOrEqual(7);
        expect(gap(plan.created_on, v.date)).toBeLessThanOrEqual(60);
        expect(v.date <= HISTORY_END).toBe(true);
        expect(v.date <= last).toBe(true);
        expect([...ALLOWED.major_production, ...ALLOWED.restorative]).toContain(v.type);
      }
    }
    expect(items).toBeGreaterThan(5);
    expect(items - withoutVisit).toBeGreaterThan(5);
  });

  it('the same seed and today give the same history', () => {
    const again = generateDentrixDataset({ seed: SEED, today: TODAY });
    expect(HISTORY.length).toBeGreaterThan(0);
    expect(again.appointments.filter(isHistory)).toEqual(HISTORY);
  });

  it('another seed gives another history', () => {
    expect(HISTORY.length).toBeGreaterThan(0);
    const other = generateDentrixDataset({ seed: SEED + 1, today: TODAY });
    expect(other.appointments.filter(isHistory)).not.toEqual(HISTORY);
  });
});

// -------------------------------------------------------------------------------------------- FD-95 lapsed patients

describe('lapsed patients (FD-95)', () => {
  const WINDOW_START = shift(TODAY, -21);
  const lapsed = looksLapsed(ds, TODAY);

  it('30 overdue patients are lapsed: active, last seen 541–1,000 days ago, nothing booked', () => {
    expect(lapsed).toHaveLength(30);
    const planned = new Set(ds.treatment_plans.map((t) => t.patient_id));
    const waiting = new Set(ds.waitlist.map((w) => w.patient_id));
    const hygiene = byPatient(ds.appointments.filter((a) => isHistory(a) && HYGIENE.includes(a.type)));
    for (const p of lapsed) {
      const last = p.last_visit as string;
      const type = p.recall_type;
      expect(type, `${p.id} keeps a recall type`).not.toBeNull();
      expect(p.status).toBe('active');
      expect(gap(last, TODAY), `${p.id} days since last visit`).toBeGreaterThanOrEqual(541);
      expect(gap(last, TODAY), `${p.id} days since last visit`).toBeLessThanOrEqual(1000);
      expect(gap(p.created_at.slice(0, 10), last), `${p.id} created before last visit`).toBeGreaterThanOrEqual(30);
      expect(p.recall_due, `${p.id} recall_due`).toBe(shift(last, INTERVAL[type as 'prophy' | 'perio_maint']));
      expect((p.recall_due as string) < TODAY, `${p.id} is overdue`).toBe(true);
      expect(ds.appointments.filter((a) => a.patient_id === p.id && a.date >= WINDOW_START), `${p.id} booked in the window`).toEqual([]);
      expect(planned.has(p.id), `${p.id} has a plan`).toBe(false);
      expect(waiting.has(p.id), `${p.id} is on the waitlist`).toBe(false);
      const list = hygiene.get(p.id) ?? [];
      const newest = list[list.length - 1] as Appointment;
      expect(newest.date, `${p.id} hygiene history ends on last_visit`).toBe(last);
      expect(newest.status).toBe('completed');
      expect(ds.appointments.filter((a) => a.patient_id === p.id && a.date > last)).toEqual([]);
    }
    // spread over the range, not clustered at one end
    const ago = lapsed.map((p) => gap(p.last_visit as string, TODAY));
    expect(Math.max(...ago) - Math.min(...ago)).toBeGreaterThan(200);
  });

  it('lapsing leaves everyone else byte-identical', () => {
    // Computed on main at 04e8725, before this change: a build of that commit (`pnpm --filter server build`), run in
    // server/, with the 30 patients this change lapses taken out (their ids are LAPSED_IDS, listed below). The other
    // tables are as that commit makes them; the hash is of the same dataset as FD-91's, minus those 30 patients:
    //   node --input-type=module -e "import { createHash } from 'node:crypto';
    //     import { generateDentrixDataset } from './dist/mocks/dentrix/generate.js';
    //     const gone = new Set(LAPSED_IDS);
    //     const ds = generateDentrixDataset({ seed: 20261110, today: '2026-11-10' });
    //     const json = JSON.stringify({ ...ds, patients: ds.patients.filter((p) => !gone.has(p.id)),
    //       appointments: ds.appointments.filter((a) => !a.id.startsWith('apt_h')) });
    //     console.log(createHash('sha256').update(json).digest('hex'));"
    // LAPSED_IDS = pat_0001 pat_0037 pat_0041 pat_0043 pat_0080 pat_0084 pat_0096 pat_0100 pat_0146 pat_0154 pat_0155
    //   pat_0164 pat_0198 pat_0202 pat_0220 pat_0224 pat_0238 pat_0283 pat_0311 pat_0319 pat_0327 pat_0341 pat_0343
    //   pat_0345 pat_0349 pat_0351 pat_0356 pat_0365 pat_0369 pat_0392
    // Recomputed again for FD-78's stream 78, the same way (see BEFORE_FD91): nothing but the recent bookings' channel and stamps moved.
    const BEFORE_FD95 = 'c6790b8b213805fefea637e1a4e6d3f160ddfa162b8a6d08f8c9a55a31f7b8af';
    expect(lapsed).toHaveLength(30);
    const gone = new Set(lapsed.map((p) => p.id));
    const rest = JSON.stringify({
      ...ds,
      patients: ds.patients.filter((p) => !gone.has(p.id)),
      appointments: ds.appointments.filter((a) => !isHistory(a)),
      // FD-75's photo consents, a stream of their own, are not in the pin
      documents: ds.documents.filter((d) => d.title !== PHOTO_CONSENT),
    });
    expect(createHash('sha256').update(rest).digest('hex')).toBe(BEFORE_FD95);
  });

  it('no other patient looks lapsed', () => {
    // across seeds and dates, and also by the Dormant filter's wider reading: nothing live from today on
    for (const { seed, today, data } of VARIANTS) {
      const looks = looksLapsed(data, today);
      expect(looks, `${seed} ${today}`).toHaveLength(30);
      const live = new Set(data.appointments.filter((a) => a.date >= today && a.status !== 'cancelled' && a.status !== 'no_show').map((a) => a.patient_id));
      const dormant = data.patients.filter((p) => p.status === 'active' && p.last_visit !== null && p.last_visit < shift(today, -540) && !live.has(p.id));
      expect(dormant.map((p) => p.id).sort(), `${seed} ${today} dormant`).toEqual(looks.map((p) => p.id).sort());
      // the 365-days-late rule still holds for everyone who is not lapsed
      const lapsedIds = new Set(looks.map((p) => p.id));
      for (const p of data.patients) {
        if (lapsedIds.has(p.id) || p.recall_due === null || p.recall_due >= today) continue;
        expect(p.status === 'inactive', `${p.id} is inactive exactly when 365 or more days late`).toBe(gap(p.recall_due, today) >= 365);
      }
    }
  });

  // The draw order and each patient's day offset depend on the seed alone; whether a patient is eligible depends on
  // the window, so another date keeps most of the picks, not every one.
  const first = new Set(lapsed.map((p) => p.id));
  const created = (id: string): string => (ds.patients.find((p) => p.id === id) as { created_at: string }).created_at.slice(0, 10);

  it.each(['2026-11-17', '2026-12-01'])('the same seed picks the same lapsed patients on another date: %s', (today) => {
    const later = generateDentrixDataset({ seed: SEED, today });
    const picked = looksLapsed(later, today);
    expect(picked, today).toHaveLength(30);
    const shared = picked.filter((p) => first.has(p.id));
    expect(shared.length, `${today} shares the first date's picks`).toBeGreaterThanOrEqual(10);
    // a patient created long enough ago keeps the same day offset
    const settled = shared.filter((p) => gap(created(p.id), TODAY) >= 1030);
    expect(settled.length).toBeGreaterThan(0);
    for (const p of settled) {
      const before = lapsed.find((q) => q.id === p.id) as { last_visit: string | null };
      expect(gap(p.last_visit as string, today), `${p.id} offset`).toBe(gap(before.last_visit as string, TODAY));
    }
  });

  it('a different seed picks other people', () => {
    const other = generateDentrixDataset({ seed: SEED + 1, today: TODAY });
    expect(looksLapsed(other, TODAY).filter((p) => first.has(p.id)).length).toBeLessThan(10);
  });
});

describe('invented names', () => {
  it('lists at least 120 distinct first and last names, none of them the staff', () => {
    expect(new Set(FIRST_NAMES).size).toBeGreaterThanOrEqual(120);
    expect(new Set(LAST_NAMES).size).toBeGreaterThanOrEqual(120);
    // The staff's words come from the install seed, so none is typed here to prove the generator leaves it out.
    const staffWords = [...new Set(ATLANTIC_STAFF.flatMap((m) => [m.first_name, m.last_name]).filter((w) => w !== '' && w !== 'Dr.').map((w) => w.toLowerCase()))];
    expect(staffWords.length).toBeGreaterThanOrEqual(6);
    const reserved = [...staffWords, 'dana', 'marisol', 'atlantic'];
    for (const n of [...FIRST_NAMES, ...LAST_NAMES]) {
      expect(n).toMatch(/^[A-Z][a-z]+$/);
      expect(reserved).not.toContain(n.toLowerCase());
    }
  });
});

describe('the whole generated dataset is pinned (FD-113)', () => {
  // Re-pinned for FD-78's stream 78 (the last 91 days' bookings: booked_by, created_at, and updated_at where it began equal);
  // the old and new datasets were diffed field by field first, and nothing else moved.
  const PINS: ReadonlyArray<readonly [number, string, string]> = [
    [20261110, '2026-11-10', '232d20012a640a08e5f656469a33848b1b5cd25c56a9b8cc61befd9ccfc09798'],
    [20261110, '2026-11-14', '086b685fea1d15b07cc791219a5a0dc7747b48ae48b06751857d7bb6c421fe08'],
    [20261110, '2026-11-15', '735930603ec4ba93deaf37f78bad49f85ba54c71c8a74ba5e9149e750f1224e5'],
    [20261110, '2026-12-01', '6bd730e4a91ec7475a94111eca6f76cadf6ab82bd364d242ed76c49cf7af48ff'],
    [20261110, '2027-01-01', '59f44e1180a51404013dd3000051fe8bcf23c6e513f644d7476226e71ea60627'],
    [3, '2026-11-14', 'd9e9b9725f2e5cfe3fea583f79c993d018b474289d9c4eda925c861a7568fbd2'],
  ];
  it.each(PINS)('seed %i on %s hashes to its pin', (seed, today, pin) => {
    // FD-75 appends photo consents from a stream of their own (derive(seed, 31)); the pins are of everything else, so
    // they show that adding them moved nothing.
    const data = generateDentrixDataset({ seed, today });
    const hash = createHash('sha256').update(JSON.stringify({ ...data, documents: data.documents.filter((d) => d.title !== PHOTO_CONSENT) })).digest('hex');
    expect(hash).toBe(pin);
  });
});
