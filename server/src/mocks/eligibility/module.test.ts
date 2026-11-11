import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { ELIGIBILITY_TOOLS, type EligibilityResult } from '../../integrations/contracts/eligibility.js';
import { PMS_TOOLS, type Appointment, type Patient } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { eligibilityModule } from './module.js';

const TODAY = '2026-11-10';
const SEED = 20261110;

/** Practice time (America/Phoenix is UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): number => Date.parse(`${date}T${time}:00-07:00`);

type In<N extends keyof typeof ELIGIBILITY_TOOLS> = z.input<(typeof ELIGIBILITY_TOOLS)[N]['input']>;
type Out<N extends keyof typeof ELIGIBILITY_TOOLS> = z.infer<(typeof ELIGIBILITY_TOOLS)[N]['output']>;

interface Session {
  m: RunningMocks;
  check(args: In<'check_eligibility'>): Promise<EligibilityResult>;
  call<N extends keyof typeof ELIGIBILITY_TOOLS>(name: N, args: In<N>): Promise<Out<N>>;
  fail(name: string, args: unknown): Promise<{ code: string; message: string }>;
  /** Every patient's completed appointments between two dates, read through the Dentrix mock, at most 62 days a call. */
  completedBook(from: string, to: string): Promise<Appointment[]>;
  /** Moves the mocks' demo clock forward by this much. */
  advance(ms: number): Promise<void>;
}

const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

async function connect(m: RunningMocks, role: string, path: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${m.url}${path}`), { requestInit: { headers: { authorization: `Bearer ${m.token(role)}` } } }),
  );
  clients.push(client);
  return client;
}

async function boot(seed = SEED): Promise<Session> {
  setClockForTests(() => phoenix(TODAY, '10:00'));
  const m = await startMocks({ modules: [dentrixModule, eligibilityModule], seed });
  running.push(m);
  const elig = await connect(m, 'eligibility', '/mcp/eligibility');
  const dentrix = await connect(m, 'dentrix', '/mcp/dentrix');
  const session: Session = {
    m,
    async call(name, args) {
      const result = await elig.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} answered with ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      return ELIGIBILITY_TOOLS[name].output.parse(result.structuredContent) as Out<typeof name>;
    },
    check: (args) => session.call('check_eligibility', args),
    async fail(name, args) {
      const result = await elig.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      return result.structuredContent as { code: string; message: string };
    },
    async completedBook(from, to) {
      const found: Appointment[] = [];
      for (let start = from; start <= to; start = addDays(start, 63)) {
        const end = addDays(start, 62) < to ? addDays(start, 62) : to;
        const result = await dentrix.callTool({
          name: 'list_appointments',
          arguments: { from: start, to: end, statuses: ['completed'] },
        });
        expect(result.isError).toBeFalsy();
        found.push(...PMS_TOOLS.list_appointments.output.parse(result.structuredContent).appointments);
      }
      return found;
    },
    async advance(ms) {
      const res = await fetch(`${m.url}/admin/clock`, {
        method: 'POST',
        headers: { authorization: `Bearer ${m.adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ offset_ms: ms }),
      });
      expect(res.status).toBe(200);
    },
  };
  return session;
}

// ------------------------------------------------------------------------------------------------ fixtures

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
    insurance: { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '0000' },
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

function visit(id: string, patient_id: string, date: string, procedures: string[], status: Appointment['status'] = 'completed'): Appointment {
  return {
    id,
    patient_id,
    provider_id: 'prov_sales',
    operatory_id: 'op_hyg',
    date,
    start: '09:00',
    end: '10:00',
    type: 'prophy',
    procedures,
    status,
    booked_by: 'staff',
    note: null,
    created_at: '2024-01-01T10:00:00.000Z',
    updated_at: '2024-01-01T10:00:00.000Z',
  };
}

/** The patients of the mocks' own Dentrix dataset, in id order. */
const patientsOf = (s: Session): Patient[] => s.m.store.list<Patient>('patient');

const FREQUENCIES = [
  { code: 'D0120', per: 'calendar_year', allowed: 2 },
  { code: 'D1110', per: 'calendar_year', allowed: 2 },
  { code: 'D0274', per: 'calendar_year', allowed: 1 },
  { code: 'D0330', per: '3_years', allowed: 1 },
] as const;

/** The window a frequency counts for a date of service of 2026-11-10: it always ends on that date. A calendar-year line
 * starts on 1 January; a 3-year line is rolling, [date of service - 3 years + 1 day, date of service]. */
const PERIOD = { calendar_year: { from: '2026-01-01', to: TODAY }, '3_years': { from: '2023-11-11', to: TODAY } };

/** The same day three years on (a 29 February has no such day and rolls to 1 March). */
const threeYearsOn = (date: string): string => (date.endsWith('-02-29') ? `${Number(date.slice(0, 4)) + 3}-03-01` : `${Number(date.slice(0, 4)) + 3}${date.slice(4)}`);

describe('check_eligibility', () => {
  it('an insured patient is active, with frequencies counted from their completed visits', async () => {
    const s = await boot();
    const payers = (await s.call('list_supported_payers', {})).payers;
    expect(payers.map((p) => p.name)).toEqual(['Delta Dental', 'Cigna Dental', 'MetLife', 'Guardian', 'AHCCCS', 'VA Community Care']);

    // Patients whose chart holds at least one completed D1110 this calendar year, by the Dentrix mock's own answer.
    const insured = patientsOf(s).filter((p) => p.insurance !== null);
    expect(insured.length).toBeGreaterThan(100);
    // The completed visit book is read once (2023-11-11 covers the rolling 3 years), then grouped by patient in memory.
    const book = new Map<string, Appointment[]>();
    for (const a of await s.completedBook('2023-11-11', '2026-12-31')) book.set(a.patient_id, [...(book.get(a.patient_id) ?? []), a]);
    const within = (visits: Appointment[], from: string, to: string) => visits.filter((a) => a.date >= from && a.date <= to);
    let compared = 0;
    const comparedIds: string[] = [];
    let withVisits = 0;
    let multi = 0;
    for (const p of insured) {
      const result = await s.check({ patient_id: p.id, date_of_service: TODAY });
      if (result.status !== 'active' || !result.subscriber_on_file) continue;
      // Every frequency is counted from the Dentrix mock's list_appointments, a window of at most 62 days at a time.
      expect(result.payer).toBe(p.insurance?.carrier);
      expect(result.plan, 'an active patient has benefits').not.toBeNull();
      expect(result.coverage.map((c) => c.category)).toEqual(['preventive', 'basic', 'major']);
      expect(result.frequencies.map((f) => [f.code, f.per, f.allowed])).toEqual(FREQUENCIES.map((f) => [f.code, f.per, f.allowed]));
      const visits = book.get(p.id) ?? [];
      const year = within(visits, '2026-01-01', '2026-12-31');
      for (const f of result.frequencies) {
        const period = PERIOD[f.per];
        const inPeriod = f.per === 'calendar_year' ? year : within(visits, period.from, period.to);
        const expected = inPeriod.filter((a) => a.procedures.includes(f.code)).length;
        expect(f.used, `${p.id} ${f.code}`).toBe(expected);
        // a calendar-year line reopens on 1 January; a rolling 3-year line when the (used - allowed + 1)-th oldest service ages out
        const counted = inPeriod.filter((a) => a.procedures.includes(f.code)).map((a) => a.date).sort();
        const reopens = f.per === 'calendar_year' ? '2027-01-01' : threeYearsOn(counted[expected - f.allowed] ?? '');
        expect(f.next_eligible_on, `${p.id} ${f.code}`).toBe(expected >= f.allowed ? reopens : null);
      }
      const d1110 = result.frequencies.find((f) => f.code === 'D1110');
      if ((d1110?.used ?? 0) >= 1) withVisits += 1;
      if ((d1110?.used ?? 0) >= 2) multi += 1;
      compared += 1;
      comparedIds.push(p.id);
      if (compared >= 25) break;
    }
    expect(compared).toBe(25);
    // the comparison is not vacuous: real counts above zero, and some above one
    expect(withVisits).toBeGreaterThan(5);
    expect(multi).toBeGreaterThan(0);

    // asking about named procedures returns those frequencies only
    // (a patient from the compared set, which is known to answer normally under any seed)
    const only = await s.check({ patient_id: comparedIds[0] ?? '', date_of_service: TODAY, procedures: ['D1110', 'D2740'] });
    expect(only.frequencies.map((f) => f.code)).toEqual(['D1110']);
  });

  it('a patient without insurance has no subscriber on file', async () => {
    const s = await boot();
    const uninsured = patientsOf(s).filter((p) => p.insurance === null);
    expect(uninsured.length).toBeGreaterThan(5);
    for (const p of uninsured.slice(0, 10)) {
      const result = await s.check({ patient_id: p.id, date_of_service: TODAY });
      expect(result.status, p.id).toBe('inactive');
      expect(result.subscriber_on_file, p.id).toBe(false);
      expect(result.payer, p.id).toBeNull();
      expect(result.plan, p.id).toBeNull();
      expect(result.frequencies, p.id).toEqual([]);
      expect(result.messages.length, p.id).toBeGreaterThan(0);
    }
  });

  it('a patient over the frequency limit gets no negative remaining and the next period\'s start', async () => {
    const s = await boot();
    // An invented, insured patient the clearinghouse answers normally for (some ids hit an outage or an ended plan).
    let id = '';
    for (let i = 1; i <= 80 && id === ''; i++) {
      const candidate = `pat_over${String(i).padStart(3, '0')}`;
      s.m.store.put('patient', candidate, patient(candidate));
      const probe = await s.check({ patient_id: candidate, date_of_service: TODAY });
      if (probe.status === 'active' && probe.subscriber_on_file) id = candidate;
    }
    expect(id).not.toBe('');

    const book = [
      ...['2026-01-01', '2026-02-10', '2026-04-14', '2026-06-16', '2026-09-08'].map((d, i) => visit(`apt_over_p${i}`, id, d, ['D1110'])),
      ...['2026-03-03', '2026-05-05', '2026-08-04'].map((d, i) => visit(`apt_over_e${i}`, id, d, ['D0120', 'D0140'])),
      visit('apt_over_b0', id, '2026-03-03', ['D0274']),
      visit('apt_over_b1', id, '2026-10-06', ['D0274']),
      visit('apt_over_x0', id, '2025-03-04', ['D0330']),
      // none of these counts: last year, not completed, another patient, another code
      visit('apt_over_n0', id, '2025-12-31', ['D1110']),
      visit('apt_over_n1', id, '2026-07-07', ['D1110'], 'cancelled'),
      visit('apt_over_n2', id, '2026-12-15', ['D1110'], 'scheduled'),
      visit('apt_over_n3', id, '2026-07-08', ['D1120']),
      visit('apt_over_n4', 'pat_somebody_else', '2026-07-09', ['D1110']),
    ];
    for (const a of book) s.m.store.put('appointment', a.id, a);

    const result = await s.check({ patient_id: id, date_of_service: TODAY });
    const f = (code: string) => result.frequencies.find((x) => x.code === code);
    expect(f('D1110')).toMatchObject({ allowed: 2, used: 5, next_eligible_on: '2027-01-01' });
    expect(f('D0120')).toMatchObject({ allowed: 2, used: 3, next_eligible_on: '2027-01-01' });
    expect(f('D0274')).toMatchObject({ allowed: 1, used: 2, next_eligible_on: '2027-01-01' });
    expect(f('D0330')).toMatchObject({ allowed: 1, used: 1, next_eligible_on: '2028-03-04' });
    expect(result.plan?.remaining_cents).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(result.plan?.remaining_cents)).toBe(true);

    // a date of service before a visit never counts it: on 2026-03-01 only the two January and February cleanings are behind
    const early = await s.check({ patient_id: id, date_of_service: '2026-03-01' });
    const e = (code: string) => early.frequencies.find((x) => x.code === code);
    expect(e('D1110')).toMatchObject({ used: 2, next_eligible_on: '2027-01-01' });
    expect(e('D0120')).toMatchObject({ used: 0, next_eligible_on: null });
    expect(e('D0274')).toMatchObject({ used: 0, next_eligible_on: null });
    expect(early.messages.some((m) => m.startsWith('D0274'))).toBe(false);

    // the same chart, a year later: nothing used yet in that calendar year; the pano of 2025-03-04 is still inside the
    // rolling 3 years, and it reopens exactly three years after it was taken
    const at = async (date: string) => (await s.check({ patient_id: id, date_of_service: date })).frequencies;
    const next = await at('2027-02-01');
    expect(next.find((x) => x.code === 'D1110')).toMatchObject({ used: 0, next_eligible_on: null });
    expect(next.find((x) => x.code === 'D0330')).toMatchObject({ used: 1, next_eligible_on: '2028-03-04' });
    // 2028-02-01 is still within three years of the pano, so the limit is still reached (a calendar block would say 0)
    expect((await at('2028-02-01')).find((x) => x.code === 'D0330')).toMatchObject({ used: 1, next_eligible_on: '2028-03-04' });
    // exactly three years on, the pano has aged out
    expect((await at('2028-03-03')).find((x) => x.code === 'D0330')).toMatchObject({ used: 1, next_eligible_on: '2028-03-04' });
    expect((await at('2028-03-04')).find((x) => x.code === 'D0330')).toMatchObject({ used: 0, next_eligible_on: null });

    // used above allowed: the date comes from the (used - allowed + 1)-th oldest service, here the second
    s.m.store.put('appointment', 'apt_over_x1', visit('apt_over_x1', id, '2026-06-01', ['D0330']));
    expect((await at(TODAY)).find((x) => x.code === 'D0330')).toMatchObject({ used: 2, next_eligible_on: '2029-06-01' });
    expect((await at('2028-03-04')).find((x) => x.code === 'D0330')).toMatchObject({ used: 1, next_eligible_on: '2029-06-01' });
  });

  describe('the seed decides the answer', () => {
    // One mocks process `a` (SEED) serves both tests. It is moved out of the per-test cleanup lists and closed after them.
    let a: Session;
    let held: { running: RunningMocks[]; clients: Client[] } = { running: [], clients: [] };
    beforeAll(async () => {
      a = await boot();
      held = { running: running.splice(0), clients: clients.splice(0) };
    });
    afterAll(async () => {
      for (const c of held.clients) await c.close();
      for (const r of held.running) await r.close();
    });
    // the outer afterEach unfreezes the clock; `a`'s answers read it
    beforeEach(() => setClockForTests(() => phoenix(TODAY, '10:00')));

    it('the same patient and date give the same answer', async () => {
      const insured = patientsOf(a).filter((p) => p.insurance !== null);
      const picks = [0, 17, 59, 101].map((i) => insured[i]?.id ?? '');
      const first = [];
      for (const id of picks) first.push(await a.check({ patient_id: id, date_of_service: TODAY }));
      // asked again, in a different order
      for (const id of [...picks].reverse()) {
        expect(await a.check({ patient_id: id, date_of_service: TODAY }), id).toEqual(first[picks.indexOf(id)]);
      }
      // and by a second, freshly seeded mocks process with the same seed
      const b = await boot();
      for (const id of picks) expect(await b.check({ patient_id: id, date_of_service: TODAY }), id).toEqual(first[picks.indexOf(id)]);
    });

    it('a different seed changes the outcome for somebody', async () => {
      const c = await boot(SEED + 1);
      let differs = 0;
      for (const p of patientsOf(c).filter((x) => x.insurance !== null).slice(0, 60)) {
        const other = await c.check({ patient_id: p.id, date_of_service: TODAY });
        const same = await a.check({ patient_id: p.id, date_of_service: TODAY }).catch(() => null);
        if (JSON.stringify(other.plan) !== JSON.stringify(same?.plan)) differs += 1;
        if (differs > 0) break;
      }
      expect(differs).toBeGreaterThan(0);
    });
  });

  it('a payer outage clears after ten minutes of mock time', async () => {
    const s = await boot();
    let outage = '';
    for (const p of patientsOf(s).filter((x) => x.insurance !== null)) {
      if ((await s.check({ patient_id: p.id, date_of_service: TODAY })).status === 'payer_unavailable') {
        outage = p.id;
        break;
      }
    }
    expect(outage).not.toBe('');

    const down = await s.check({ patient_id: outage, date_of_service: TODAY });
    expect(down).toMatchObject({ status: 'payer_unavailable', plan: null, frequencies: [], coverage: [] });
    expect(down.messages.length).toBeGreaterThan(0);

    await s.advance(9 * 60_000 + 59_000);
    expect((await s.check({ patient_id: outage, date_of_service: TODAY })).status).toBe('payer_unavailable');
    await s.advance(10 * 60_000);
    const up = await s.check({ patient_id: outage, date_of_service: TODAY });
    expect(up.status).toBe('active');
    expect(up.plan).not.toBeNull();
    // it stays up: the outage was a one-time event for the patient
    expect((await s.check({ patient_id: outage, date_of_service: TODAY })).status).toBe('active');

    // a reset clears the mock's memory of it
    const res = await fetch(`${s.m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${s.m.adminToken}` } });
    expect(res.status).toBe(200);
    await s.advance(0);
    expect((await s.check({ patient_id: outage, date_of_service: TODAY })).status).toBe('payer_unavailable');
  });

  it('about 8% of insured patients are inactive, 4% have no subscriber on file and 3% hit an outage', async () => {
    const s = await boot();
    const counts = { inactive: 0, noSubscriber: 0, outage: 0, normal: 0 };
    const insured = patientsOf(s).filter((p) => p.insurance !== null);
    for (const p of insured) {
      const r = await s.check({ patient_id: p.id, date_of_service: TODAY });
      if (r.status === 'inactive') counts.inactive += 1;
      else if (r.status === 'payer_unavailable') counts.outage += 1;
      else if (!r.subscriber_on_file) counts.noSubscriber += 1;
      else counts.normal += 1;
    }
    const share = (n: number): number => (100 * n) / insured.length;
    expect(share(counts.inactive), JSON.stringify(counts)).toBeGreaterThan(4);
    expect(share(counts.inactive), JSON.stringify(counts)).toBeLessThan(13);
    expect(share(counts.noSubscriber), JSON.stringify(counts)).toBeGreaterThan(1.5);
    expect(share(counts.noSubscriber), JSON.stringify(counts)).toBeLessThan(8);
    expect(share(counts.outage), JSON.stringify(counts)).toBeGreaterThan(0.5);
    expect(share(counts.outage), JSON.stringify(counts)).toBeLessThan(7);
    expect(share(counts.normal), JSON.stringify(counts)).toBeGreaterThan(75);
  });

  it('an unknown patient is not_found', async () => {
    const s = await boot();
    expect((await s.fail('check_eligibility', { patient_id: 'pat_nobody', date_of_service: TODAY })).code).toBe('not_found');
    expect((await s.fail('check_eligibility', { patient_id: 'pat_0001', date_of_service: '2026-13-40' })).code).toBe('invalid_args');
  });
});
