import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  PMS_TOOLS,
  type Appointment,
  type DentrixDataset,
  type Patient,
  type PmsToolName,
} from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { generateDentrixDataset } from './generate.js';
import { dentrixModule } from './module.js';

const TODAY = '2026-11-10'; // a Tuesday
const TOMORROW = addDays(TODAY, 1); // a Wednesday: both providers have the template's blocks
const SATURDAY = '2026-11-14';
const SEED = 20261110;
const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });

// ------------------------------------------------------------------------------------------------ harness

type In<N extends PmsToolName> = z.input<(typeof PMS_TOOLS)[N]['input']>;
type Out<N extends PmsToolName> = z.infer<(typeof PMS_TOOLS)[N]['output']>;

/** Practice time (America/Phoenix is UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): number => Date.parse(`${date}T${time}:00-07:00`);
const iso = (date: string, time: string): string => new Date(phoenix(date, time)).toISOString();

interface Session {
  m: RunningMocks;
  clock(time: string, date?: string): void;
  call<N extends PmsToolName>(name: N, args: In<N>): Promise<Out<N>>;
  fail(name: PmsToolName, args: unknown): Promise<{ code: string; message: string }>;
  /** Several calls in flight at once, each answered either way. */
  race(calls: readonly [PmsToolName, unknown][]): Promise<{ isError: boolean; body: unknown }[]>;
}

const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

async function boot(): Promise<Session> {
  let at = phoenix(TODAY, '10:00');
  setClockForTests(() => at);
  const m = await startMocks({ modules: [dentrixModule], seed: SEED });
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
    async fail(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      return result.structuredContent as { code: string; message: string };
    },
    async race(calls) {
      const all = await Promise.all(calls.map(([name, args]) => client.callTool({ name, arguments: args as Record<string, unknown> })));
      return all.map((r) => ({ isError: r.isError === true, body: r.structuredContent }));
    },
  };
}

// ------------------------------------------------------------------------------------------------ fixtures

const must = <T>(v: T | null | undefined): T => {
  if (v === undefined || v === null) throw new Error('unexpected missing value');
  return v;
};
const mins = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

let keyCount = 0;
/** A fresh idempotency key (8-128 characters). */
const key = (): string => `test-key-${String(++keyCount).padStart(5, '0')}`;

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

/** Invented patients (one inactive), and today and tomorrow emptied of visits so the template's free time is known. */
function prepare(s: Session): void {
  s.m.store.put('patient', 'pat_w001', patient('pat_w001'));
  s.m.store.put('patient', 'pat_w002', patient('pat_w002', { first_name: 'Wilmer', last_name: 'Wellbrook', date_of_birth: '1975-05-06' }));
  s.m.store.put('patient', 'pat_w003', patient('pat_w003', { first_name: 'Ines', last_name: 'Inactiveford', status: 'inactive' }));
  for (const a of s.m.store.list<Appointment>('appointment')) if (a.date === TOMORROW || a.date === TODAY) s.m.store.remove('appointment', a.id);
}

type Book = In<'book_appointment'>;
/** Dr. Ashtiani's operatory 1, tomorrow 09:00-09:30, unless said otherwise. */
const booking = (over: Partial<Book> = {}): Book => ({
  idempotency_key: key(),
  patient_id: 'pat_w001',
  provider_id: 'prov_ashtiani',
  operatory_id: 'op_1',
  date: TOMORROW,
  start: '09:00',
  end: '09:30',
  type: 'consult',
  booked_by: 'staff',
  ...over,
});

const head = (s: Session): number => s.m.store.changesSince(0).at(-1)?.seq ?? 0;

interface Free {
  provider_id: string;
  operatory_id: string;
  start: string;
  end: string;
}
/** Free intervals that overlap [start, end) and belong to the provider or the operatory (as a booking would take them). */
function freeIn(free: readonly Free[], who: { provider_id: string; operatory_id: string }, start: string, end: string): Free[] {
  return free.filter(
    (f) => (f.provider_id === who.provider_id || f.operatory_id === who.operatory_id) && mins(f.start) < mins(end) && mins(f.end) > mins(start),
  );
}
const freeOn = async (s: Session, date = TOMORROW): Promise<Free[]> => (await s.call('get_availability', { from: date, to: date })).free;

// ------------------------------------------------------------------------------------------------ appointments

describe('book_appointment', () => {
  it('book_appointment books inside a block, and the time leaves availability', async () => {
    const s = await boot();
    prepare(s);
    // FD-91's history sits in the store too: nothing below may depend on a small book
    expect(s.m.store.list<Appointment>('appointment').filter((a) => a.id.startsWith('apt_h')).length).toBeGreaterThan(1000);

    const before = await freeOn(s);
    expect(freeIn(before, { provider_id: 'prov_ashtiani', operatory_id: 'op_1' }, '09:00', '09:30').length).toBeGreaterThan(0);

    const { appointment } = await s.call('book_appointment', booking({ procedures: ['D0120'], note: 'wants a morning visit', booked_by: 'assistant' }));
    expect(appointment).toMatchObject({
      patient_id: 'pat_w001',
      provider_id: 'prov_ashtiani',
      operatory_id: 'op_1',
      date: TOMORROW,
      start: '09:00',
      end: '09:30',
      type: 'consult',
      procedures: ['D0120'],
      status: 'scheduled',
      booked_by: 'assistant',
      note: 'wants a morning visit',
      created_at: iso(TODAY, '10:00'),
      updated_at: iso(TODAY, '10:00'),
    });
    expect(appointment.id).toMatch(/^appt_/);
    expect(s.m.store.get('appointment', appointment.id)).toEqual(appointment);

    const listed = await s.call('list_appointments', { from: TOMORROW, to: TOMORROW });
    expect(listed.appointments).toEqual([appointment]);
    expect((await s.call('get_appointments', { ids: [appointment.id] })).appointments).toEqual([appointment]);

    // 09:00-09:30 is gone for the provider and for the room; the rest of the block is still there
    const after = await freeOn(s);
    expect(freeIn(after, appointment, '09:00', '09:30')).toEqual([]);
    expect(freeIn(after, appointment, '09:30', '10:00').length).toBeGreaterThan(0);
    // the defaults: no procedures, no note
    const plain = await s.call('book_appointment', booking({ start: '09:30', end: '10:00' }));
    expect(plain.appointment).toMatchObject({ procedures: [], note: null });
  });

  it('a booking is refused for an overlap (same provider, same operatory), lunch, outside blocks, the past, and an unknown or inactive patient', async () => {
    const s = await boot();
    prepare(s);
    const first = await s.call('book_appointment', booking({ start: '09:00', end: '10:00' }));
    const mark = head(s);

    const refused: [string, unknown, string][] = [
      ['same provider, other room', booking({ patient_id: 'pat_w002', operatory_id: 'op_2', start: '09:30', end: '10:00' }), 'conflict'],
      ['same room, other provider', booking({ patient_id: 'pat_w002', provider_id: 'prov_sales', start: '09:30', end: '10:00' }), 'conflict'],
      ['one minute into it', booking({ patient_id: 'pat_w002', start: '08:30', end: '09:01' }), 'conflict'],
      ['lunch', booking({ start: '12:00', end: '12:30' }), 'conflict'],
      ['across the start of lunch', booking({ start: '11:45', end: '12:15' }), 'conflict'],
      ['across two blocks', booking({ start: '10:30', end: '11:30' }), 'conflict'],
      ['before the day', booking({ start: '07:00', end: '07:30' }), 'conflict'],
      ['after the day', booking({ start: '16:00', end: '16:30' }), 'conflict'],
      ['a closed day', booking({ date: SATURDAY, start: '10:00', end: '10:30' }), 'conflict'],
      ['a provider with no block there', booking({ provider_id: 'prov_sales', operatory_id: 'op_hyg', start: '07:00', end: '07:30' }), 'conflict'],
      ['earlier today', booking({ date: TODAY, start: '09:00', end: '09:30' }), 'invalid_args'],
      ['yesterday', booking({ date: addDays(TODAY, -1), start: '09:00', end: '09:30' }), 'invalid_args'],
      ['ends before it starts', booking({ start: '10:30', end: '10:15' }), 'invalid_args'],
      ['ends when it starts', booking({ start: '10:30', end: '10:30' }), 'invalid_args'],
      ['not a time', booking({ start: '9:00' }), 'invalid_args'],
      ['not a date', booking({ date: '2026-02-30' }), 'invalid_args'],
      ['a short key', booking({ idempotency_key: 'short' }), 'invalid_args'],
      ['an unknown field', { ...booking(), room: 'op_1' }, 'invalid_args'],
      ['an unknown patient', booking({ patient_id: 'pat_nope' }), 'not_found'],
      ['an inactive patient', booking({ patient_id: 'pat_w003', start: '10:30', end: '11:00' }), 'conflict'],
      ['an unknown provider', booking({ provider_id: 'prov_nope' }), 'not_found'],
      ['an unknown room', booking({ operatory_id: 'op_nope' }), 'not_found'],
    ];
    for (const [why, args, code] of refused) {
      const err = await s.fail('book_appointment', args);
      expect(err.code, why).toBe(code);
      expect(err.message.length, why).toBeLessThan(120);
    }
    // a refusal writes nothing, and never repeats who or what was asked for
    expect(head(s)).toBe(mark);
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW })).appointments).toEqual([first.appointment]);
    // now: the start of a later minute of today is fine, the minute that has passed is not
    expect((await s.call('book_appointment', booking({ date: TODAY, start: '10:00', end: '10:30', patient_id: 'pat_w002' }))).appointment.date).toBe(TODAY);
  });

  it('the same idempotency key books once; the same key with other arguments is a conflict', async () => {
    const s = await boot();
    prepare(s);
    const args = booking({ idempotency_key: 'one-booking-key' });
    const first = await s.call('book_appointment', args);
    const mark = head(s);
    const again = await s.call('book_appointment', args);
    expect(again).toEqual(first);
    expect(head(s)).toBe(mark); // a replay writes nothing
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW })).appointments).toHaveLength(1);

    // other arguments, or another tool, under the same key
    expect((await s.fail('book_appointment', { ...args, start: '09:30', end: '10:00' })).code).toBe('conflict');
    expect((await s.fail('book_appointment', { ...args, patient_id: 'pat_w002' })).code).toBe('conflict');
    expect((await s.fail('confirm_appointment', { idempotency_key: 'one-booking-key', appointment_id: first.appointment.id })).code).toBe('conflict');
    expect(head(s)).toBe(mark);
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW })).appointments).toHaveLength(1);

    // the first answer stands even after the visit has moved on
    await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: first.appointment.id, reason: 'patient' });
    const stale = await s.call('book_appointment', args);
    expect(stale.appointment.status).toBe('scheduled');
    expect(s.m.store.get<Appointment>('appointment', first.appointment.id)?.status).toBe('cancelled');

    // a call that was refused did not use its key up
    const retry = booking({ idempotency_key: 'retry-after-refusal', date: TODAY, start: '09:00', end: '09:30' });
    expect((await s.fail('book_appointment', retry)).code).toBe('invalid_args');
    const fixed = { ...retry, date: TOMORROW };
    expect((await s.call('book_appointment', fixed)).appointment.date).toBe(TOMORROW);
  });

  it('two calls at once: one key books once, one slot goes to one patient', async () => {
    const s = await boot();
    prepare(s);
    const same = booking({ idempotency_key: 'race-same-key' });
    const [a, b] = await s.race([
      ['book_appointment', same],
      ['book_appointment', same],
    ]);
    expect([a?.isError, b?.isError]).toEqual([false, false]);
    expect(a?.body).toEqual(b?.body);
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW })).appointments).toHaveLength(1);

    const results = await s.race([
      ['book_appointment', booking({ patient_id: 'pat_w001', start: '14:00', end: '14:30' })],
      ['book_appointment', booking({ patient_id: 'pat_w002', start: '14:15', end: '14:45' })],
    ]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(results.filter((r) => r.isError).map((r) => (r.body as { code: string }).code)).toEqual(['conflict']);
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW })).appointments).toHaveLength(2);
  });
});

describe('reschedule, cancel and confirm', () => {
  it('reschedule frees the old time and takes the new', async () => {
    const s = await boot();
    prepare(s);
    const { appointment: a } = await s.call('book_appointment', booking({ start: '09:00', end: '09:30' }));
    const other = await s.call('book_appointment', booking({ patient_id: 'pat_w002', start: '10:00', end: '10:30' }));
    await s.call('confirm_appointment', { idempotency_key: key(), appointment_id: a.id });

    s.clock('10:05');
    const moved = await s.call('reschedule_appointment', { idempotency_key: key(), appointment_id: a.id, date: TOMORROW, start: '09:15', end: '09:45' });
    // overlapping its own old time is fine; the status goes back to scheduled
    expect(moved.appointment).toEqual({ ...a, start: '09:15', end: '09:45', status: 'scheduled', updated_at: iso(TODAY, '10:05') });

    const again = await s.call('reschedule_appointment', { idempotency_key: key(), appointment_id: a.id, date: TOMORROW, start: '13:00', end: '13:30', provider_id: 'prov_sales', operatory_id: 'op_hyg' });
    expect(again.appointment).toMatchObject({ provider_id: 'prov_sales', operatory_id: 'op_hyg', date: TOMORROW, start: '13:00', end: '13:30' });
    const free = await freeOn(s);
    expect(freeIn(free, { provider_id: 'prov_ashtiani', operatory_id: 'op_1' }, '09:00', '09:45').length).toBeGreaterThan(0); // the old time is free again
    expect(freeIn(free, { provider_id: 'prov_sales', operatory_id: 'op_hyg' }, '13:00', '13:30')).toEqual([]);
    expect(s.m.store.get<Appointment>('appointment', other.appointment.id)).toEqual(other.appointment); // nobody else moved

    // the rules of a booking apply to a move
    const move = (over: Record<string, unknown>) => ({ idempotency_key: key(), appointment_id: a.id, date: TOMORROW, start: '14:00', end: '14:30', ...over });
    expect((await s.fail('reschedule_appointment', move({ provider_id: 'prov_ashtiani', operatory_id: 'op_1', start: '10:15', end: '10:45' }))).code).toBe('conflict'); // over the other visit
    expect((await s.fail('reschedule_appointment', move({ start: '12:00', end: '12:30', provider_id: 'prov_ashtiani' }))).code).toBe('conflict'); // lunch
    expect((await s.fail('reschedule_appointment', move({ date: SATURDAY }))).code).toBe('conflict');
    expect((await s.fail('reschedule_appointment', move({ date: TODAY, start: '09:00', end: '09:30' }))).code).toBe('invalid_args');
    expect((await s.fail('reschedule_appointment', move({ start: '14:30', end: '14:00' }))).code).toBe('invalid_args');
    expect((await s.fail('reschedule_appointment', move({ appointment_id: 'appt_nope' }))).code).toBe('not_found');
    expect((await s.fail('reschedule_appointment', move({ provider_id: 'prov_nope' }))).code).toBe('not_found');
    expect(s.m.store.get<Appointment>('appointment', a.id)).toEqual(again.appointment);

    // a cancelled visit is not moved: it is booked afresh
    await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'practice' });
    expect((await s.fail('reschedule_appointment', move({}))).code).toBe('conflict');
  });

  it('cancel frees the time, twice is harmless', async () => {
    const s = await boot();
    prepare(s);
    const { appointment: a } = await s.call('book_appointment', booking({ start: '09:00', end: '10:00' }));
    expect(freeIn(await freeOn(s), a, '09:00', '10:00')).toEqual([]);

    s.clock('10:10');
    const done = await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'patient', note: 'has a conflict' });
    expect(done.appointment).toEqual({ ...a, status: 'cancelled', note: 'has a conflict', updated_at: iso(TODAY, '10:10') });
    expect(freeIn(await freeOn(s), a, '09:00', '10:00').length).toBeGreaterThan(0);
    // still listed, as cancelled
    expect((await s.call('list_appointments', { from: TOMORROW, to: TOMORROW, statuses: ['cancelled'] })).appointments).toEqual([done.appointment]);

    // a second cancel under a new key returns the visit unchanged and writes nothing
    s.clock('10:20');
    const mark = head(s);
    const twice = await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'practice' });
    expect(twice.appointment).toEqual(done.appointment);
    expect((await s.call('list_changes', { since: mark })).changes).toEqual([]); // nothing listed changed

    // the time is free for someone else
    expect((await s.call('book_appointment', booking({ patient_id: 'pat_w002', start: '09:00', end: '10:00' }))).appointment.status).toBe('scheduled');
    expect((await s.fail('cancel_appointment', { idempotency_key: key(), appointment_id: 'appt_nope', reason: 'patient' })).code).toBe('not_found');
    expect((await s.fail('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'weather' })).code).toBe('invalid_args');
    // a visit that took place cannot be cancelled
    const past = must(s.m.store.list<Appointment>('appointment').find((x) => x.status === 'completed'));
    expect((await s.fail('cancel_appointment', { idempotency_key: key(), appointment_id: past.id, reason: 'patient' })).code).toBe('conflict');
  });

  it('confirm marks a visit confirmed', async () => {
    const s = await boot();
    prepare(s);
    const { appointment: a } = await s.call('book_appointment', booking());
    s.clock('10:30');
    const confirmed = await s.call('confirm_appointment', { idempotency_key: key(), appointment_id: a.id });
    expect(confirmed.appointment).toEqual({ ...a, status: 'confirmed', updated_at: iso(TODAY, '10:30') });
    expect(s.m.store.get<Appointment>('appointment', a.id)).toEqual(confirmed.appointment);
    // confirming a confirmed visit is harmless; a cancelled one is not confirmable
    const mark = head(s);
    expect((await s.call('confirm_appointment', { idempotency_key: key(), appointment_id: a.id })).appointment).toEqual(confirmed.appointment);
    expect((await s.call('list_changes', { since: mark })).changes).toEqual([]);
    await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'patient' });
    expect((await s.fail('confirm_appointment', { idempotency_key: key(), appointment_id: a.id })).code).toBe('conflict');
    expect((await s.fail('confirm_appointment', { idempotency_key: key(), appointment_id: 'appt_nope' })).code).toBe('not_found');
  });

  it('a visit in another provider\'s room takes that room\'s time out of availability', async () => {
    const s = await boot();
    prepare(s);
    const ashtianiRoom = (free: readonly Free[]): Free[] => freeIn(free.filter((f) => f.provider_id === 'prov_ashtiani' && f.operatory_id === 'op_1'), { provider_id: 'nobody', operatory_id: 'op_1' }, '09:50', '11:10');
    const before = (await s.call('get_availability', { from: TOMORROW, to: TOMORROW, provider_id: 'prov_ashtiani' })).free;
    expect(ashtianiRoom(before).length).toBeGreaterThan(0); // the test has teeth: op_1 is free in that window first

    const { appointment } = await s.call('book_appointment', booking({ provider_id: 'prov_sales', operatory_id: 'op_1', start: '09:50', end: '11:10', patient_id: 'pat_w002' }));
    expect(appointment).toMatchObject({ provider_id: 'prov_sales', operatory_id: 'op_1' });

    const after = (await s.call('get_availability', { from: TOMORROW, to: TOMORROW, provider_id: 'prov_ashtiani' })).free;
    expect(ashtianiRoom(after)).toEqual([]);
    // the room is free right up to the visit and right after it
    expect(after.some((f) => f.operatory_id === 'op_1' && f.start === '08:00' && f.end === '09:50')).toBe(true);
    expect(after.some((f) => f.operatory_id === 'op_1' && f.start === '11:10')).toBe(true);
    // Dr. Ashtiani himself is not booked, but his room is: the same visit moved to the hygiene room frees it
    await s.call('reschedule_appointment', { idempotency_key: key(), appointment_id: appointment.id, date: TOMORROW, start: '09:50', end: '11:10', operatory_id: 'op_hyg' });
    const freed = (await s.call('get_availability', { from: TOMORROW, to: TOMORROW, provider_id: 'prov_ashtiani' })).free;
    expect(ashtianiRoom(freed).length).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------------ patients

describe('patients', () => {
  it('register_new_patient creates a patient, and the same name and date of birth returns the existing one', async () => {
    const s = await boot();
    const count = (): number => s.m.store.list('patient').length;
    const before = count();
    s.clock('11:00');

    const made = await s.call('register_new_patient', {
      idempotency_key: key(),
      first_name: 'Renée',
      last_name: 'Probewell',
      date_of_birth: '1991-03-04',
      phone: '+16025550177',
      email: 'renee.probewell@example.com',
      preferred_language: 'es',
    });
    expect(made.created).toBe(true);
    expect(made.patient).toMatchObject({
      first_name: 'Renée',
      last_name: 'Probewell',
      date_of_birth: '1991-03-04',
      phone: '+16025550177',
      email: 'renee.probewell@example.com',
      household_id: null,
      preferred_channel: 'sms',
      preferred_language: 'es',
      contact_prefs: { sms: true, email: true, phone: true },
      insurance: null,
      recall_type: null,
      recall_due: null,
      last_visit: null,
      medical_alert: false,
      status: 'active',
      created_at: iso(TODAY, '11:00'),
      updated_at: iso(TODAY, '11:00'),
    });
    expect(count()).toBe(before + 1);
    expect(s.m.store.get('patient', made.patient.id)).toEqual(made.patient);
    expect((await s.call('find_patient', { phone: '+16025550177' })).matches.map((p) => p.id)).toContain(made.patient.id);

    // the same person, written differently: case, accents and spaces do not matter
    const mark = head(s);
    for (const [first, last] of [['RENEE', 'probewell'], ['renée', ' PROBEWELL '], ['Renee', 'Probewéll']] as const) {
      const same = await s.call('register_new_patient', { idempotency_key: key(), first_name: first, last_name: last, date_of_birth: '1991-03-04', phone: '+16025550199' });
      expect(same, `${first} ${last}`).toEqual({ patient: made.patient, created: false });
    }
    expect(count()).toBe(before + 1);
    expect((await s.call('list_changes', { since: mark })).changes).toEqual([]); // nothing changed, not even the phone

    // another date of birth, or half a name, is another person
    const other = await s.call('register_new_patient', { idempotency_key: key(), first_name: 'Renée', last_name: 'Probewell', date_of_birth: '1991-03-05', insurance: { carrier: 'Guardian', plan_type: 'ppo', member_id_last4: '4321' } });
    expect(other.created).toBe(true);
    expect(other.patient.id).not.toBe(made.patient.id);
    expect(other.patient).toMatchObject({ phone: null, email: null, preferred_channel: 'phone', preferred_language: 'en', insurance: { carrier: 'Guardian', plan_type: 'ppo', member_id_last4: '4321' } });
    expect((await s.call('register_new_patient', { idempotency_key: key(), first_name: 'Ren', last_name: 'Probewell', date_of_birth: '1991-03-04' })).created).toBe(true);

    // a repeat with the same key is the same answer
    const args = { idempotency_key: 'register-once-key', first_name: 'Odell', last_name: 'Onceford', date_of_birth: '1960-12-01' };
    const first = await s.call('register_new_patient', args);
    expect(await s.call('register_new_patient', args)).toEqual(first);
    expect(first.created).toBe(true);

    expect((await s.fail('register_new_patient', { idempotency_key: key(), first_name: 'Ana', last_name: 'Futureton', date_of_birth: '2030-01-01' })).code).toBe('invalid_args');
    expect((await s.fail('register_new_patient', { idempotency_key: key(), first_name: 'Ana', last_name: 'Futureton', date_of_birth: '1990-01-01', phone: '6025550100' })).code).toBe('invalid_args');
    expect((await s.fail('register_new_patient', { idempotency_key: key(), first_name: ' ', last_name: 'Futureton', date_of_birth: '1990-01-01' })).code).toBe('invalid_args');
  });

  it('update_patient changes contact fields only', async () => {
    const s = await boot();
    prepare(s);
    s.clock('11:15');
    const updated = await s.call('update_patient', {
      idempotency_key: key(),
      patient_id: 'pat_w001',
      changes: { phone: '+16025550142', email: 'tessa.testwell@example.com', preferred_channel: 'sms', preferred_language: 'fa' },
    });
    expect(updated.patient).toEqual({
      ...patient('pat_w001'),
      phone: '+16025550142',
      email: 'tessa.testwell@example.com',
      preferred_channel: 'sms',
      preferred_language: 'fa',
      updated_at: iso(TODAY, '11:15'),
    });
    expect(s.m.store.get('patient', 'pat_w001')).toEqual(updated.patient);

    // one field leaves the rest alone
    s.clock('11:20');
    const one = await s.call('update_patient', { idempotency_key: key(), patient_id: 'pat_w001', changes: { preferred_language: 'en' } });
    expect(one.patient).toEqual({ ...updated.patient, preferred_language: 'en', updated_at: iso(TODAY, '11:20') });

    // names, birth dates, status and anything else are staff's, in Dentrix
    const mark = head(s);
    for (const changes of [{ first_name: 'Other' }, { last_name: 'Other' }, { date_of_birth: '1990-01-01' }, { status: 'inactive' }, { insurance: null }, { phone: '6025550142' }, {}]) {
      const err = await s.fail('update_patient', { idempotency_key: key(), patient_id: 'pat_w001', changes });
      expect(err.code, JSON.stringify(changes)).toBe('invalid_args');
    }
    expect((await s.fail('update_patient', { idempotency_key: key(), patient_id: 'pat_w001' })).code).toBe('invalid_args');
    expect((await s.fail('update_patient', { idempotency_key: key(), patient_id: 'pat_nope', changes: { preferred_language: 'en' } })).code).toBe('not_found');
    expect(head(s)).toBe(mark);
    expect(s.m.store.get('patient', 'pat_w001')).toEqual(one.patient);
  });

  it('set_contact_preference records an opt-out', async () => {
    const s = await boot();
    prepare(s);
    s.m.store.put('patient', 'pat_w004', patient('pat_w004', { contact_prefs: { sms: true, email: true, phone: true } }));
    s.clock('11:30');
    const out = await s.call('set_contact_preference', { idempotency_key: key(), patient_id: 'pat_w004', channel: 'sms', allowed: false });
    expect(out.patient).toEqual({ ...patient('pat_w004'), contact_prefs: { sms: false, email: true, phone: true }, updated_at: iso(TODAY, '11:30') });
    expect(s.m.store.get('patient', 'pat_w004')).toEqual(out.patient);
    // and back in
    const back = await s.call('set_contact_preference', { idempotency_key: key(), patient_id: 'pat_w004', channel: 'sms', allowed: true });
    expect(back.patient.contact_prefs).toEqual({ sms: true, email: true, phone: true });
    expect((await s.call('get_patient', { patient_id: 'pat_w004' })).patient.contact_prefs.sms).toBe(true);
    expect((await s.fail('set_contact_preference', { idempotency_key: key(), patient_id: 'pat_w004', channel: 'whatsapp', allowed: false })).code).toBe('invalid_args');
    expect((await s.fail('set_contact_preference', { idempotency_key: key(), patient_id: 'pat_nope', channel: 'sms', allowed: false })).code).toBe('not_found');
  });

  it('writes move patient.updated_at, so list_patients with updated_since sees them', async () => {
    const s = await boot();
    prepare(s);
    s.clock('12:00');
    await s.call('set_contact_preference', { idempotency_key: key(), patient_id: 'pat_w002', channel: 'email', allowed: false });
    const seen = await s.call('list_patients', { updated_since: new Date(phoenix(TODAY, '12:00')).toISOString() });
    expect(seen.patients.map((p) => p.id)).toEqual(['pat_w002']);
  });
});

// ------------------------------------------------------------------------------------------------ notes, waitlist, records

describe('notes, waitlist and records requests', () => {
  it('notes round-trip newest first; 2001 characters are refused', async () => {
    const s = await boot();
    prepare(s);
    const add = (text: string, over: Partial<In<'add_patient_note'>> = {}) =>
      s.call('add_patient_note', { idempotency_key: key(), patient_id: 'pat_w001', text, author: 'assistant', category: 'callback', ...over });

    s.clock('09:00');
    const first = await add('Please call back after noon.');
    s.clock('09:00'); // the same minute: the order still follows the writes
    const second = await add('Prefers morning visits.', { author: 'staff', category: 'general' });
    s.clock('09:05');
    const third = await add('x'.repeat(2000), { category: 'billing' });
    expect(first.note).toEqual({ id: first.note.id, patient_id: 'pat_w001', created_at: iso(TODAY, '09:00'), author: 'assistant', category: 'callback', text: 'Please call back after noon.' });
    expect(new Set([first.note.id, second.note.id, third.note.id]).size).toBe(3);

    const listed = await s.call('list_patient_notes', { patient_id: 'pat_w001' });
    expect(listed.notes).toEqual([third.note, second.note, first.note]);
    await add('A different patient.', { patient_id: 'pat_w002' });
    expect((await s.call('list_patient_notes', { patient_id: 'pat_w001' })).notes).toHaveLength(3);
    expect((await s.call('list_patient_notes', { patient_id: 'pat_w003' })).notes).toEqual([]);

    const mark = head(s);
    expect((await s.fail('add_patient_note', { idempotency_key: key(), patient_id: 'pat_w001', text: 'x'.repeat(2001), author: 'staff', category: 'general' })).code).toBe('invalid_args');
    expect((await s.fail('add_patient_note', { idempotency_key: key(), patient_id: 'pat_w001', text: '', author: 'staff', category: 'general' })).code).toBe('invalid_args');
    expect((await s.fail('add_patient_note', { idempotency_key: key(), patient_id: 'pat_w001', text: 'ok', author: 'robot', category: 'general' })).code).toBe('invalid_args');
    expect((await s.fail('add_patient_note', { idempotency_key: key(), patient_id: 'pat_w001', text: 'ok', author: 'staff', category: 'gossip' })).code).toBe('invalid_args');
    expect((await s.fail('add_patient_note', { idempotency_key: key(), patient_id: 'pat_nope', text: 'ok', author: 'staff', category: 'general' })).code).toBe('not_found');
    expect((await s.fail('list_patient_notes', { patient_id: 'pat_nope' })).code).toBe('not_found');
    expect(head(s)).toBe(mark);
  });

  it('waitlist add and remove', async () => {
    const s = await boot();
    prepare(s);
    const before = (await s.call('list_waitlist', {})).entries.length;
    s.clock('13:00');
    const { entry } = await s.call('add_to_waitlist', {
      idempotency_key: key(),
      patient_id: 'pat_w001',
      appointment_type: 'filling',
      provider_id: 'prov_ashtiani',
      preferred_days: ['mon', 'wed'],
      preferred_from: '08:00',
      preferred_to: '11:00',
      emergency: true,
      note: 'broken tooth',
    });
    expect(entry).toMatchObject({
      patient_id: 'pat_w001',
      appointment_type: 'filling',
      provider_id: 'prov_ashtiani',
      preferred_days: ['mon', 'wed'],
      preferred_from: '08:00',
      preferred_to: '11:00',
      emergency: true,
      note: 'broken tooth',
      created_at: iso(TODAY, '13:00'),
    });
    const plain = await s.call('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w002', appointment_type: 'prophy' });
    expect(plain.entry).toMatchObject({ provider_id: null, preferred_days: [], preferred_from: null, preferred_to: null, emergency: false, note: null });

    const listed = (await s.call('list_waitlist', {})).entries;
    expect(listed).toHaveLength(before + 2);
    expect(listed).toContainEqual(entry);
    expect((await s.call('get_patient_overview', { patient_id: 'pat_w001' })).waitlist).toEqual([entry]);

    expect(await s.call('remove_from_waitlist', { idempotency_key: key(), entry_id: entry.id })).toEqual({ removed: true });
    const after = (await s.call('list_waitlist', {})).entries;
    expect(after).toHaveLength(before + 1);
    expect(after.map((e) => e.id)).not.toContain(entry.id);
    expect((await s.fail('remove_from_waitlist', { idempotency_key: key(), entry_id: entry.id })).code).toBe('not_found');

    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_nope', appointment_type: 'prophy' })).code).toBe('not_found');
    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w003', appointment_type: 'prophy' })).code).toBe('conflict');
    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w001', appointment_type: 'prophy', provider_id: 'prov_nope' })).code).toBe('not_found');
    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w001', appointment_type: 'prophy', preferred_from: '11:00', preferred_to: '08:00' })).code).toBe('invalid_args');
    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w001', appointment_type: 'haircut' })).code).toBe('invalid_args');
    expect((await s.fail('add_to_waitlist', { idempotency_key: key(), patient_id: 'pat_w001', appointment_type: 'prophy', preferred_days: ['sun'] })).code).toBe('invalid_args');
  });

  it('create_records_request records a pending request', async () => {
    const s = await boot();
    const owner = must(ds.patients.find((p) => ds.documents.filter((d) => d.patient_id === p.id).length >= 2));
    const docs = ds.documents.filter((d) => d.patient_id === owner.id).map((d) => d.id);
    const stranger = must(ds.documents.find((d) => d.patient_id !== owner.id));
    s.clock('14:00');

    const some = await s.call('create_records_request', {
      idempotency_key: key(),
      patient_id: owner.id,
      recipient: { name: 'Dr. Invented Specialist', kind: 'specialist', fax: '+16025550166' },
      document_ids: [must(docs[0])],
      note: 'for a second opinion',
    });
    expect(some.request).toEqual({
      id: some.request.id,
      patient_id: owner.id,
      recipient: { name: 'Dr. Invented Specialist', kind: 'specialist', fax: '+16025550166' },
      document_ids: [must(docs[0])],
      status: 'pending',
      created_at: iso(TODAY, '14:00'),
    });
    const all = await s.call('create_records_request', {
      idempotency_key: key(),
      patient_id: owner.id,
      recipient: { name: 'Invented Insurer', kind: 'insurer', email: 'claims@example.com' },
      document_ids: 'all',
    });
    expect(all.request).toMatchObject({ document_ids: 'all', status: 'pending', recipient: { kind: 'insurer', email: 'claims@example.com' } });
    expect(all.request.id).not.toBe(some.request.id);
    expect(s.m.store.get('records_request', all.request.id)).toEqual(all.request);

    const mark = head(s);
    const recipient = { name: 'Invented Dentist', kind: 'dentist' } as const;
    expect((await s.fail('create_records_request', { idempotency_key: key(), patient_id: owner.id, recipient, document_ids: ['doc_nope'] })).code).toBe('not_found');
    expect((await s.fail('create_records_request', { idempotency_key: key(), patient_id: owner.id, recipient, document_ids: [stranger.id] })).code).toBe('not_found'); // another patient's chart
    expect((await s.fail('create_records_request', { idempotency_key: key(), patient_id: 'pat_nope', recipient, document_ids: 'all' })).code).toBe('not_found');
    expect((await s.fail('create_records_request', { idempotency_key: key(), patient_id: owner.id, recipient: { name: 'X', kind: 'cousin' }, document_ids: 'all' })).code).toBe('invalid_args');
    expect((await s.fail('create_records_request', { idempotency_key: key(), patient_id: owner.id, recipient, document_ids: 'some' })).code).toBe('invalid_args');
    expect(head(s)).toBe(mark);
  });

  it('a records request for no documents is refused', async () => {
    const s = await boot();
    const owner = must(ds.patients.find((p) => ds.documents.some((d) => d.patient_id === p.id)));
    s.clock('14:00');
    const mark = head(s);
    const refused = await s.fail('create_records_request', {
      idempotency_key: key(),
      patient_id: owner.id,
      recipient: { name: 'Invented Dentist', kind: 'dentist' },
      document_ids: [],
    });
    expect(refused.code).toBe('invalid_args');
    expect(refused.message).toContain('document_ids');
    expect(head(s)).toBe(mark); // nothing stored, no key used
    expect(s.m.store.list('records_request')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ the change log

describe('the change log', () => {
  it('every write appears in list_changes with the right kind and id', async () => {
    const s = await boot();
    prepare(s);
    const owner = must(ds.patients.find((p) => ds.documents.some((d) => d.patient_id === p.id)));
    const start = (await s.call('list_changes', { since: 0, limit: 1 })).last_seq;
    const log: [string, string, string, string | null][] = [];
    const expectLog = async (what: string): Promise<void> => {
      const got = (await s.call('list_changes', { since: start })).changes.map((c) => [c.kind, c.id, c.op, c.patient_id]);
      expect(got, what).toEqual(log);
    };

    const reg = await s.call('register_new_patient', { idempotency_key: key(), first_name: 'Logan', last_name: 'Logwell', date_of_birth: '1999-09-09' });
    log.push(['patient', reg.patient.id, 'create', reg.patient.id]);
    await expectLog('register');

    const { appointment: a } = await s.call('book_appointment', booking({ patient_id: reg.patient.id }));
    log.push(['appointment', a.id, 'create', reg.patient.id]);
    await s.call('confirm_appointment', { idempotency_key: key(), appointment_id: a.id });
    log.push(['appointment', a.id, 'update', reg.patient.id]);
    await s.call('reschedule_appointment', { idempotency_key: key(), appointment_id: a.id, date: TOMORROW, start: '09:30', end: '10:00' });
    log.push(['appointment', a.id, 'update', reg.patient.id]);
    await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'patient' });
    log.push(['appointment', a.id, 'update', reg.patient.id]);
    await expectLog('appointments');

    await s.call('update_patient', { idempotency_key: key(), patient_id: reg.patient.id, changes: { email: 'logan.logwell@example.com' } });
    log.push(['patient', reg.patient.id, 'update', reg.patient.id]);
    await s.call('set_contact_preference', { idempotency_key: key(), patient_id: reg.patient.id, channel: 'phone', allowed: false });
    log.push(['patient', reg.patient.id, 'update', reg.patient.id]);
    const note = await s.call('add_patient_note', { idempotency_key: key(), patient_id: reg.patient.id, text: 'Call after five.', author: 'staff', category: 'callback' });
    log.push(['patient_note', note.note.id, 'create', reg.patient.id]);
    const records = await s.call('create_records_request', { idempotency_key: key(), patient_id: owner.id, recipient: { name: 'Invented Dentist', kind: 'dentist' }, document_ids: 'all' });
    log.push(['records_request', records.request.id, 'create', owner.id]);
    const { entry } = await s.call('add_to_waitlist', { idempotency_key: key(), patient_id: reg.patient.id, appointment_type: 'prophy' });
    log.push(['waitlist', entry.id, 'create', reg.patient.id]);
    await expectLog('the rest');

    // a delete keeps the patient it belonged to, though the record is gone from the store
    await s.call('remove_from_waitlist', { idempotency_key: key(), entry_id: entry.id });
    log.push(['waitlist', entry.id, 'delete', reg.patient.id]);
    expect(s.m.store.get('waitlist', entry.id)).toBeNull();
    await expectLog('the delete');

    // what was refused or replayed is not in the log; the head moved only for the writes above
    await s.fail('book_appointment', booking({ patient_id: 'pat_nope' }));
    await s.fail('add_patient_note', { idempotency_key: key(), patient_id: reg.patient.id, text: 'x'.repeat(2001), author: 'staff', category: 'general' });
    await s.call('cancel_appointment', { idempotency_key: key(), appointment_id: a.id, reason: 'patient' });
    await expectLog('refusals and no-ops');

    // the same, filtered by kind
    const notes = await s.call('list_changes', { since: start, kinds: ['patient_note', 'records_request'] });
    expect(notes.changes.map((c) => c.kind)).toEqual(['patient_note', 'records_request']);
  });
});
