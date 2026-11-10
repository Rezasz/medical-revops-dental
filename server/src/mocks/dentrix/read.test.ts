import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  PatientSummary,
  PMS_TOOLS,
  type Appointment,
  type Balance,
  type DentrixDataset,
  type Patient,
  type PmsToolName,
  type ScheduleBlock,
  type TreatmentPlan,
  type WaitlistEntry,
} from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { generateDentrixDataset } from './generate.js';
import { dentrixModule } from './module.js';

const TODAY = '2026-11-10'; // a Tuesday
const SEED = 20261110;
const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });

// ------------------------------------------------------------------------------------------------ harness

type In<N extends PmsToolName> = z.input<(typeof PMS_TOOLS)[N]['input']>;
type Out<N extends PmsToolName> = z.infer<(typeof PMS_TOOLS)[N]['output']>;

/** Practice time (America/Phoenix is UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): number => Date.parse(`${date}T${time}:00-07:00`);

interface Session {
  m: RunningMocks;
  /** Moves the mocks' clock (the test's own clock module) to a time on `date` in Phoenix. */
  clock(time: string, date?: string): void;
  call<N extends PmsToolName>(name: N, args: In<N>): Promise<Out<N>>;
  /** The answer exactly as sent (`structuredContent`), not parsed: parsing strips keys the contract does not list. */
  raw(name: PmsToolName, args: unknown): Promise<unknown>;
  fail(name: PmsToolName, args: unknown): Promise<{ code: string; message: string }>;
}

const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

async function boot(env?: Record<string, string>): Promise<Session> {
  let at = phoenix(TODAY, '10:00');
  setClockForTests(() => at);
  const m = await startMocks({ modules: [dentrixModule], seed: SEED, ...(env ? { env } : {}) });
  running.push(m);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/dentrix`), {
      requestInit: { headers: { authorization: `Bearer ${m.token('dentrix')}` } },
    }),
  );
  clients.push(client);
  return {
    m,
    clock(time, date = TODAY) {
      at = phoenix(date, time);
    },
    async call(name, args) {
      const def = PMS_TOOLS[name];
      expect(def, `${name} is in the contract`).toBeDefined();
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} answered with ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      return def.output.parse(result.structuredContent) as Out<typeof name>;
    },
    async raw(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} answered with ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      return result.structuredContent;
    },
    async fail(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      return result.structuredContent as { code: string; message: string };
    },
  };
}

// ------------------------------------------------------------------------------------------------ fixtures

const must = <T>(v: T | null | undefined): T => {
  if (v === undefined || v === null) throw new Error('unexpected missing value');
  return v;
};
const mins = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const byId = <T extends { id: string }>(xs: readonly T[]): string[] => xs.map((x) => x.id).sort();

// Invented people only.
function patient(id: string, over: Partial<Patient> = {}): Patient {
  return {
    id,
    first_name: 'Tessa',
    last_name: 'Testwell',
    date_of_birth: '1980-01-02',
    phone: null,
    email: null,
    household_id: null,
    preferred_channel: 'email',
    preferred_language: 'en',
    contact_prefs: { sms: false, email: true, phone: false },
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

function appointment(id: string, patient_id: string, date: string, start: string, over: Partial<Appointment> = {}): Appointment {
  return {
    id,
    patient_id,
    provider_id: 'prov_ashtiani',
    operatory_id: 'op_1',
    date,
    start,
    end: hhmm(mins(start) + 30),
    type: 'consult',
    procedures: ['D9310'],
    status: 'scheduled',
    booked_by: 'staff',
    note: null,
    created_at: '2026-11-01T15:00:00.000Z',
    updated_at: '2026-11-01T15:00:00.000Z',
    ...over,
  };
}

const summary = (p: Patient) => ({
  id: p.id,
  first_name: p.first_name,
  last_name: p.last_name,
  date_of_birth: p.date_of_birth,
  phone: p.phone,
  email: p.email,
  household_id: p.household_id,
});

// ------------------------------------------------------------------------------------------------ seeding

describe('the mock Dentrix store', () => {
  it('is seeded on first boot and again on reset', async () => {
    const s = await boot();
    expect(s.m.store.list('patient')).toEqual([...ds.patients].sort((a, b) => a.id.localeCompare(b.id)));
    expect(s.m.store.list('appointment')).toHaveLength(ds.appointments.length);
    expect(s.m.store.list('block')).toHaveLength(ds.blocks.length);
    expect(s.m.store.list('practice')).toHaveLength(1);

    const victim = must(ds.patients[0]);
    s.m.store.put('patient', victim.id, { ...victim, first_name: 'Changed' });
    s.m.store.remove('appointment', must(ds.appointments[0]).id);
    const res = await fetch(`${s.m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${s.m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(s.m.store.get<Patient>('patient', victim.id)?.first_name).toBe(victim.first_name);
    expect(s.m.store.list('appointment')).toHaveLength(ds.appointments.length);
  });

  it('is not reseeded when it already holds a practice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dentrix-reboot-'));
    try {
      const first = await boot({ MOCKS_DATA_DIR: dir });
      const victim = must(ds.patients[0]);
      first.m.store.put('patient', victim.id, { ...victim, first_name: 'Kept' });
      await clients.pop()?.close();
      await running.pop()?.close();

      const second = await boot({ MOCKS_DATA_DIR: dir });
      expect(second.m.store.get<Patient>('patient', victim.id)?.first_name).toBe('Kept');
      const again = await second.call('get_patient', { patient_id: victim.id });
      expect(again.patient.first_name).toBe('Kept');
    } finally {
      await clients.pop()?.close();
      await running.pop()?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves the practice, providers and operatories as seeded', async () => {
    const s = await boot();
    expect((await s.call('get_practice', {})).practice).toEqual(ds.practice);
    expect((await s.call('list_providers', {})).providers).toEqual(ds.providers);
    expect((await s.call('list_operatories', {})).operatories).toEqual(ds.operatories);
  });
});

// ------------------------------------------------------------------------------------------------ patients

describe('find_patient', () => {
  it('by a shared number returns the whole household', async () => {
    const s = await boot();
    const member = must(ds.patients.find((p) => p.household_id !== null && p.phone !== null));
    const phone = must(member.phone);
    const sharing = ds.patients.filter((p) => p.phone === member.phone);
    expect(sharing.length).toBeGreaterThanOrEqual(2);
    const household = ds.patients.filter((p) => p.household_id === member.household_id);
    expect(byId(sharing)).toEqual(byId(household)); // the dataset's own promise: one number per household

    const found = await s.call('find_patient', { phone });
    expect(found.matches.map((p) => p.id)).toEqual(byId(household));
    expect(found.matches).toContainEqual(summary(member)); // exactly the summary fields
    expect(found.matches.every((p) => p.household_id === member.household_id)).toBe(true);

    // every given field must match: the number plus a first name narrows to that person
    const one = await s.call('find_patient', { phone, first_name: member.first_name.toUpperCase() });
    expect(one.matches.length).toBeGreaterThanOrEqual(1);
    expect(one.matches.length).toBeLessThan(found.matches.length + 1);
    expect(one.matches.every((p) => p.first_name === member.first_name && p.phone === member.phone)).toBe(true);
    expect(one.matches.map((p) => p.id)).toContain(member.id);

    expect((await s.call('find_patient', { phone: '+16025559999' })).matches).toEqual([]);
  });

  it('find_patient sends exactly the summary fields', async () => {
    const s = await boot();
    const member = must(ds.patients.find((p) => p.household_id !== null && p.phone !== null));
    const wanted = Object.keys(PatientSummary.shape).sort();
    expect(wanted.length).toBeLessThan(Object.keys(member).length); // the summary really is narrower than a record
    // the raw answer, not the parsed one: a handler that sends whole records would still parse down to the summary
    for (const args of [{ phone: member.phone as string }, { first_name: member.first_name, last_name: member.last_name }]) {
      const raw = (await s.raw('find_patient', args)) as { matches: Record<string, unknown>[] };
      expect(raw.matches.length).toBeGreaterThanOrEqual(1);
      for (const p of raw.matches) expect(Object.keys(p).sort()).toEqual(wanted);
    }
  });

  it('matches names and date of birth regardless of case and accents', async () => {
    const s = await boot();
    s.m.store.put('patient', 'pat_t001', patient('pat_t001', { first_name: 'Zoë', last_name: 'Ångström-Testwell', date_of_birth: '1990-02-03', email: 'Zoe.Angstrom@Example.com' }));
    s.m.store.put('patient', 'pat_t002', patient('pat_t002', { first_name: 'Jose', last_name: 'Nunez-Testwell', date_of_birth: '1985-07-08' }));

    const ids = async (args: In<'find_patient'>): Promise<string[]> => (await s.call('find_patient', args)).matches.map((p) => p.id);
    expect(await ids({ first_name: 'ZOE', last_name: 'angstrom-testwell' })).toEqual(['pat_t001']);
    expect(await ids({ first_name: 'zoë', last_name: 'ÅNGSTRÖM-TESTWELL', date_of_birth: '1990-02-03' })).toEqual(['pat_t001']);
    expect(await ids({ last_name: 'Ángström-testwell' })).toEqual(['pat_t001']);
    expect(await ids({ email: 'ZOE.ANGSTROM@EXAMPLE.COM' })).toEqual(['pat_t001']);
    expect(await ids({ first_name: 'JOSÉ', last_name: 'Núñez-Testwell' })).toEqual(['pat_t002']);
    expect(await ids({ first_name: ' jose ' })).toEqual(['pat_t002']);
    // a wrong date of birth, or half a name, is not a match
    expect(await ids({ first_name: 'Zoe', last_name: 'Angstrom-Testwell', date_of_birth: '1990-02-04' })).toEqual([]);
    expect(await ids({ first_name: 'Zo' })).toEqual([]);
    expect(await ids({ date_of_birth: '1985-07-08', first_name: 'Zoe' })).toEqual([]);
  });

  it('returns at most ten, ordered by id', async () => {
    const s = await boot();
    for (let i = 12; i >= 1; i--) {
      const id = `pat_t1${String(i).padStart(2, '0')}`;
      s.m.store.put('patient', id, patient(id, { phone: '+16025559977', household_id: 'hh_t1' }));
    }
    const found = await s.call('find_patient', { phone: '+16025559977' });
    expect(found.matches.map((p) => p.id)).toEqual(Array.from({ length: 10 }, (_, k) => `pat_t1${String(k + 1).padStart(2, '0')}`));
  });

  it('needs at least one field', async () => {
    const s = await boot();
    expect((await s.fail('find_patient', {})).code).toBe('invalid_args');
    expect((await s.fail('find_patient', { first_name: '   ' })).code).toBe('invalid_args');
    expect((await s.fail('find_patient', { phone: '6025550142' })).code).toBe('invalid_args'); // E.164 only
    expect((await s.fail('find_patient', { nickname: 'Tess' })).code).toBe('invalid_args'); // a typo must not drop a filter
  });
});

describe('get_patient_overview', () => {
  it('gathers visits, open plans, balance and waitlist', async () => {
    const s = await boot();
    const st = s.m.store;
    st.put('patient', 'pat_t200', patient('pat_t200'));
    st.put('patient', 'pat_t201', patient('pat_t201'));
    st.put('patient', 'pat_t202', patient('pat_t202'));

    // 12 coming up, one of them cancelled, one earlier today (still "from today"); 25 behind us
    const future = Array.from({ length: 12 }, (_, k) =>
      appointment(`appt_t2f${String(k).padStart(2, '0')}`, 'pat_t200', addDays(TODAY, k + 1), '09:00'),
    );
    const todayEarly = appointment('appt_t2today', 'pat_t200', TODAY, '08:00', { status: 'confirmed' });
    const cancelled = appointment('appt_t2cancel', 'pat_t200', addDays(TODAY, 1), '14:00', { status: 'cancelled' });
    const past = Array.from({ length: 25 }, (_, k) =>
      appointment(`appt_t2p${String(k).padStart(2, '0')}`, 'pat_t200', addDays(TODAY, -(k + 1)), '09:00', { status: k === 3 ? 'no_show' : 'completed' }),
    );
    // FD-91's history ids (apt_h...) sort after appt_ ids: order is by date and start, the id only breaks a tie
    const tie = appointment('apt_ht2tie', 'pat_t200', addDays(TODAY, 1), '09:00');
    const lateYesterday = appointment('apt_ht2late', 'pat_t200', addDays(TODAY, -1), '14:00', { status: 'completed' });
    const others = appointment('appt_t2other', 'pat_t201', addDays(TODAY, 2), '09:00');
    for (const a of [...future, todayEarly, cancelled, tie, lateYesterday, ...past, others]) st.put('appointment', a.id, a);

    const plan = (id: string, patient_id: string, status: TreatmentPlan['status']): TreatmentPlan => ({ id, patient_id, created_on: '2026-10-01', status, items: [] });
    st.put('treatment_plan', 'tp_t200a', plan('tp_t200a', 'pat_t200', 'open'));
    st.put('treatment_plan', 'tp_t200b', plan('tp_t200b', 'pat_t200', 'open'));
    st.put('treatment_plan', 'tp_t200c', plan('tp_t200c', 'pat_t200', 'closed'));
    st.put('treatment_plan', 'tp_t201a', plan('tp_t201a', 'pat_t201', 'open'));
    const balance: Balance = { patient_id: 'pat_t200', as_of: TODAY, total_cents: 12_500, aging: { d0_30: 12_500, d31_60: 0, d61_90: 0, d90_plus: 0 } };
    st.put('balance', 'pat_t200', balance);
    const wl = (id: string, patient_id: string): WaitlistEntry => ({
      id, patient_id, appointment_type: 'prophy', provider_id: null, preferred_days: ['mon'], preferred_from: null, preferred_to: null,
      emergency: false, created_at: '2026-11-01T10:00:00.000Z', note: null,
    });
    st.put('waitlist', 'wl_t200a', wl('wl_t200a', 'pat_t200'));
    st.put('waitlist', 'wl_t200b', wl('wl_t200b', 'pat_t200'));
    st.put('waitlist', 'wl_t201a', wl('wl_t201a', 'pat_t201'));
    for (const [id, pid] of [['doc_t200a', 'pat_t200'], ['doc_t200b', 'pat_t200'], ['doc_t200c', 'pat_t200'], ['doc_t201a', 'pat_t201']] as const) {
      st.put('document', id, { id, patient_id: pid, kind: 'xray', title: 'Bitewing X-rays', created_on: '2026-09-01' });
    }

    const o = await s.call('get_patient_overview', { patient_id: 'pat_t200' });
    expect(o.patient.id).toBe('pat_t200');
    // not cancelled, from today, soonest first, at most 10
    expect(o.upcoming.map((a) => a.id)).toEqual(['appt_t2today', must(future[0]).id, 'apt_ht2tie', ...future.slice(1, 8).map((a) => a.id)]);
    // before today, newest first, at most 20
    expect(o.recent.map((a) => a.id)).toEqual(['apt_ht2late', ...past.slice(0, 19).map((a) => a.id)]);
    expect(o.recent.find((a) => a.id === 'appt_t2p03')?.status).toBe('no_show');
    expect(o.recent.some((a) => a.id === 'appt_t2p19')).toBe(false);
    expect(byId(o.open_plans)).toEqual(['tp_t200a', 'tp_t200b']);
    expect(o.balance).toEqual(balance);
    expect(byId(o.waitlist)).toEqual(['wl_t200a', 'wl_t200b']);
    expect(o.documents_count).toBe(3);

    const empty = await s.call('get_patient_overview', { patient_id: 'pat_t202' });
    expect(empty).toMatchObject({ upcoming: [], recent: [], open_plans: [], balance: null, waitlist: [], documents_count: 0 });
    expect(empty.patient.id).toBe('pat_t202');
  });
});

describe('list_patients', () => {
  it('pages without gaps or repeats, and updated_since narrows it', async () => {
    const s = await boot();
    const expected = [...ds.patients].sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.id.localeCompare(b.id));
    expect(expected.length).toBeGreaterThan(100);

    // a page size that divides nothing, so the last page is short and ties on updated_at straddle page edges
    const got: Patient[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await s.call('list_patients', { limit: 37, ...(cursor ? { cursor } : {}) });
      expect(page.patients.length).toBeLessThanOrEqual(37);
      got.push(...page.patients);
      cursor = page.next_cursor ?? undefined;
      pages++;
      expect(pages).toBeLessThan(100);
    } while (cursor);
    expect(got.map((p) => p.id)).toEqual(expected.map((p) => p.id));
    expect(new Set(got.map((p) => p.id)).size).toBe(got.length);

    // the default page is 100; a page that holds everything has no next cursor; the cap is 200
    const first = await s.call('list_patients', {});
    expect(first.patients).toHaveLength(100);
    expect(first.next_cursor).not.toBeNull();
    const all = await s.call('list_patients', { limit: 200 });
    expect(all.patients).toHaveLength(200);
    const rest = await s.call('list_patients', { limit: 200, cursor: must(all.next_cursor) });
    const rest2 = rest.next_cursor ? await s.call('list_patients', { limit: 200, cursor: rest.next_cursor }) : null;
    expect(all.patients.length + rest.patients.length + (rest2?.patients.length ?? 0)).toBe(expected.length);
    expect(rest2?.next_cursor ?? null).toBeNull();
    expect((await s.fail('list_patients', { limit: 201 })).code).toBe('invalid_args');
    expect((await s.fail('list_patients', { limit: 0 })).code).toBe('invalid_args');
    expect((await s.fail('list_patients', { cursor: 'not-a-cursor' })).code).toBe('invalid_args');

    // updated_since: inclusive, and it follows a patient that changes
    const mid = must(expected[Math.floor(expected.length / 2)]).updated_at;
    const since = await s.call('list_patients', { updated_since: mid, limit: 200 });
    const wanted = expected.filter((p) => Date.parse(p.updated_at) >= Date.parse(mid));
    expect(since.patients.map((p) => p.id)).toEqual(wanted.map((p) => p.id).slice(0, 200));
    expect(since.patients.every((p) => Date.parse(p.updated_at) >= Date.parse(mid))).toBe(true);

    const changed = patient('pat_t300', { updated_at: '2030-01-01T00:00:00.000Z' });
    s.m.store.put('patient', changed.id, changed);
    const latest = await s.call('list_patients', { updated_since: '2029-01-01T00:00:00Z' });
    expect(latest.patients.map((p) => p.id)).toEqual(['pat_t300']);
    expect(latest.next_cursor).toBeNull();
    const exact = await s.call('list_patients', { updated_since: '2030-01-01T00:00:00.000Z' });
    expect(exact.patients.map((p) => p.id)).toEqual(['pat_t300']);
    expect((await s.call('list_patients', { updated_since: '2031-01-01T00:00:00Z' })).patients).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ the schedule

describe('list_appointments', () => {
  const order = (xs: readonly Appointment[]): string[] => xs.map((a) => `${a.date} ${a.start}`);

  it('filters by range, provider and status, and refuses a span over 62 days', async () => {
    const s = await boot();
    const from = TODAY;
    const to = addDays(TODAY, 3);
    const inRange = ds.appointments.filter((a) => a.date >= from && a.date <= to);
    expect(inRange.length).toBeGreaterThan(5);

    const all = await s.call('list_appointments', { from, to });
    expect(byId(all.appointments)).toEqual(byId(inRange));
    expect(order(all.appointments)).toEqual([...order(all.appointments)].sort());
    expect(all.appointments.some((a) => a.date === from)).toBe(true);
    expect(all.appointments.some((a) => a.date === to)).toBe(true); // inclusive at both ends

    const mine = await s.call('list_appointments', { from, to, provider_id: 'prov_sales' });
    expect(byId(mine.appointments)).toEqual(byId(inRange.filter((a) => a.provider_id === 'prov_sales')));
    expect(mine.appointments.length).toBeGreaterThan(0);

    const week = ds.appointments.filter((a) => a.date >= addDays(TODAY, -14) && a.date <= TODAY);
    const statuses = await s.call('list_appointments', { from: addDays(TODAY, -14), to: TODAY, statuses: ['no_show', 'cancelled'] });
    expect(byId(statuses.appointments)).toEqual(byId(week.filter((a) => a.status === 'no_show' || a.status === 'cancelled')));
    expect(statuses.appointments.length).toBeGreaterThan(0);

    const target = must(inRange[0]);
    const forPatient = await s.call('list_appointments', { from: addDays(TODAY, -21), to: addDays(TODAY, 21), patient_id: target.patient_id });
    expect(forPatient.appointments.length).toBeGreaterThan(0);
    expect(forPatient.appointments.every((a) => a.patient_id === target.patient_id)).toBe(true);
    expect(byId(forPatient.appointments)).toEqual(
      byId(ds.appointments.filter((a) => a.patient_id === target.patient_id && a.date >= addDays(TODAY, -21) && a.date <= addDays(TODAY, 21))),
    );

    const combined = await s.call('list_appointments', { from, to, provider_id: 'prov_ashtiani', statuses: ['confirmed'] });
    expect(byId(combined.appointments)).toEqual(byId(inRange.filter((a) => a.provider_id === 'prov_ashtiani' && a.status === 'confirmed')));

    // 62 days is the longest span; 63 is refused, so is a backwards or malformed range
    const longest = await s.call('list_appointments', { from: TODAY, to: addDays(TODAY, 62) });
    expect(byId(longest.appointments)).toEqual(byId(ds.appointments.filter((a) => a.date >= TODAY && a.date <= addDays(TODAY, 62))));
    expect((await s.fail('list_appointments', { from: TODAY, to: addDays(TODAY, 63) })).code).toBe('invalid_args');
    expect((await s.fail('list_appointments', { from: TODAY, to: addDays(TODAY, -1) })).code).toBe('invalid_args');
    expect((await s.fail('list_appointments', { from: '2026-13-01', to: '2026-13-02' })).code).toBe('invalid_args');
    expect((await s.fail('list_appointments', { from: TODAY, to: TODAY, statuses: [] })).code).toBe('invalid_args');
  });
});

// An independent copy of spec §6.7's ideal day.
const TEMPLATE = [
  ['prov_ashtiani', 'op_1', '08:00', '10:00', 'major_production', null],
  ['prov_ashtiani', 'op_1', '10:00', '11:00', 'restorative', null],
  ['prov_ashtiani', 'op_1', '11:00', '12:00', 'emergency_reserve', '13:00'],
  ['prov_ashtiani', 'op_1', '12:00', '13:00', 'lunch', null],
  ['prov_ashtiani', 'op_1', '13:00', '15:00', 'major_production', null],
  ['prov_ashtiani', 'op_1', '15:00', '16:00', 'emergency_reserve', '13:00'],
  ['prov_sales', 'op_hyg', '07:30', '12:00', 'hygiene', null],
  ['prov_sales', 'op_hyg', '12:00', '13:00', 'lunch', null],
  ['prov_sales', 'op_hyg', '13:00', '16:30', 'hygiene', null],
] as const;

describe('list_schedule_blocks', () => {
  it('follows the template', async () => {
    const s = await boot();
    const monday = '2026-11-09';
    const sunday = '2026-11-15';
    const week = await s.call('list_schedule_blocks', { from: monday, to: sunday });
    expect(week.blocks).toHaveLength(5 * TEMPLATE.length);
    for (const day of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']) {
      const rows = week.blocks.filter((b) => b.date === day);
      const shape = (xs: readonly { provider_id: string; operatory_id: string; start: string; end: string; kind: string; hold_until: string | null }[]) =>
        xs.map((b) => [b.provider_id, b.operatory_id, b.start, b.end, b.kind, b.hold_until]).sort((a, c) => String(a).localeCompare(String(c)));
      expect(shape(rows)).toEqual(shape(TEMPLATE.map(([provider_id, operatory_id, start, end, kind, hold_until]) => ({ provider_id, operatory_id, start, end, kind, hold_until }))));
    }
    expect(week.blocks.filter((b) => b.date === '2026-11-14' || b.date === sunday)).toEqual([]); // closed on weekends
    const ordered = week.blocks.map((b) => `${b.date} ${b.start}`);
    expect(ordered).toEqual([...ordered].sort());

    const hygiene = await s.call('list_schedule_blocks', { from: monday, to: sunday, provider_id: 'prov_sales' });
    expect(hygiene.blocks).toHaveLength(5 * 3);
    expect(hygiene.blocks.every((b: ScheduleBlock) => b.provider_id === 'prov_sales' && b.operatory_id === 'op_hyg')).toBe(true);

    expect((await s.call('list_schedule_blocks', { from: TODAY, to: addDays(TODAY, 31) })).blocks.length).toBeGreaterThan(0);
    expect((await s.fail('list_schedule_blocks', { from: TODAY, to: addDays(TODAY, 32) })).code).toBe('invalid_args');
  });
});

/**
 * Free time worked out minute by minute, a different way from the tool's interval arithmetic: a minute of a
 * non-lunch block is free unless it has passed or any live appointment of that provider or operatory covers it.
 */
function freeModel(
  blocks: readonly ScheduleBlock[],
  appts: readonly Appointment[],
  q: { from: string; to: string; nowDate: string; nowMin: number; min: number; provider?: string; kinds?: readonly string[] },
): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === 'lunch' || b.date < q.from || b.date > q.to || b.date < q.nowDate) continue;
    if (q.provider && b.provider_id !== q.provider) continue;
    if (q.kinds && !q.kinds.includes(b.kind)) continue;
    const busy = appts.filter((a) => a.status !== 'cancelled' && a.date === b.date && (a.provider_id === b.provider_id || a.operatory_id === b.operatory_id));
    let run: number | null = null;
    const flush = (end: number): void => {
      if (run !== null && end - run >= q.min) out.push(`${b.id} ${hhmm(run)}-${hhmm(end)}`);
      run = null;
    };
    for (let m = mins(b.start); m < mins(b.end); m++) {
      const free = !(b.date === q.nowDate && m < q.nowMin) && !busy.some((a) => m >= mins(a.start) && m < mins(a.end));
      if (free) run ??= m;
      else flush(m);
    }
    flush(mins(b.end));
  }
  return out.sort();
}

describe('get_availability', () => {
  const key = (f: { block_id: string; start: string; end: string }): string => `${f.block_id} ${f.start}-${f.end}`;

  it('never overlaps an appointment or lunch, reports holds, and drops time already past today', async () => {
    const s = await boot();
    const range = { from: addDays(TODAY, -1), to: addDays(TODAY, 4) };
    const blockOf = new Map(ds.blocks.map((b) => [b.id, b] as const));

    for (const [time, nowMin] of [['10:00', 600], ['14:20', 860], ['16:45', 1005]] as const) {
      s.clock(time);
      const free = (await s.call('get_availability', range)).free;
      const model = freeModel(ds.blocks, ds.appointments, { ...range, nowDate: TODAY, nowMin, min: 15 });
      expect(free.map(key).sort(), `at ${time}`).toEqual(model);
      expect(free.length > 0 || time === '16:45').toBe(true);

      for (const f of free) {
        const block = must(blockOf.get(f.block_id));
        expect(f.block_kind).not.toBe('lunch');
        expect(f).toMatchObject({ provider_id: block.provider_id, operatory_id: block.operatory_id, date: block.date, block_kind: block.kind, hold_until: block.hold_until });
        expect(f.start >= block.start && f.end <= block.end && f.start < f.end).toBe(true);
        expect(f.date >= TODAY).toBe(true); // yesterday is gone
        if (f.date === TODAY) expect(mins(f.start)).toBeGreaterThanOrEqual(nowMin);
        for (const a of ds.appointments) {
          if (a.status === 'cancelled' || a.date !== f.date) continue;
          if (a.provider_id !== f.provider_id && a.operatory_id !== f.operatory_id) continue;
          expect(a.end <= f.start || a.start >= f.end, `${f.block_id} ${f.start}-${f.end} vs ${a.id}`).toBe(true);
        }
      }
      if (time === '10:00') {
        // the demo's held reserve: free time inside an emergency block carries its hold
        const held = free.filter((f) => f.block_kind === 'emergency_reserve');
        expect(held.length).toBeGreaterThan(0);
        expect(held.every((f) => f.hold_until === '13:00')).toBe(true);
        expect(free.filter((f) => f.block_kind !== 'emergency_reserve').every((f) => f.hold_until === null)).toBe(true);
      }
      if (time === '16:45') expect(free.filter((f) => f.date === TODAY)).toEqual([]); // after closing
    }
  });

  it('filters by provider, block kind and minimum length, and refuses a span over 14 days', async () => {
    const s = await boot();
    const range = { from: TODAY, to: addDays(TODAY, 3) };
    const base = { ...range, nowDate: TODAY, nowMin: 600 };
    const sixty = await s.call('get_availability', { ...range, min_minutes: 60 });
    expect(sixty.free.map(key).sort()).toEqual(freeModel(ds.blocks, ds.appointments, { ...base, min: 60 }));
    expect(sixty.free.every((f) => mins(f.end) - mins(f.start) >= 60)).toBe(true);

    const sales = await s.call('get_availability', { ...range, provider_id: 'prov_sales' });
    expect(sales.free.map(key).sort()).toEqual(freeModel(ds.blocks, ds.appointments, { ...base, min: 15, provider: 'prov_sales' }));
    expect(sales.free.length).toBeGreaterThan(0);

    const kinds = await s.call('get_availability', { ...range, block_kinds: ['restorative', 'emergency_reserve'] });
    expect(kinds.free.map(key).sort()).toEqual(freeModel(ds.blocks, ds.appointments, { ...base, min: 15, kinds: ['restorative', 'emergency_reserve'] }));
    expect(kinds.free.length).toBeGreaterThan(0);
    expect((await s.call('get_availability', { ...range, block_kinds: ['lunch'] })).free).toEqual([]);

    expect((await s.call('get_availability', { from: TODAY, to: addDays(TODAY, 14) })).free.length).toBeGreaterThan(0);
    expect((await s.fail('get_availability', { from: TODAY, to: addDays(TODAY, 15) })).code).toBe('invalid_args');
    expect((await s.fail('get_availability', { ...range, min_minutes: 0 })).code).toBe('invalid_args');
  });

  it('counts a booked visit but not a cancelled one', async () => {
    const s = await boot();
    const tomorrow = addDays(TODAY, 1);
    const range = { from: tomorrow, to: tomorrow };
    const before = (await s.call('get_availability', range)).free;
    const slot = must(before.find((f) => mins(f.end) - mins(f.start) >= 60));

    const extra = appointment('appt_t900', 'pat_t900', tomorrow, slot.start, {
      provider_id: slot.provider_id, operatory_id: slot.operatory_id, status: 'confirmed',
    });
    s.m.store.put('appointment', extra.id, extra);
    const booked = await s.call('get_availability', range);
    expect(booked.free.map(key).sort()).toEqual(freeModel(ds.blocks, [...ds.appointments, extra], { ...range, nowDate: TODAY, nowMin: 600, min: 15 }));
    expect(booked.free.map(key)).not.toEqual(before.map(key));

    s.m.store.put('appointment', extra.id, { ...extra, status: 'cancelled' });
    expect((await s.call('get_availability', range)).free.map(key)).toEqual(before.map(key));
  });
});

// ------------------------------------------------------------------------------------------------ the rest of the chart

describe('plans, balances, waitlist, documents and notes', () => {
  it('list_treatment_plans, list_balances and list_waitlist filter as asked', async () => {
    const s = await boot();
    const plans = await s.call('list_treatment_plans', {});
    expect(byId(plans.plans)).toEqual(byId(ds.treatment_plans));
    const owner = must(ds.treatment_plans[0]).patient_id;
    expect(byId((await s.call('list_treatment_plans', { patient_id: owner })).plans)).toEqual(byId(ds.treatment_plans.filter((p) => p.patient_id === owner)));
    for (const status of ['open', 'closed'] as const) {
      expect(byId((await s.call('list_treatment_plans', { status })).plans)).toEqual(byId(ds.treatment_plans.filter((p) => p.status === status)));
    }

    const balances = await s.call('list_balances', {});
    expect(balances.balances).toHaveLength(ds.balances.length);
    const sorted = ds.balances.map((b) => b.total_cents).sort((a, b) => a - b);
    const min = must(sorted[Math.floor(sorted.length / 2)]);
    const over = await s.call('list_balances', { min_total_cents: min });
    expect(over.balances.map((b) => b.patient_id).sort()).toEqual(ds.balances.filter((b) => b.total_cents >= min).map((b) => b.patient_id).sort());
    expect(over.balances.length).toBeGreaterThan(0);
    expect(over.balances.length).toBeLessThan(balances.balances.length);

    expect(byId((await s.call('list_waitlist', {})).entries)).toEqual(byId(ds.waitlist));
    const ashtiani = await s.call('list_waitlist', { provider_id: 'prov_ashtiani' });
    expect(byId(ashtiani.entries)).toEqual(byId(ds.waitlist.filter((w) => w.provider_id === 'prov_ashtiani')));
    const type = must(ds.waitlist[0]).appointment_type;
    expect(byId((await s.call('list_waitlist', { appointment_type: type })).entries)).toEqual(byId(ds.waitlist.filter((w) => w.appointment_type === type)));
  });

  it('list_documents and get_document return the chart and a short fictional body', async () => {
    const s = await boot();
    const doc = must(ds.documents[0]);
    const mine = await s.call('list_documents', { patient_id: doc.patient_id });
    expect(byId(mine.documents)).toEqual(byId(ds.documents.filter((d) => d.patient_id === doc.patient_id)));
    const full = await s.call('get_document', { document_id: doc.id });
    expect(full.document).toEqual(doc);
    expect(full.text.length).toBeGreaterThanOrEqual(20);
    expect(full.text.length).toBeLessThanOrEqual(600);
    const holder = must(ds.patients.find((p) => p.id === doc.patient_id));
    expect(full.text).not.toContain(holder.last_name); // the body is generic: it carries no patient details
  });

  it('list_incomplete_notes filters by provider and date', async () => {
    const s = await boot();
    expect(ds.incomplete_notes.length).toBeGreaterThan(0);
    const all = await s.call('list_incomplete_notes', {});
    expect(byId(all.notes)).toEqual(byId(ds.incomplete_notes));
    const ordered = all.notes.map((n) => `${n.date} ${n.id}`);
    expect(ordered).toEqual([...ordered].sort());
    expect((await s.call('list_incomplete_notes', { provider_id: 'prov_sales' })).notes).toEqual(ds.incomplete_notes.filter((n) => n.provider_id === 'prov_sales'));
    const dates = [...new Set(ds.incomplete_notes.map((n) => n.date))].sort();
    const cut = must(dates[dates.length - 1]);
    const before = await s.call('list_incomplete_notes', { before: cut });
    expect(byId(before.notes)).toEqual(byId(ds.incomplete_notes.filter((n) => n.date < cut)));
    expect((await s.call('list_incomplete_notes', { before: must(dates[0]) })).notes).toEqual([]);
  });
});

describe('check_insurance_participation', () => {
  it('knows the in-network carriers', async () => {
    const s = await boot();
    const check = (carrier: string, plan_type?: 'ppo' | 'hmo' | 'ahcccs' | 'va') => s.call('check_insurance_participation', { carrier, ...(plan_type ? { plan_type } : {}) });
    expect(await check('Delta Dental PPO')).toEqual({ in_network: true, carrier: 'Delta Dental PPO', plan_types: ['ppo'] }); // the full name carries its plan
    expect(await check('Aetna')).toEqual({ in_network: false, carrier: null, plan_types: null });
    for (const name of ['Cigna Dental PPO', 'MetLife PPO', 'Guardian', 'AHCCCS', 'VA Community Care']) {
      expect(await check(name), name).toEqual({ in_network: true, carrier: name, plan_types: name.endsWith('PPO') ? ['ppo'] : null });
    }
    // case, accents and stray spaces do not matter
    expect(await check('  DELTA dental ppo ')).toEqual({ in_network: true, carrier: 'Delta Dental PPO', plan_types: ['ppo'] });
    expect(await check('Guardían')).toEqual({ in_network: true, carrier: 'Guardian', plan_types: null });
    expect(await check('ahcccs')).toEqual({ in_network: true, carrier: 'AHCCCS', plan_types: null });
    // the carrier names on the charts (insurance.carrier) resolve too; half a name does not
    expect(await check('Delta Dental', 'ppo')).toEqual({ in_network: true, carrier: 'Delta Dental PPO', plan_types: ['ppo'] });
    expect(await check('Delta Dental', 'hmo')).toEqual({ in_network: false, carrier: 'Delta Dental PPO', plan_types: ['ppo'] });
    expect(await check('Delta')).toEqual({ in_network: false, carrier: null, plan_types: null });
    expect(await check('Guardian', 'hmo')).toEqual({ in_network: true, carrier: 'Guardian', plan_types: null });
    expect((await s.fail('check_insurance_participation', { carrier: '' })).code).toBe('invalid_args');
    // every carrier on the seeded charts is one the practice takes
    for (const p of ds.patients) if (p.insurance) expect((await check(p.insurance.carrier, p.insurance.plan_type)).in_network, p.insurance.carrier).toBe(true);
  });

  it('participation without a plan type is unknown for a carrier taken only for some plans', async () => {
    const s = await boot();
    const check = (args: In<'check_insurance_participation'>) => s.call('check_insurance_participation', args);
    expect(await check({ carrier: 'Delta Dental' })).toEqual({ in_network: null, carrier: 'Delta Dental PPO', plan_types: ['ppo'] });
    expect((await check({ carrier: 'Delta Dental', plan_type: 'ppo' })).in_network).toBe(true);
    expect((await check({ carrier: 'Delta Dental', plan_type: 'hmo' })).in_network).toBe(false);
    // the same for the other carriers taken for one plan type only
    expect((await check({ carrier: 'Cigna Dental' })).in_network).toBeNull();
    expect((await check({ carrier: 'metlife' })).in_network).toBeNull();
    // a carrier taken for every plan needs no plan type
    expect(await check({ carrier: 'Guardian' })).toEqual({ in_network: true, carrier: 'Guardian', plan_types: null });
    expect((await check({ carrier: 'Guardian', plan_type: 'hmo' })).in_network).toBe(true);
    // nothing matched: no, with no plan types, whatever the plan type
    expect(await check({ carrier: 'Aetna', plan_type: 'ppo' })).toEqual({ in_network: false, carrier: null, plan_types: null });
  });
});

// ------------------------------------------------------------------------------------------------ sync

describe('list_changes', () => {
  it('returns what changed after a sequence', async () => {
    const s = await boot();
    const st = s.m.store;
    const head = (await s.call('list_changes', { since: 0, limit: 1 })).last_seq;
    expect(head).toBe(must(st.changesSince(0).at(-1)).seq);
    expect(head).toBeGreaterThan(1);

    const [p1, p2, p3, p4] = [must(ds.patients[0]), must(ds.patients[1]), must(ds.patients[2]), must(ds.patients[3])];
    const goneEntry = must(ds.waitlist[0]);
    st.put('patient', p1.id, { ...p1, updated_at: '2026-11-10T17:00:00.000Z' });
    st.put('appointment', 'appt_t901', appointment('appt_t901', p2.id, addDays(TODAY, 2), '09:00'));
    st.put('document', 'doc_t901', { id: 'doc_t901', patient_id: p3.id, kind: 'consent', title: 'Treatment consent form', created_on: TODAY });
    st.put('provider', 'prov_t901', { id: 'prov_t901', name: 'Not Listed', kind: 'dentist', title: 'DDS', color: '#000000' });
    st.put('balance', p4.id, { patient_id: p4.id, as_of: TODAY, total_cents: 1_000, aging: { d0_30: 1_000, d31_60: 0, d61_90: 0, d90_plus: 0 } });
    st.put('treatment_plan', 'tp_t901', { id: 'tp_t901', patient_id: p2.id, created_on: TODAY, status: 'open', items: [] });
    st.remove('waitlist', goneEntry.id);
    st.put('incomplete_note', 'note_t901', { id: 'note_t901', appointment_id: 'appt_t901', patient_id: p3.id, provider_id: 'prov_ashtiani', date: TODAY, missing: 'signature' });
    const newHead = must(st.changesSince(0).at(-1)).seq;
    expect(newHead).toBeGreaterThan(head);

    const after = await s.call('list_changes', { since: head });
    // the provider is not a listed kind; a removed entry's owner is no longer known, so patient_id is null
    expect(after.changes.map((c) => [c.kind, c.id, c.op, c.patient_id])).toEqual([
      ['patient', p1.id, 'update', p1.id],
      ['appointment', 'appt_t901', 'create', p2.id],
      ['document', 'doc_t901', 'create', p3.id],
      ['balance', p4.id, 'update', p4.id],
      ['treatment_plan', 'tp_t901', 'create', p2.id],
      ['waitlist', goneEntry.id, 'delete', null],
      ['incomplete_note', 'note_t901', 'create', p3.id],
    ]);
    expect(after.last_seq).toBe(newHead); // the head of the whole log, listed kinds or not
    expect(after.changes.map((c) => c.seq)).toEqual([...after.changes.map((c) => c.seq)].sort((a, b) => a - b));
    expect(after.changes.every((c) => c.seq > head && c.at === '2026-11-10T17:00:00.000Z')).toBe(true);

    // paging by the last seq neither skips nor repeats, and last_seq stays the head throughout
    const paged: typeof after.changes = [];
    let since = head;
    for (let i = 0; i < 20; i++) {
      const page = await s.call('list_changes', { since, limit: 2 });
      expect(page.last_seq).toBe(newHead);
      expect(page.changes.length).toBeLessThanOrEqual(2);
      if (page.changes.length === 0) break;
      paged.push(...page.changes);
      since = must(page.changes.at(-1)).seq;
    }
    expect(paged).toEqual(after.changes);

    // kinds narrow it; nothing after the head; a sequence past the head is not an error
    const some = await s.call('list_changes', { since: head, kinds: ['patient', 'document'] });
    expect(some.changes.map((c) => c.kind)).toEqual(['patient', 'document']);
    expect(some.last_seq).toBe(newHead);
    expect(await s.call('list_changes', { since: newHead })).toEqual({ changes: [], last_seq: newHead });
    expect(await s.call('list_changes', { since: newHead + 1000 })).toEqual({ changes: [], last_seq: newHead });

    // the seed itself: only listed kinds, oldest first, each with the patient it belongs to
    const seeded = await s.call('list_changes', { since: 0, limit: 500 });
    expect(seeded.changes).toHaveLength(500);
    const listed = new Set(['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']);
    expect(seeded.changes.every((c) => listed.has(c.kind) && c.op === 'create')).toBe(true);
    const apptOf = new Map(ds.appointments.map((a) => [a.id, a.patient_id] as const));
    for (const c of seeded.changes) {
      if (c.kind === 'patient') expect(c.patient_id).toBe(c.id);
      if (c.kind === 'appointment') expect(c.patient_id).toBe(apptOf.get(c.id));
    }

    expect((await s.fail('list_changes', { since: 0, limit: 501 })).code).toBe('invalid_args');
    expect((await s.fail('list_changes', { since: 0, limit: 0 })).code).toBe('invalid_args');
    expect((await s.fail('list_changes', { since: -1 })).code).toBe('invalid_args');
    expect((await s.fail('list_changes', { since: 0, kinds: ['provider'] })).code).toBe('invalid_args');
  });
});

describe('get_appointments', () => {
  it('returns visits by id and lists unknown ids as missing', async () => {
    const s = await boot();
    const [a, b] = [must(ds.appointments[5]), must(ds.appointments[2])];
    const got = await s.call('get_appointments', { ids: [a.id, 'appt_nope', b.id, a.id, 'appt_gone'] });
    expect(got.appointments).toEqual([a, b]); // in the order asked, each once
    expect(got.missing).toEqual(['appt_nope', 'appt_gone']);
    expect(await s.call('get_appointments', { ids: ['appt_nope'] })).toEqual({ appointments: [], missing: ['appt_nope'] });

    expect((await s.fail('get_appointments', { ids: [] })).code).toBe('invalid_args');
    const many = Array.from({ length: 101 }, (_, i) => `appt_x${i}`);
    expect((await s.fail('get_appointments', { ids: many })).code).toBe('invalid_args');
    expect((await s.call('get_appointments', { ids: many.slice(0, 100) })).missing).toHaveLength(100);
  });
});

describe('errors', () => {
  it('unknown ids are not_found tool errors', async () => {
    const s = await boot();
    const probes: [PmsToolName, unknown][] = [
      ['get_patient', { patient_id: 'pat_nope' }],
      ['get_patient_overview', { patient_id: 'pat_nope' }],
      ['get_document', { document_id: 'doc_nope' }],
      ['list_documents', { patient_id: 'pat_nope' }],
      ['list_treatment_plans', { patient_id: 'pat_nope' }],
      ['list_appointments', { from: TODAY, to: TODAY, patient_id: 'pat_nope' }],
      ['list_appointments', { from: TODAY, to: TODAY, provider_id: 'prov_nope' }],
      ['list_schedule_blocks', { from: TODAY, to: TODAY, provider_id: 'prov_nope' }],
      ['get_availability', { from: TODAY, to: TODAY, provider_id: 'prov_nope' }],
      ['list_waitlist', { provider_id: 'prov_nope' }],
      ['list_incomplete_notes', { provider_id: 'prov_nope' }],
    ];
    for (const [name, args] of probes) {
      const err = await s.fail(name, args);
      expect(err.code, `${name} ${JSON.stringify(args)}`).toBe('not_found');
      expect(err.message.length).toBeLessThan(80);
    }
    // a known id still works, and a bad shape is invalid_args, not not_found
    expect((await s.call('get_patient', { patient_id: must(ds.patients[0]).id })).patient).toEqual(ds.patients[0]);
    expect((await s.fail('get_patient', {})).code).toBe('invalid_args');
  });
});
