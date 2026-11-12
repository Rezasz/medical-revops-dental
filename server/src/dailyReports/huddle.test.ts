import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { HuddleBody } from '../contracts.js';
import { openOperationsItem, updateConversation } from '../conversations/core.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Appointment, Patient, TreatmentPlan, WaitlistEntry, IncompleteNote } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { upsertCheck } from '../exceptions/store.js';
import { createScheduler } from '../workflows/scheduler.js';
import { seedWorkflows } from '../workflows/store.js';
import { huddleReport } from './huddle.js';
import { HUDDLE_SEED } from './seed.js';

// Tuesday 2026-11-10 06:59 practice time (UTC-7, no daylight saving): the huddle is prepared at 07:00.
const T_0659 = '2026-11-10T13:59:00.000Z';
const T_0700 = '2026-11-10T14:00:00.000Z';
const TODAY = '2026-11-10';

// Invented patients. The providers are the mock dataset's own (ids `prov_ashtiani` and `prov_sales`), and their names are
// only ever read back from the mirror.
const DOC = 'prov_ashtiani';
const HYG = 'prov_sales';
const NAMES: Record<string, [string, string]> = {
  p_h01: ['Zephyrine', 'Quillfeather'],
  p_h02: ['Orsolya', 'Bramblewick'],
  p_h03: ['Tavish', 'Underhill'],
  p_h04: ['Ione', 'Haverstock'],
  p_h05: ['Casimir', 'Plover'],
  p_w01: ['Wilhelmina', 'Strand'],
  p_w03: ['Barnaby', 'Pell'],
  p_r01: ['Odalys', 'Fenwick'],
  p_r02: ['Leofric', 'Marsh'],
  p_r03: ['Philippa', 'Ardent'],
  p_r04: ['Quentin', 'Vale'],
};
const PHONES: Record<string, string | null> = {
  p_h01: '+16025550101',
  p_h02: '+14805550102',
  p_h03: '+16235550103',
  p_h04: '+15205550104',
  p_h05: '+16025550105',
  p_w01: '+16025550111',
  p_w03: '+14805550113',
  p_r01: '+16235550121',
  p_r02: '+15205550122',
  p_r03: '+16025550123',
  p_r04: null,
};
interface Extra {
  insured?: boolean;
  alert?: boolean;
  recall_due?: string;
}
const EXTRA: Record<string, Extra> = {
  p_h01: { insured: true },
  p_h02: { insured: true },
  p_h03: { insured: true, alert: true },
  p_h05: { insured: true },
  p_h04: { alert: true },
  p_w01: { insured: true, alert: true },
  p_r01: { recall_due: '2026-08-12' }, // 90 days before today
  p_r02: { recall_due: '2026-10-01' }, // 40 days
  p_r03: { recall_due: '2026-07-01' }, // the most overdue, but a cleaning is booked
  p_r04: { recall_due: '2026-06-01' }, // no mobile
};
const person = (id: string): Patient => {
  const [first_name, last_name] = NAMES[id] as [string, string];
  const x = EXTRA[id] ?? {};
  return {
    id,
    first_name,
    last_name,
    date_of_birth: '1984-03-02',
    phone: PHONES[id] ?? null,
    email: `${id}@example.com`,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: x.insured ? { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '4821' } : null,
    recall_type: x.recall_due ? 'prophy' : null,
    recall_due: x.recall_due ?? null,
    last_visit: null,
    medical_alert: x.alert === true,
    status: 'active',
    created_at: '2024-01-01T10:00:00.000Z',
    updated_at: '2024-01-01T10:00:00.000Z',
  };
};
const visit = (id: string, o: { patient: string; provider: string; op: string; date?: string; start: string; end: string; type: Appointment['type']; status: Appointment['status']; procedures?: string[] }): Appointment => ({
  id,
  patient_id: o.patient,
  provider_id: o.provider,
  operatory_id: o.op,
  date: o.date ?? TODAY,
  start: o.start,
  end: o.end,
  type: o.type,
  procedures: o.procedures ?? [],
  status: o.status,
  booked_by: 'staff',
  note: null,
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:00:00.000Z',
});
const VISITS: Appointment[] = [
  visit('a_d1', { patient: 'p_h03', provider: DOC, op: 'op_1', start: '08:00', end: '09:30', type: 'crown_prep', status: 'scheduled', procedures: ['D2740'] }),
  visit('a_h1', { patient: 'p_h01', provider: HYG, op: 'op_hyg', start: '07:30', end: '08:30', type: 'prophy', status: 'scheduled' }),
  visit('a_h2', { patient: 'p_h02', provider: HYG, op: 'op_hyg', start: '08:30', end: '09:30', type: 'prophy', status: 'confirmed' }),
  // Cancelled: not a visit today, and it leaves its time free.
  visit('a_x1', { patient: 'p_h04', provider: HYG, op: 'op_hyg', start: '09:30', end: '10:30', type: 'prophy', status: 'cancelled' }),
  visit('a_h3', { patient: 'p_h04', provider: HYG, op: 'op_hyg', start: '10:30', end: '11:30', type: 'prophy', status: 'scheduled' }),
  visit('a_h4', { patient: 'p_h05', provider: HYG, op: 'op_hyg', start: '13:00', end: '14:00', type: 'prophy', status: 'completed' }),
  // A second visit for p_h02, who is counted once among the day's patients.
  visit('a_h6', { patient: 'p_h02', provider: HYG, op: 'op_hyg', start: '15:00', end: '16:30', type: 'perio_maint', status: 'scheduled' }),
  // A cleaning booked in December: p_r03 is overdue for recall, but has one.
  visit('a_f1', { patient: 'p_r03', provider: HYG, op: 'op_hyg', date: '2026-12-01', start: '09:00', end: '10:00', type: 'prophy', status: 'scheduled' }),
  // Another day: never today's.
  visit('a_y1', { patient: 'p_h01', provider: HYG, op: 'op_hyg', date: '2026-11-09', start: '09:00', end: '10:00', type: 'prophy', status: 'completed' }),
];
const plan = (id: string, patient: string, status: TreatmentPlan['status'], items: [priority: 'A' | 'B' | 'C', state: 'proposed' | 'declined' | 'scheduled'][]): TreatmentPlan => ({
  id,
  patient_id: patient,
  created_on: '2026-10-01',
  status,
  items: items.map(([priority, s], i) => ({ id: `${id}_i${i}`, cdt_code: 'D2740', description: 'Crown', tooth: '14', priority, fee_cents: 120_000, status: s })),
});
const PLANS: TreatmentPlan[] = [
  plan('tp_1', 'p_h02', 'open', [['A', 'proposed'], ['B', 'proposed']]), // a priority A item, proposed
  plan('tp_2', 'p_h03', 'open', [['B', 'proposed']]), // open treatment, but not A
  plan('tp_3', 'p_h01', 'closed', [['A', 'proposed']]), // a closed plan
  plan('tp_4', 'p_h05', 'open', [['A', 'declined'], ['A', 'scheduled']]), // nothing proposed
  plan('tp_5', 'p_w01', 'open', [['A', 'proposed']]), // not a patient today
];
const WAITLIST: WaitlistEntry[] = [
  { id: 'wl_1', patient_id: 'p_w01', appointment_type: 'prophy', provider_id: null, preferred_days: [], preferred_from: null, preferred_to: null, emergency: false, created_at: '2026-10-20T10:00:00.000Z', note: null },
  { id: 'wl_3', patient_id: 'p_w03', appointment_type: 'filling', provider_id: null, preferred_days: [], preferred_from: null, preferred_to: null, emergency: false, created_at: '2026-10-21T10:00:00.000Z', note: null },
];
const note = (id: string, date: string, missing: IncompleteNote['missing']): IncompleteNote => ({ id, appointment_id: `a_${id}`, patient_id: 'p_h01', provider_id: DOC, date, missing });
const NOTES: IncompleteNote[] = [note('n1', '2026-11-09', 'signature'), note('n2', '2026-11-09', 'procedure_note'), note('n3', '2026-11-03', 'signature')];

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  logs: CapturedLog;
  providerNames: string[];
  sent: { to: unknown; msg: { title: string; body: string; url: string; tag: string } }[];
  build(at?: string): Promise<{ body: HuddleBody; sources: { id: string; label: string; ok: boolean }[] }>;
}

let rig: Rig;
let restoreClock: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;

beforeAll(async () => {
  restoreClock = freezeClock(T_0659);
  const mocks = await startMocks({ modules: [dentrixModule] });
  // The mock's own patients, visits and the rest would be subjects too: only the invented ones remain. Its schedule blocks
  // stay: the ideal day (spec §6.7), which the visits above carve into gaps.
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  for (const id of Object.keys(NAMES)) mocks.store.put('patient', id, person(id));
  for (const v of VISITS) mocks.store.put('appointment', v.id, v);
  for (const p of PLANS) mocks.store.put('treatment_plan', p.id, p);
  for (const [patient, total] of [['p_h01', 12_000], ['p_h02', 0], ['p_h03', 5_000], ['p_w01', 9_900]] as const) {
    mocks.store.put('balance', patient, { patient_id: patient, as_of: '2026-11-09', total_cents: total, aging: { d0_30: total, d31_60: 0, d61_90: 0, d90_plus: 0 } });
  }
  for (const w of WAITLIST) mocks.store.put('waitlist', w.id, w);
  for (const n of NOTES) mocks.store.put('incomplete_note', n.id, n);

  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const logs = captureLogger();
  made = makeDeps({ env, log: logs.log });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const synced = await runFullSync(deps);
  expect([synced.ok, synced.error_class]).toEqual([true, null]);
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  expect(seedWorkflows(deps.db, 'atlantic', [HUDDLE_SEED]).written).toEqual(['morning_huddle']);

  // Eligibility as the check leaves it: p_h01's failed, p_h02's verified, p_h03's never checked, p_h05's waiting to retry.
  for (const [appt, patient, state] of [['a_h1', 'p_h01', 'failed'], ['a_h2', 'p_h02', 'verified'], ['a_h4', 'p_h05', 'retry'], ['a_h6', 'p_h02', 'verified']] as const) {
    upsertCheck(deps.db, { check_key: 'eligibility', ref: `appt:${appt}`, patient_id: patient, appointment_id: appt, state });
  }
  // Open items by type: two prior authorizations (one resolved), a VA authorization and a referral.
  const item = (ops_type: string, ref: string, resolved = false): void => {
    const { conversation } = openOperationsItem(deps.db, { ops_type, ops_ref: ref, title: 'An item', payload: {} }, { kind: 'system' });
    if (resolved) updateConversation(deps.db, conversation.id, { status: 'resolved' }, { kind: 'system' });
  };
  item('exc_prior_auth_ahcccs', 'a:1');
  item('exc_prior_auth_ahcccs', 'a:2', true);
  item('exc_va_authorization', 'v:1');
  item('exc_referral', 'r:1');
  item('exc_eligibility', 'e:1');

  rig = {
    deps,
    mocks,
    logs,
    providerNames: (deps.db.prepare('SELECT name FROM crm_providers').pluck().all() as string[]),
    sent: [],
    build: (at = T_0659) => huddleReport.build(deps, new Date(at), new AbortController().signal) as never,
  };
});

afterAll(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  await rig?.mocks.close();
  restoreClock?.();
});

beforeEach(() => {
  restoreClock = freezeClock(T_0659);
});
afterEach(() => {
  restoreClock?.();
  restoreClock = undefined;
});

const ids = (rows: { appointment_id: string }[]): string[] => rows.map((r) => r.appointment_id);

describe('the morning huddle', () => {
  it('visits, unconfirmed, unverified insurance, balances, alerts and priority A come from the mirror', async () => {
    const { body, sources } = await rig.build();
    expect(sources).toEqual([
      { id: 'mirror', label: 'Patient schedule', ok: true },
      { id: 'eligibility', label: 'Insurance checks', ok: true },
      { id: 'book', label: 'Open chair time', ok: true },
      { id: 'waitlist', label: 'Waitlist', ok: true },
      { id: 'notes', label: 'Clinical notes', ok: true },
      { id: 'items', label: 'Open items', ok: true },
    ]);
    expect(body.date).toBe(TODAY);
    // Today's visits that are scheduled, confirmed or completed: six, for five patients (p_h02 has two).
    expect(body.patients_today).toBe(5);
    expect(body.by_provider).toEqual([
      { provider_id: DOC, name: null, visits: 1 },
      { provider_id: HYG, name: null, visits: 5 },
    ]);
    // `scheduled` only: not the confirmed or the completed visit, not the cancelled one.
    expect(body.unconfirmed.map((v) => [v.appointment_id, v.start, v.patient_id])).toEqual([
      ['a_h1', '07:30', 'p_h01'],
      ['a_d1', '08:00', 'p_h03'],
      ['a_h3', '10:30', 'p_h04'],
      ['a_h6', '15:00', 'p_h02'],
    ]);
    expect(body.totals).toEqual({ unconfirmed: 4, insurance_unverified: 3, high_value: 1, unscheduled_treatment: 2 });
    // Insured visits whose check failed, never ran or waits to retry; the verified ones and the uninsured patient's are left out.
    expect(ids(body.insurance_unverified)).toEqual(['a_h1', 'a_d1', 'a_h4']);
    expect(body.balances).toBe(2); // p_h01 and p_h03; p_w01's is not a patient today
    expect(body.medical_alerts).toBe(2); // p_h03 and p_h04
    // A proposed priority A item in an open plan: p_h02's. p_h03's is B, p_h01's plan is closed, p_h05's is declined or booked.
    expect(body.high_value.map((v) => [v.appointment_id, v.patient_id])).toEqual([['a_h2', 'p_h02']]);
    // By the visit's time: p_h03 at 08:00, p_h02 at 08:30.
    expect(body.unscheduled_treatment.map((v) => v.patient_id)).toEqual(['p_h03', 'p_h02']);
    expect(body.unconfirmed[0]).toMatchObject({ patient_name: null, provider_name: null, type_label: 'Cleaning' });
    // Open items by type: prior authorization counts AHCCCS and VA, open ones only; referrals none yet but this one.
    expect([body.prior_auth_outstanding, body.referrals_outstanding]).toEqual([2, 1]);
    expect(body.incomplete_notes).toEqual({ yesterday: 2, total: 3 });
  });

  it("open doctor time and hygiene openings come from Dentrix's free time, with the emergency block's state", async () => {
    const { body } = await rig.build();
    // Dr.'s free time: 09:30-10:00, 10:00-11:00 and 13:00-15:00. The two reserve blocks are held until 13:00 and do not count.
    expect(body.open_doctor_minutes).toBe(210);
    expect(body.hygiene_openings.map((g) => [g.provider_id, g.block_kind, g.start, g.end, g.minutes])).toEqual([
      [HYG, 'hygiene', '09:30', '10:30', 60],
      [HYG, 'hygiene', '11:30', '12:00', 30],
      [HYG, 'hygiene', '14:00', '15:00', 60],
    ]);
    expect(body.emergency_block).toEqual({ state: 'held', until: '13:00' });

    // After the release time the reserve is free time to fill, and the block reads released.
    restoreClock?.();
    restoreClock = freezeClock('2026-11-10T20:30:00.000Z'); // 13:30
    const later = (await rig.build('2026-11-10T20:30:00.000Z')).body;
    expect(later.emergency_block).toEqual({ state: 'released', until: '13:00' });
    expect(later.open_doctor_minutes).toBeGreaterThan(0);

    // A reserve with nothing left free is booked. A day with no reserve block has none.
    restoreClock?.();
    restoreClock = freezeClock(T_0659);
    const reserve = rig.mocks.store.list<{ date: string; kind: string; start: string; end: string }>('block').filter((b) => b.date === TODAY && b.kind === 'emergency_reserve');
    expect(reserve.map((b) => [b.start, b.end])).toEqual([['11:00', '12:00'], ['15:00', '16:00']]);
    const booked = reserve.map((b, i) => ({ id: `a_res${i}`, start: b.start, end: b.end }));
    for (const r of booked) rig.mocks.store.put('appointment', r.id, visit(r.id, { patient: 'p_h05', provider: DOC, op: 'op_1', start: r.start, end: r.end, type: 'emergency', status: 'scheduled' }));
    try {
      expect((await rig.build()).body.emergency_block).toEqual({ state: 'booked', until: null });
    } finally {
      for (const r of booked) rig.mocks.store.remove('appointment', r.id);
    }
  });

  it('fill the open time names a waitlist match first, else the most overdue recall patient', async () => {
    const { body } = await rig.build();
    const first = (g: { call_first: { patient_id: string; why: string; days_overdue: number | null } | null }): unknown => g.call_first && [g.call_first.patient_id, g.call_first.why, g.call_first.days_overdue];
    // Hygiene gaps in time order: the first takes the waitlist's cleaning; the others have none left, so the recall list.
    // p_r03 is the most overdue but has a cleaning booked and p_r04 has no mobile: p_r01 (90 days), then p_r02 (40).
    expect(body.hygiene_openings.map(first)).toEqual([['p_w01', 'waitlist', null], ['p_r01', 'recall_overdue', 90], ['p_r02', 'recall_overdue', 40]]);
    // The waitlist's filling fits the doctor's 10:00-11:00 restorative time: two gaps have a match.
    expect(body.waitlist_matches).toBe(2);
    // The three longest gaps (longest first, then by time), then the emergency block's line.
    expect(body.fill_the_open_time.map((g) => [g.provider_id, g.block_kind, g.start, g.end, g.minutes, first(g)])).toEqual([
      [DOC, 'major_production', '13:00', '15:00', 120, null],
      [HYG, 'hygiene', '09:30', '10:30', 60, ['p_w01', 'waitlist', null]],
      [DOC, 'restorative', '10:00', '11:00', 60, ['p_w03', 'waitlist', null]],
      [DOC, 'emergency_reserve', '11:00', '12:00', 60, null],
    ]);
  });

  it('a failing source is marked and every other line still builds', async () => {
    const whole = (await rig.build()).body;
    // Dentrix answers everything but its list of incomplete notes.
    const real = rig.deps.connectors;
    rig.deps.connectors = {
      ...real,
      forRole: (role: never) => {
        const client = real.forRole(role);
        if (role !== 'pms' || !client) return client;
        return { ...client, call: (tool: string, args: never, signal?: AbortSignal) => (tool === 'list_incomplete_notes' ? Promise.resolve({ ok: false, code: 'unavailable' }) : client.call(tool as never, args, signal)) } as never;
      },
    } as ConnectorRegistry;
    try {
      const out = await rig.build();
      expect(out.sources.map((s) => [s.id, s.ok])).toEqual([['mirror', true], ['eligibility', true], ['book', true], ['waitlist', true], ['notes', false], ['items', true]]);
      // Its lines are empty, and every other line is exactly what the whole run built.
      expect(out.body.incomplete_notes).toEqual({ yesterday: 0, total: 0 });
      expect({ ...out.body, incomplete_notes: whole.incomplete_notes }).toEqual(whole);
      // No Dentrix connector at all: the schedule, the waitlist and the notes fail; the mirror, the checks and the items stand.
      rig.deps.connectors = { ...real, forRole: () => null } as unknown as ConnectorRegistry;
      const none = await rig.build();
      expect(none.sources.map((s) => [s.id, s.ok])).toEqual([['mirror', true], ['eligibility', true], ['book', false], ['waitlist', false], ['notes', false], ['items', true]]);
      expect(none.body).toMatchObject({
        patients_today: whole.patients_today,
        unconfirmed: whole.unconfirmed,
        insurance_unverified: whole.insurance_unverified,
        balances: whole.balances,
        prior_auth_outstanding: 2,
        open_doctor_minutes: 0,
        hygiene_openings: [],
        fill_the_open_time: [],
        waitlist_matches: 0,
        emergency_block: { state: 'none', until: null },
        incomplete_notes: { yesterday: 0, total: 0 },
      });
    } finally {
      rig.deps.connectors = real;
    }
  });

  it('the stored body has no name; the view adds them', async () => {
    const { body } = await rig.build();
    const stored = JSON.stringify(body);
    for (const [first, last] of Object.values(NAMES)) {
      expect(stored).not.toContain(first);
      expect(stored).not.toContain(last);
    }
    for (const name of rig.providerNames) expect(stored).not.toContain(name);
    expect(rig.providerNames.length).toBeGreaterThan(0);

    const named = huddleReport.named(rig.deps.db, body) as HuddleBody;
    expect(named.unconfirmed[0]).toMatchObject({ appointment_id: 'a_h1', patient_name: 'Zephyrine Quillfeather' });
    const providerOf = (id: string): string | null => (rig.deps.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(id) as string | undefined) ?? null;
    expect(named.unconfirmed[0]?.provider_name).toBe(providerOf(HYG));
    expect(named.unconfirmed[1]?.provider_name).toBe(providerOf(DOC));
    expect(named.by_provider.map((p) => p.name)).toEqual([providerOf(DOC), providerOf(HYG)]);
    expect(named.hygiene_openings[0]).toMatchObject({ provider_name: providerOf(HYG), call_first: { patient_id: 'p_w01', name: 'Wilhelmina Strand' } });
    expect(named.hygiene_openings[1]?.call_first?.name).toBe('Odalys Fenwick');
    expect(named.fill_the_open_time[0]?.provider_name).toBe(providerOf(DOC));
    expect(named.high_value[0]?.patient_name).toBe('Orsolya Bramblewick');
    // The view does not touch the stored body, and a row that is gone reads as null.
    expect(JSON.stringify(body)).toBe(stored);
    rig.deps.db.prepare("DELETE FROM crm_patients WHERE id = 'p_h01'").run();
    try {
      expect((huddleReport.named(rig.deps.db, body) as HuddleBody).unconfirmed[0]?.patient_name).toBeNull();
    } finally {
      // Put it back for the tests after this one.
      expect((await runFullSync(rig.deps)).ok).toBe(true);
    }
  });

  it('lists are capped at 20 rows, with their totals counted before the cap', async () => {
    const extra: string[] = [];
    for (let i = 0; i < 24; i += 1) {
      const id = `a_z${String(i).padStart(2, '0')}`;
      extra.push(id);
      // Far from the schedule's blocks: only the mirror's lists see these.
      rig.mocks.store.put('appointment', id, visit(id, { patient: 'p_h05', provider: HYG, op: 'op_x', start: `${String(7 + (i % 9)).padStart(2, '0')}:00`, end: `${String(7 + (i % 9)).padStart(2, '0')}:45`, type: 'prophy', status: 'scheduled' }));
    }
    try {
      expect((await runFullSync(rig.deps)).ok).toBe(true);
      const { body } = await rig.build();
      expect(body.unconfirmed).toHaveLength(20);
      expect(body.totals.unconfirmed).toBe(28);
    } finally {
      for (const id of extra) rig.mocks.store.remove('appointment', id);
      expect((await runFullSync(rig.deps)).ok).toBe(true);
    }
  });

  it('the push line holds counts only, and a 07:00 tick pushes it to the team without a name, an id or an amount', async () => {
    const { deps } = rig;
    const staff = seedAgent(deps.db, { first_name: 'Rosalind', last_name: 'Tarn' });
    const team = deps.db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get() as number;
    setTeamMembers(deps.db, team, [{ staff_id: staff.id }]);
    const sent = (deps.notifier as TestDeps['notifier']).sent;
    sent.length = 0;
    restoreClock?.();
    restoreClock = freezeClock(T_0700);
    const scheduler = createScheduler(deps);
    await scheduler.tick();
    const pushes = sent.filter((s) => s.msg.tag === 'report:morning_huddle');
    expect(pushes.map((s) => s.to)).toEqual([{ role: 'agent', agent_id: staff.id }]);
    const [push] = pushes;
    expect(push?.msg).toEqual({ title: 'Morning huddle', body: '4 unconfirmed · 3 insurance unverified · 3h 30m open', url: '/today', tag: 'report:morning_huddle' });
    // Every push body of the run, read for what must not be in it.
    for (const { msg } of sent) {
      expect(`${msg.title} ${msg.body}`).not.toMatch(/p_[a-z]\d{2}|\$|\d{4,}/);
      for (const [first, last] of Object.values(NAMES)) expect(msg.body).not.toMatch(new RegExp(`${first}|${last}`));
      for (const name of rig.providerNames) expect(msg.body).not.toContain(name);
    }
    expect(deps.db.prepare("SELECT pushes FROM report_runs WHERE workflow_key = 'morning_huddle'").pluck().get()).toBe(1);
    // The log line carries the key, the day, the milliseconds and the sources, and no name.
    const line = rig.logs.lines().find((l) => l.workflow === 'morning_huddle' && l.sources !== undefined);
    expect(line).toMatchObject({ workflow: 'morning_huddle', day: TODAY, sources: [{ id: 'mirror', ok: true }, { id: 'eligibility', ok: true }, { id: 'book', ok: true }, { id: 'waitlist', ok: true }, { id: 'notes', ok: true }, { id: 'items', ok: true }] });
    expect(typeof line?.ms).toBe('number');
    expect(rig.logs.text()).not.toMatch(/Quillfeather|Bramblewick|Underhill|Haverstock|Plover|Strand|Fenwick/);
  });

  it('the seed is the morning huddle: Front Office, 07:00, Monday to Friday, push on, on in Atlantic', () => {
    expect(HUDDLE_SEED).toMatchObject({
      key: 'morning_huddle',
      name: 'Morning huddle',
      pattern: 'report',
      kind: null,
      settings: { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' },
      on_in_atlantic: true,
    });
    expect(rig.deps.db.prepare("SELECT status FROM workflows WHERE key = 'morning_huddle'").pluck().get()).toBe('on');
  });
});
