import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { Patient, PatientDocument } from '../../integrations/contracts/pms.js';
import { REFERRAL_TOOLS, SPECIALTIES, type Specialist } from '../../integrations/contracts/referral.js';
import { setClockForTests } from '../../lib/clock.js';
import { weekdayOf } from '../../lib/time.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { referralModule } from './module.js';

const TODAY = '2026-11-10'; // a Tuesday
const SEED = 20261110;
const PLANS = ['ppo', 'hmo', 'ahcccs', 'va'] as const;

/** Practice time (America/Phoenix is UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): number => Date.parse(`${date}T${time}:00-07:00`);

type Tools = typeof REFERRAL_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

interface Session {
  m: RunningMocks;
  clock(time: string, date?: string): void;
  call<N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N>>;
  fail(name: keyof Tools, args: unknown): Promise<{ code: string; message: string }>;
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
  const m = await startMocks({ modules: [dentrixModule, referralModule], seed: SEED });
  running.push(m);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/referral-network`), {
      requestInit: { headers: { authorization: `Bearer ${m.token('referral_network')}` } },
    }),
  );
  clients.push(client);
  return {
    m,
    clock(time, date = TODAY) {
      at = phoenix(date, time);
    },
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} answered with ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      return REFERRAL_TOOLS[name].output.parse(result.structuredContent) as Out<typeof name>;
    },
    async fail(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      return result.structuredContent as { code: string; message: string };
    },
  };
}

// ------------------------------------------------------------------------------------------------ fixtures

function patient(id: string): Patient {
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
  };
}

function chart(s: Session): void {
  s.m.store.put('patient', 'pat_ref001', patient('pat_ref001'));
  s.m.store.put('patient', 'pat_ref_other', patient('pat_ref_other'));
  const docs: PatientDocument[] = [
    { id: 'doc_ref_x', patient_id: 'pat_ref001', kind: 'xray', title: 'X-ray', created_on: '2026-10-01' },
    { id: 'doc_ref_other', patient_id: 'pat_ref_other', kind: 'xray', title: 'X-ray', created_on: '2026-10-01' },
  ];
  for (const d of docs) s.m.store.put('document', d.id, d);
}

const REASON = 'Persistent pain on the lower left, tooth 19 needs a specialist opinion.';
const byDistance = (a: Specialist, b: Specialist): number => a.distance_miles - b.distance_miles || a.id.localeCompare(b.id);
const byOpening = (a: Specialist, b: Specialist): number => a.next_available.localeCompare(b.next_available) || byDistance(a, b);

describe('search_specialists', () => {
  it('specialists are filtered by specialty and plan and ordered by urgency', async () => {
    const s = await boot();
    let ordersDiffer = 0;
    let narrowed = 0;
    for (const specialty of SPECIALTIES) {
      const all = (await s.call('search_specialists', { specialty })).specialists;
      expect(all.length, specialty).toBeGreaterThanOrEqual(2);
      expect(all.length, specialty).toBeLessThanOrEqual(4);
      expect(new Set(all.map((x) => x.id)).size, specialty).toBe(all.length);
      for (const x of all) {
        expect(x.specialty).toBe(specialty);
        expect(x.id).toMatch(/^spec_/);
        expect(x.accepts.length, x.id).toBeGreaterThan(0);
        expect(x.next_available >= TODAY, x.id).toBe(true);
        expect(['sat', 'sun']).not.toContain(weekdayOf(x.next_available));
        expect(x.distance_miles, x.id).toBeLessThanOrEqual(40);
      }
      // a routine search is ordered by distance, an urgent one by the earliest opening
      expect(all.map((x) => x.id), specialty).toEqual([...all].sort(byDistance).map((x) => x.id));
      const routine = (await s.call('search_specialists', { specialty, urgency: 'routine' })).specialists;
      expect(routine.map((x) => x.id)).toEqual(all.map((x) => x.id));
      const urgent = (await s.call('search_specialists', { specialty, urgency: 'urgent' })).specialists;
      expect(urgent.map((x) => x.id), specialty).toEqual([...all].sort(byOpening).map((x) => x.id));
      if (urgent.map((x) => x.id).join() !== routine.map((x) => x.id).join()) ordersDiffer += 1;

      for (const plan_type of PLANS) {
        const some = (await s.call('search_specialists', { specialty, plan_type })).specialists;
        expect(some.map((x) => x.id), `${specialty} ${plan_type}`).toEqual(all.filter((x) => x.accepts.includes(plan_type)).map((x) => x.id));
        expect(some.length, `a demo needs a ${specialty} taking ${plan_type}`).toBeGreaterThan(0);
        if (some.length < all.length) narrowed += 1;
        const both = (await s.call('search_specialists', { specialty, plan_type, urgency: 'urgent' })).specialists;
        expect(both.map((x) => x.id)).toEqual(urgent.filter((x) => x.accepts.includes(plan_type)).map((x) => x.id));
      }
    }
    // the filters and the ordering really change the answer
    expect(ordersDiffer).toBeGreaterThanOrEqual(2);
    expect(narrowed).toBeGreaterThanOrEqual(6);

    // openings follow the mock date
    s.clock('10:00', '2026-12-01');
    const later = (await s.call('search_specialists', { specialty: 'endodontics' })).specialists;
    for (const x of later) expect(x.next_available >= '2026-12-01').toBe(true);

    expect((await s.fail('search_specialists', { specialty: 'cardiology' })).code).toBe('invalid_args');
  });
});

describe('referrals', () => {
  it('a referral moves from sent to scheduled as mock time passes', async () => {
    const s = await boot();
    chart(s);
    const spec = (await s.call('search_specialists', { specialty: 'endodontics' })).specialists[0];
    const specialist_id = spec?.id ?? '';
    const send = (urgency: 'routine' | 'urgent' = 'routine') =>
      s.call('send_referral', { patient_id: 'pat_ref001', specialist_id, reason: REASON, urgency, document_ids: ['doc_ref_x'] });
    const status = (id: string) => s.call('get_referral_status', { referral_id: id });

    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      const sent = await send(i % 5 === 0 ? 'urgent' : 'routine');
      expect(sent.status).toBe('sent');
      expect(sent.referral_id).toMatch(/^ref_/);
      ids.push(sent.referral_id);
    }
    expect(new Set(ids).size).toBe(60);
    const first = ids[0] ?? '';

    // Tuesday 10:00 sent -> 12:00 received -> Wednesday 12:00 scheduled (or declined)
    expect(await status(first)).toEqual({ status: 'sent', appointment_date: null, updated_at: '2026-11-10T17:00:00.000Z' });
    s.clock('11:59');
    expect((await status(first)).status).toBe('sent');
    s.clock('12:00');
    expect(await status(first)).toEqual({ status: 'received', appointment_date: null, updated_at: '2026-11-10T19:00:00.000Z' });
    s.clock('11:59', '2026-11-11');
    for (const id of ids) expect((await status(id)).status, id).toBe('received');
    s.clock('12:00', '2026-11-11');
    const decided = await Promise.all(ids.map(async (id) => ({ id, ...(await status(id)) })));
    const scheduled = decided.filter((r) => r.status === 'scheduled');
    const declined = decided.filter((r) => r.status === 'declined');
    expect(scheduled.length + declined.length).toBe(60);
    // about 10% decline
    expect(declined.length).toBeGreaterThan(0);
    expect(declined.length).toBeLessThan(16);
    for (const r of declined) {
      expect(r.appointment_date, r.id).toBeNull();
      expect(r.updated_at, r.id).toBe('2026-11-11T19:00:00.000Z');
    }
    for (const r of scheduled) {
      const date = r.appointment_date ?? '';
      expect(date > '2026-11-11', r.id).toBe(true);
      expect(['sat', 'sun']).not.toContain(weekdayOf(date));
      expect(r.updated_at, r.id).toBe('2026-11-11T19:00:00.000Z');
    }

    // completed once the mock date passes the appointment; a declined one never completes
    const one = scheduled[0];
    const day = one?.appointment_date ?? '';
    s.clock('16:30', day);
    expect((await status(one?.id ?? '')).status).toBe('scheduled');
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    s.clock('09:00', next);
    expect(await status(one?.id ?? '')).toMatchObject({ status: 'completed', appointment_date: day });
    s.clock('09:00', '2027-03-01');
    for (const r of scheduled) expect((await status(r.id)).status, r.id).toBe('completed');
    for (const r of declined) expect((await status(r.id)).status, r.id).toBe('declined');
  });

  it('an appointment is never before the specialist\'s opening at the time the referral was sent', async () => {
    const s = await boot();
    chart(s);
    // spec_endo_01 is six business days out: its first opening from Tuesday 2026-11-10 is Wednesday 2026-11-18
    const endo = (await s.call('search_specialists', { specialty: 'endodontics' })).specialists.find((x) => x.id === 'spec_endo_01');
    expect(endo?.next_available).toBe('2026-11-18');
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) {
      ids.push((await s.call('send_referral', { patient_id: 'pat_ref001', specialist_id: 'spec_endo_01', reason: REASON, urgency: 'urgent', document_ids: [] })).referral_id);
    }
    s.clock('12:00', '2026-11-11'); // scheduled, two days after sending; an urgent one would otherwise be seen 1 to 3 days on
    const seen = await Promise.all(ids.map((id) => s.call('get_referral_status', { referral_id: id })));
    const scheduled = seen.filter((r) => r.status === 'scheduled');
    expect(scheduled.length).toBeGreaterThan(30);
    for (const r of scheduled) expect(r.appointment_date !== null && r.appointment_date >= '2026-11-18', String(r.appointment_date)).toBe(true);
    // the opening it was sent against stays the floor when the date moves on
    s.clock('12:00', '2026-12-20');
    for (const id of ids) {
      const r = await s.call('get_referral_status', { referral_id: id });
      if (r.appointment_date !== null) expect(r.appointment_date >= '2026-11-18', id).toBe(true);
    }
  });

  it('a Friday referral is scheduled on Tuesday, a business day after it is received', async () => {
    const s = await boot();
    chart(s);
    const specialist_id = (await s.call('search_specialists', { specialty: 'periodontics' })).specialists[0]?.id ?? '';
    s.clock('16:00', '2026-11-13'); // Friday
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      ids.push((await s.call('send_referral', { patient_id: 'pat_ref001', specialist_id, reason: REASON, urgency: 'routine', document_ids: [] })).referral_id);
    }
    s.clock('12:00', '2026-11-14'); // received at 18:00 Friday
    expect((await s.call('get_referral_status', { referral_id: ids[0] ?? '' })).status).toBe('received');
    s.clock('12:00', '2026-11-16'); // Monday
    expect((await s.call('get_referral_status', { referral_id: ids[0] ?? '' })).status).toBe('received');
    s.clock('07:59', '2026-11-17');
    expect((await s.call('get_referral_status', { referral_id: ids[0] ?? '' })).status).toBe('received');
    s.clock('08:00', '2026-11-17'); // Tuesday
    for (const id of ids) expect(['scheduled', 'declined']).toContain((await s.call('get_referral_status', { referral_id: id })).status);
  });

  it('refuses what it cannot find or what is badly formed', async () => {
    const s = await boot();
    chart(s);
    const specialist_id = (await s.call('search_specialists', { specialty: 'endodontics' })).specialists[0]?.id ?? '';
    const ok: In<'send_referral'> = { patient_id: 'pat_ref001', specialist_id, reason: REASON, urgency: 'urgent', document_ids: ['doc_ref_x'] };
    expect((await s.fail('send_referral', { ...ok, patient_id: 'pat_nobody' })).code).toBe('not_found');
    expect((await s.fail('send_referral', { ...ok, specialist_id: 'spec_nobody' })).code).toBe('not_found');
    expect((await s.fail('send_referral', { ...ok, document_ids: ['doc_missing'] })).code).toBe('not_found');
    expect((await s.fail('send_referral', { ...ok, document_ids: ['doc_ref_other'] })).code).toBe('not_found');
    expect((await s.fail('send_referral', { ...ok, reason: 'short' })).code).toBe('invalid_args');
    expect((await s.fail('send_referral', { ...ok, urgency: 'whenever' })).code).toBe('invalid_args');
    expect((await s.fail('get_referral_status', { referral_id: 'ref_9999' })).code).toBe('not_found');
    expect(s.m.store.list('referral')).toEqual([]);

    // a reset clears the referrals
    await s.call('send_referral', ok);
    expect(s.m.store.list('referral')).toHaveLength(1);
    const res = await fetch(`${s.m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${s.m.adminToken}` } });
    expect(res.status).toBe(200);
    expect(s.m.store.list('referral')).toEqual([]);
  });
});
