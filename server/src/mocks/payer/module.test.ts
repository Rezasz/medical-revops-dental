import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { PAYER_PORTAL_TOOLS } from '../../integrations/contracts/payerPortal.js';
import type { Appointment, Patient, PatientDocument } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { payerModule } from './module.js';

const TODAY = '2026-11-10'; // a Tuesday
const SEED = 20261110;

/** Practice time (America/Phoenix is UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): number => Date.parse(`${date}T${time}:00-07:00`);

type Tools = typeof PAYER_PORTAL_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

interface Session {
  m: RunningMocks;
  /** Moves the mocks' clock to a time on `date` in Phoenix. */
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
  const m = await startMocks({ modules: [dentrixModule, payerModule], seed: SEED });
  running.push(m);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/payer-portal`), {
      requestInit: { headers: { authorization: `Bearer ${m.token('payer_portal')}` } },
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
      return PAYER_PORTAL_TOOLS[name].output.parse(result.structuredContent) as Out<typeof name>;
    },
    async fail(name, args) {
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(result.isError, `${name} should be a tool error`).toBe(true);
      return result.structuredContent as { code: string; message: string };
    },
  };
}

// ------------------------------------------------------------------------------------------------ fixtures

function patient(id: string, plan: Patient['insurance'] = { carrier: 'AHCCCS', plan_type: 'ahcccs', member_id_last4: '0000' }): Patient {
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
    insurance: plan,
    recall_type: null,
    recall_due: null,
    last_visit: null,
    medical_alert: false,
    status: 'active',
    created_at: '2024-01-01T10:00:00.000Z',
    updated_at: '2024-01-01T10:00:00.000Z',
  };
}

function document(id: string, patient_id: string, kind: PatientDocument['kind']): PatientDocument {
  return { id, patient_id, kind, title: 'Chart document', created_on: '2026-10-01' };
}

function visit(id: string, patient_id: string, date = '2026-11-09', status: Appointment['status'] = 'completed'): Appointment {
  return {
    id,
    patient_id,
    provider_id: 'prov_ashtiani',
    operatory_id: 'op_1',
    date,
    start: '09:00',
    end: '10:00',
    type: 'filling',
    procedures: ['D2391'],
    status,
    booked_by: 'staff',
    note: null,
    created_at: '2026-11-01T10:00:00.000Z',
    updated_at: '2026-11-01T10:00:00.000Z',
  };
}

/** An AHCCCS patient with a chart: an x-ray, a perio chart and a treatment plan; and a second patient with an x-ray. */
function chart(s: Session, id = 'pat_pay001'): { xray: string; perio: string; plan: string; others: string } {
  s.m.store.put('patient', id, patient(id));
  s.m.store.put('patient', 'pat_pay_other', patient('pat_pay_other'));
  const docs = [document(`doc_${id}_x`, id, 'xray'), document(`doc_${id}_p`, id, 'perio_chart'), document(`doc_${id}_t`, id, 'treatment_plan'), document('doc_other_x', 'pat_pay_other', 'xray')];
  for (const d of docs) s.m.store.put('document', d.id, d);
  return { xray: `doc_${id}_x`, perio: `doc_${id}_p`, plan: `doc_${id}_t`, others: 'doc_other_x' };
}

const NARRATIVE = 'Tooth 14 has a fractured cusp and a deep restoration; a crown is the only way to keep it.';

// ------------------------------------------------------------------------------------------------ requirements

describe('get_authorization_requirements', () => {
  it('AHCCCS needs authorization for a crown with an x-ray and a narrative, not for a cleaning', async () => {
    const s = await boot();
    const ahcccs = await s.call('get_authorization_requirements', {
      payer: 'ahcccs',
      procedures: ['D2740', 'D1110', 'D3330', 'D5110', 'D5213', 'D6240', 'D6750', 'D0120', 'D2391', 'D4910', 'D7140'],
    });
    const need = (code: string) => ahcccs.requirements.find((r) => r.code === code);
    for (const code of ['D2740', 'D3330', 'D5110', 'D5213', 'D6240', 'D6750']) {
      expect(need(code), code).toEqual({ code, needs_authorization: true, documents: ['xray', 'narrative'] });
    }
    for (const code of ['D1110', 'D0120', 'D2391', 'D4910', 'D7140']) {
      expect(need(code), code).toEqual({ code, needs_authorization: false, documents: [] });
    }
    // in the order asked
    expect(ahcccs.requirements.map((r) => r.code)).toEqual(['D2740', 'D1110', 'D3330', 'D5110', 'D5213', 'D6240', 'D6750', 'D0120', 'D2391', 'D4910', 'D7140']);

    // the codes at the edges of the ranges
    const edges = await s.call('get_authorization_requirements', { payer: 'ahcccs', procedures: ['D2699', 'D2700', 'D2799', 'D2800', 'D5099', 'D5100', 'D5299', 'D5300', 'D6199', 'D6200', 'D6799', 'D6800'] });
    expect(edges.requirements.map((r) => r.needs_authorization)).toEqual([false, true, true, false, false, true, true, false, false, true, true, false]);

    // the VA covers care only through its own authorization: no code needs a separate submission
    const va = await s.call('get_authorization_requirements', { payer: 'va', procedures: ['D2740', 'D1110'] });
    expect(va.requirements).toEqual([
      { code: 'D2740', needs_authorization: false, documents: [] },
      { code: 'D1110', needs_authorization: false, documents: [] },
    ]);

    expect((await s.fail('get_authorization_requirements', { payer: 'ahcccs', procedures: ['crown'] })).code).toBe('invalid_args');
    expect((await s.fail('get_authorization_requirements', { payer: 'ahcccs', procedures: [] })).code).toBe('invalid_args');
  });
});

// ------------------------------------------------------------------------------------------------ AHCCCS

describe('submit_authorization', () => {
  it('a submission without a required document is invalid_args', async () => {
    const s = await boot();
    const c = chart(s);
    const base: { patient_id: string; payer: 'ahcccs'; procedures: string[]; narrative: string } = { patient_id: 'pat_pay001', payer: 'ahcccs', procedures: ['D2740'], narrative: NARRATIVE };

    expect((await s.fail('submit_authorization', { ...base, documents: [] })).code).toBe('invalid_args');
    // a perio chart is not the x-ray the crown needs
    expect((await s.fail('submit_authorization', { ...base, documents: [{ kind: 'perio_chart', document_id: c.perio }] })).code).toBe('invalid_args');
    // a document filed under the wrong kind
    expect((await s.fail('submit_authorization', { ...base, documents: [{ kind: 'xray', document_id: c.plan }] })).code).toBe('invalid_args');
    // nothing here needs an authorization
    expect((await s.fail('submit_authorization', { ...base, procedures: ['D1110'], documents: [{ kind: 'xray', document_id: c.xray }] })).code).toBe('invalid_args');
    // a narrative that is too short
    expect((await s.fail('submit_authorization', { ...base, narrative: 'too short', documents: [{ kind: 'xray', document_id: c.xray }] })).code).toBe('invalid_args');

    // a document that is not on this patient's chart
    expect((await s.fail('submit_authorization', { ...base, documents: [{ kind: 'xray', document_id: c.others }] })).code).toBe('not_found');
    expect((await s.fail('submit_authorization', { ...base, documents: [{ kind: 'xray', document_id: 'doc_missing' }] })).code).toBe('not_found');
    expect((await s.fail('submit_authorization', { ...base, patient_id: 'pat_nobody', documents: [{ kind: 'xray', document_id: c.xray }] })).code).toBe('not_found');

    // none of the refusals stored anything
    expect(s.m.store.list('authorization')).toEqual([]);

    const ok = await s.call('submit_authorization', { ...base, documents: [{ kind: 'xray', document_id: c.xray }, { kind: 'treatment_plan', document_id: c.plan }] });
    expect(ok.status).toBe('submitted');
    expect(ok.authorization_id).toMatch(/^auth_/);
    expect(s.m.store.list('authorization')).toHaveLength(1);
  });

  it('an AHCCCS submission for a patient on another plan, or none, is invalid_args', async () => {
    const s = await boot();
    const c = chart(s);
    s.m.store.put('patient', 'pat_pay_ppo', patient('pat_pay_ppo', { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '2222' }));
    s.m.store.put('patient', 'pat_pay_none', { ...patient('pat_pay_none'), insurance: null });
    for (const id of ['pat_pay_ppo', 'pat_pay_none']) {
      s.m.store.put('document', `doc_${id}_x`, document(`doc_${id}_x`, id, 'xray'));
      const refused = await s.fail('submit_authorization', {
        patient_id: id,
        payer: 'ahcccs',
        procedures: ['D2740'],
        narrative: NARRATIVE,
        documents: [{ kind: 'xray', document_id: `doc_${id}_x` }],
      });
      expect(refused.code, id).toBe('invalid_args');
    }
    expect(s.m.store.list('authorization')).toEqual([]);
    // the same request for the AHCCCS patient goes through
    const ok = await s.call('submit_authorization', { patient_id: 'pat_pay001', payer: 'ahcccs', procedures: ['D2740'], narrative: NARRATIVE, documents: [{ kind: 'xray', document_id: c.xray }] });
    expect(ok.status).toBe('submitted');
  });

  it('an authorization reaches a decision as mock time passes', async () => {
    const s = await boot();
    const c = chart(s);
    const submit = async () =>
      (await s.call('submit_authorization', { patient_id: 'pat_pay001', payer: 'ahcccs', procedures: ['D2740'], narrative: NARRATIVE, documents: [{ kind: 'xray', document_id: c.xray }] })).authorization_id;
    const status = (id: string) => s.call('get_authorization_status', { authorization_id: id });

    // Tuesday 10:00 -> in review at 11:00 -> decided Thursday 10:00
    const id = await submit();
    const sent = await status(id);
    expect(sent).toMatchObject({ status: 'submitted', decided_at: null, valid_until: null, updated_at: '2026-11-10T17:00:00.000Z' });
    s.clock('10:59');
    expect((await status(id)).status).toBe('submitted');
    s.clock('11:00');
    expect(await status(id)).toMatchObject({ status: 'in_review', decided_at: null, updated_at: '2026-11-10T18:00:00.000Z' });
    s.clock('10:00', '2026-11-11'); // Wednesday
    expect((await status(id)).status).toBe('in_review');
    s.clock('09:59', '2026-11-12');
    expect((await status(id)).status).toBe('in_review');
    s.clock('10:00', '2026-11-12');
    const decided = await status(id);
    expect(['approved', 'denied', 'more_info']).toContain(decided.status);
    expect(decided.decided_at).toBe('2026-11-12T17:00:00.000Z');
    expect(decided.updated_at).toBe(decided.decided_at);
    if (decided.status === 'approved') expect(decided.valid_until).toBe('2027-05-11'); // 180 days on
    else {
      expect(decided.valid_until).toBeNull();
      expect(decided.note).not.toBeNull();
    }
    // and it stays decided, with the same answer
    s.clock('12:00', '2026-12-30');
    expect(await status(id)).toEqual(decided);

    // a Friday submission is decided on Tuesday
    s.clock('10:00', '2026-11-13');
    const friday = await submit();
    s.clock('12:00', '2026-11-14'); // Saturday: in review since Friday 11:00
    expect((await status(friday)).status).toBe('in_review');
    s.clock('12:00', '2026-11-16'); // Monday
    expect((await status(friday)).status).toBe('in_review');
    s.clock('09:59', '2026-11-17');
    expect((await status(friday)).status).toBe('in_review');
    s.clock('10:00', '2026-11-17'); // Tuesday
    const tuesday = await status(friday);
    expect(['approved', 'denied', 'more_info']).toContain(tuesday.status);
    expect(tuesday.decided_at).toBe('2026-11-17T17:00:00.000Z');

    // submitted on a Saturday: the clock starts at Monday's opening
    s.clock('12:00', '2026-11-14');
    const weekend = await submit();
    s.clock('08:30', '2026-11-16');
    expect((await status(weekend)).status).toBe('submitted');
    s.clock('09:00', '2026-11-16');
    expect((await status(weekend)).status).toBe('in_review');
    s.clock('07:59', '2026-11-18');
    expect((await status(weekend)).status).toBe('in_review');
    s.clock('08:00', '2026-11-18');
    expect((await status(weekend)).decided_at).toBe('2026-11-18T15:00:00.000Z');

    expect((await s.fail('get_authorization_status', { authorization_id: 'auth_9999' })).code).toBe('not_found');
  });

  it('about 80% of decisions approve, 10% deny and 10% ask for more information', async () => {
    const s = await boot();
    const c = chart(s);
    const ids: string[] = [];
    for (let i = 0; i < 150; i++) {
      ids.push((await s.call('submit_authorization', { patient_id: 'pat_pay001', payer: 'ahcccs', procedures: ['D3330'], narrative: NARRATIVE, documents: [{ kind: 'xray', document_id: c.xray }] })).authorization_id);
    }
    expect(new Set(ids).size).toBe(150);
    s.clock('10:00', '2026-11-20');
    const counts: Record<string, number> = { approved: 0, denied: 0, more_info: 0 };
    for (const id of ids) {
      const r = await s.call('get_authorization_status', { authorization_id: id });
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    }
    const note = JSON.stringify(counts);
    expect(counts.approved, note).toBeGreaterThan(105);
    expect(counts.approved, note).toBeLessThan(135);
    expect(counts.denied, note).toBeGreaterThan(2);
    expect(counts.more_info, note).toBeGreaterThan(2);
    expect((counts.approved ?? 0) + (counts.denied ?? 0) + (counts.more_info ?? 0), note).toBe(150);
  });
});

// ------------------------------------------------------------------------------------------------ VA

describe('the VA authorization', () => {
  /** Invented patients on the VA plan, so the hash gives every state. */
  function vaPatients(s: Session, n = 100): string[] {
    const ids: string[] = [];
    for (let i = 1; i <= n; i++) {
      const id = `pat_va${String(i).padStart(3, '0')}`;
      s.m.store.put('patient', id, patient(id, { carrier: 'VA Community Care', plan_type: 'va', member_id_last4: '1111' }));
      ids.push(id);
    }
    return ids;
  }

  async function firstWith(s: Session, ids: string[], status: 'pending' | 'approved' | 'expired') {
    for (const id of ids) {
      const { authorization } = await s.call('get_va_authorization', { patient_id: id });
      if (authorization?.status === status) return { id, authorization };
    }
    throw new Error(`no ${status} authorization among ${ids.length} patients`);
  }

  it("the VA's two stages: a treatment record needs an approved, unexpired authorization that covers the codes, and uses a visit", async () => {
    const s = await boot();
    const ids = vaPatients(s);

    // stage 1: others have none; of VA patients about 70% are approved, 15% pending, 15% expired
    s.m.store.put('patient', 'pat_ppo', patient('pat_ppo', { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '2222' }));
    s.m.store.put('patient', 'pat_none', { ...patient('pat_none'), insurance: null });
    expect(await s.call('get_va_authorization', { patient_id: 'pat_ppo' })).toEqual({ authorization: null });
    expect(await s.call('get_va_authorization', { patient_id: 'pat_none' })).toEqual({ authorization: null });
    expect((await s.fail('get_va_authorization', { patient_id: 'pat_nobody' })).code).toBe('not_found');
    const tally: Record<string, number> = { approved: 0, pending: 0, expired: 0 };
    for (const id of ids) {
      const a = (await s.call('get_va_authorization', { patient_id: id })).authorization;
      expect(a, id).not.toBeNull();
      tally[a?.status ?? 'x'] = (tally[a?.status ?? 'x'] ?? 0) + 1;
    }
    const note = JSON.stringify(tally);
    expect(tally.approved, note).toBeGreaterThan(55);
    expect(tally.approved, note).toBeLessThan(85);
    expect(tally.pending, note).toBeGreaterThan(4);
    expect(tally.expired, note).toBeGreaterThan(4);

    // an approved one is valid for 180 days and has visits left
    const ok = await firstWith(s, ids, 'approved');
    const auth = ok.authorization;
    expect(auth.id).toMatch(/^vaauth_/);
    expect(auth.approved_codes.length).toBeGreaterThan(0);
    expect(auth.visits_allowed).toBeGreaterThan(auth.visits_used);
    expect(auth.valid_from <= TODAY && TODAY <= auth.valid_until).toBe(true);
    const days = (Date.parse(`${auth.valid_until}T00:00:00Z`) - Date.parse(`${auth.valid_from}T00:00:00Z`)) / 86_400_000;
    expect(days).toBe(180);

    s.m.store.put('appointment', 'apt_va_1', visit('apt_va_1', ok.id));
    s.m.store.put('appointment', 'apt_va_2', visit('apt_va_2', ok.id));
    s.m.store.put('appointment', 'apt_va_other', visit('apt_va_other', 'pat_ppo'));
    s.m.store.put('document', 'doc_va_notes', document('doc_va_notes', ok.id, 'consent'));
    s.m.store.put('document', 'doc_ppo_notes', document('doc_ppo_notes', 'pat_ppo', 'consent'));
    const code = auth.approved_codes[0] ?? 'D0000';
    const record = { authorization_id: auth.id, appointment_id: 'apt_va_1', procedures: [code], notes_document_id: 'doc_va_notes' };

    // refusals first: not covered, unknown ids, another patient's visit or notes; none of them uses a visit
    expect((await s.fail('submit_va_treatment_record', { ...record, procedures: [code, 'D9999'] })).code).toBe('conflict');
    expect((await s.fail('submit_va_treatment_record', { ...record, authorization_id: 'vaauth_nobody' })).code).toBe('not_found');
    expect((await s.fail('submit_va_treatment_record', { ...record, appointment_id: 'apt_missing' })).code).toBe('not_found');
    expect((await s.fail('submit_va_treatment_record', { ...record, appointment_id: 'apt_va_other' })).code).toBe('not_found');
    expect((await s.fail('submit_va_treatment_record', { ...record, notes_document_id: 'doc_ppo_notes' })).code).toBe('not_found');
    expect((await s.fail('submit_va_treatment_record', { ...record, procedures: [] })).code).toBe('invalid_args');
    // a visit that did not happen, or happened outside the authorization's dates, is not a treatment record
    const wrong = [
      visit('apt_va_cancelled', ok.id, '2026-11-09', 'cancelled'),
      visit('apt_va_scheduled', ok.id, '2026-11-09', 'scheduled'),
      visit('apt_va_before', ok.id, addDays(auth.valid_from, -1)),
      visit('apt_va_after', ok.id, addDays(auth.valid_until, 1)),
    ];
    for (const w of wrong) {
      s.m.store.put('appointment', w.id, w);
      expect((await s.fail('submit_va_treatment_record', { ...record, appointment_id: w.id })).code, w.id).toBe('conflict');
    }
    // none of them was recorded
    expect(s.m.store.list('va_record')).toEqual([]);
    expect((await s.call('get_va_authorization', { patient_id: ok.id })).authorization?.visits_used).toBe(auth.visits_used);

    // stage 2 uses one visit; sending the same visit again does not use another
    const sent = await s.call('submit_va_treatment_record', record);
    expect(sent.status).toBe('received');
    expect(sent.record_id).toMatch(/^varec_/);
    expect((await s.call('get_va_authorization', { patient_id: ok.id })).authorization?.visits_used).toBe(auth.visits_used + 1);
    expect(await s.call('submit_va_treatment_record', record)).toEqual(sent);
    expect((await s.call('get_va_authorization', { patient_id: ok.id })).authorization?.visits_used).toBe(auth.visits_used + 1);
    expect(s.m.store.list('va_record')).toHaveLength(1);

    // visits run out: the last allowed visit is taken, the next is a conflict
    for (let n = 2; n <= auth.visits_allowed - auth.visits_used; n++) {
      s.m.store.put('appointment', `apt_va_x${n}`, visit(`apt_va_x${n}`, ok.id));
      await s.call('submit_va_treatment_record', { ...record, appointment_id: `apt_va_x${n}` });
    }
    const used = (await s.call('get_va_authorization', { patient_id: ok.id })).authorization;
    expect(used?.visits_used).toBe(auth.visits_allowed);
    expect((await s.fail('submit_va_treatment_record', { ...record, appointment_id: 'apt_va_2' })).code).toBe('conflict');

    // an expired authorization takes no record
    const expired = await firstWith(s, ids, 'expired');
    expect(expired.authorization.valid_until < TODAY).toBe(true);
    s.m.store.put('appointment', 'apt_va_e', visit('apt_va_e', expired.id));
    s.m.store.put('document', 'doc_va_e', document('doc_va_e', expired.id, 'consent'));
    const forExpired = { authorization_id: expired.authorization.id, appointment_id: 'apt_va_e', procedures: [expired.authorization.approved_codes[0] ?? 'D0000'], notes_document_id: 'doc_va_e' };
    expect((await s.fail('submit_va_treatment_record', forExpired)).code).toBe('conflict');

    // a pending one is approved three business days after it was first seen (Tuesday -> Friday), and not before
    const pending = await firstWith(s, ids, 'pending');
    s.m.store.put('appointment', 'apt_va_p', visit('apt_va_p', pending.id, '2026-11-13'));
    s.m.store.put('document', 'doc_va_p', document('doc_va_p', pending.id, 'consent'));
    const forPending = { authorization_id: pending.authorization.id, appointment_id: 'apt_va_p', procedures: [pending.authorization.approved_codes[0] ?? 'D0000'], notes_document_id: 'doc_va_p' };
    expect((await s.fail('submit_va_treatment_record', forPending)).code).toBe('conflict');
    s.clock('09:59', '2026-11-13');
    expect((await s.call('get_va_authorization', { patient_id: pending.id })).authorization?.status).toBe('pending');
    s.clock('10:00', '2026-11-13');
    const approved = (await s.call('get_va_authorization', { patient_id: pending.id })).authorization;
    expect(approved).toMatchObject({ status: 'approved', valid_from: '2026-11-13', valid_until: '2027-05-12' });
    expect((await s.call('submit_va_treatment_record', forPending)).status).toBe('received');

    // the pending-then-approved one still has visits left; a year on it has run out, and that is what refuses a record
    const left = (await s.call('get_va_authorization', { patient_id: pending.id })).authorization;
    expect(left?.visits_allowed, 'the expiry case must have visits left').toBeGreaterThan(left?.visits_used ?? Infinity);
    s.m.store.put('appointment', 'apt_va_p2', visit('apt_va_p2', pending.id, '2026-11-13'));
    const forLate = { ...forPending, appointment_id: 'apt_va_p2' };
    s.clock('10:00', '2027-05-12'); // its last day
    expect((await s.call('get_va_authorization', { patient_id: pending.id })).authorization?.status).toBe('approved');
    s.clock('10:00', '2027-12-01');
    const later = (await s.call('get_va_authorization', { patient_id: pending.id })).authorization;
    expect(later).toMatchObject({ status: 'expired', visits_used: left?.visits_used });
    expect(await s.fail('submit_va_treatment_record', forLate)).toEqual({ code: 'conflict', message: 'the authorization is expired' });
    expect(s.m.store.list('va_record').filter((r) => (r as { appointment_id: string }).appointment_id === 'apt_va_p2')).toEqual([]);
  });
});
