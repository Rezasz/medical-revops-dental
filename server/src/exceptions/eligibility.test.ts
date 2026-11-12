import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { freezeClock, makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { Appointment, Patient } from '../integrations/contracts/pms.js';
import { nowIso, setClockForTests } from '../lib/clock.js';
import { localParts, zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { eligibilityModule } from '../mocks/eligibility/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { seedWorkflows } from '../workflows/store.js';
import { runAction } from './run.js';
import { eligibilityForVisits } from './eligibility.js';
import { getCheck, upsertCheck } from './store.js';
import { ELIGIBILITY_SEED } from './seed.js';

// The clearinghouse mock answers from a hash of (seed, patient id), and the harness fixes the seed, so these invented
// ids always get the same answer: found by scanning p_e001.. once. `answerOf` checks each against the mock before use,
// so a mock that changes fails here on its own assertion rather than on a surprising item.
const ACTIVE = 'p_e001';
const NOSUB = 'p_e002';
const FREQ = 'p_e003'; // active; given two completed cleanings this year below
const INACTIVE = 'p_e004';
const OUTAGE = 'p_e009';

const T0 = '2026-11-10T17:00:00.000Z'; // Tuesday 10:00 practice time
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const move = (date: string, time: string): void => {
  const d = at(date, time).getTime();
  setClockForTests(() => d);
};

let restore: (() => void) | undefined;
let mocksUp: RunningMocks | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  await mocksUp?.close();
  mocksUp = undefined;
  restore?.();
  restore = undefined;
});

const person = (id: string, insured: boolean): Patient => ({
  id,
  first_name: 'Zephyrine',
  last_name: 'Quillfeather',
  date_of_birth: '1984-03-02',
  phone: null,
  email: `${id}@example.com`,
  household_id: null,
  preferred_channel: 'sms',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: true },
  insurance: insured ? { carrier: 'Delta Dental', plan_type: 'ppo', member_id_last4: '4821' } : null,
  recall_type: null,
  recall_due: null,
  last_visit: null,
  medical_alert: false,
  status: 'active',
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
});

interface Visit {
  id: string;
  patient: string;
  date: string;
  start: string;
  procedures?: string[];
  status?: Appointment['status'];
}
const appointment = (v: Visit): Appointment => ({
  id: v.id,
  patient_id: v.patient,
  provider_id: 'prov_t1',
  operatory_id: 'op_t1',
  date: v.date,
  start: v.start,
  end: v.start,
  type: 'prophy',
  procedures: v.procedures ?? [],
  status: v.status ?? 'scheduled',
  booked_by: 'staff',
  note: null,
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-11-01T10:00:00.000Z',
});

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  /** moves the clock, optionally keeping a patient's payer down from that moment, then runs the scheduler once */
  tick(date: string, time: string, down?: string): Promise<void>;
  rows(): { ref: string; state: string; reason: string | null; attempts: number; checked_at: string | null; next_check_at: string | null }[];
  items(): ConversationRow[];
  counts(): Record<string, number>;
  resync(): Promise<void>;
}

async function rig(opts: { visits: Visit[]; connector?: boolean; uninsured?: string[]; extraPatients?: string[] }): Promise<Rig> {
  restore = freezeClock(T0);
  const mocks = (mocksUp = await startMocks({ modules: [dentrixModule, eligibilityModule] }));
  // The mock's own seeded patients and visits would be subjects too: only the invented ones remain.
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  const ids = new Set([...opts.visits.map((v) => v.patient), ...(opts.extraPatients ?? [])]);
  for (const id of ids) mocks.store.put('patient', id, person(id, !(opts.uninsured ?? []).includes(id)));
  for (const v of opts.visits) mocks.store.put('appointment', v.id, appointment(v));
  // Two cleanings already this year: the plan's limit for D1110 is two.
  for (const [i, date] of ['2026-02-03', '2026-06-09'].entries()) {
    mocks.store.put('appointment', `done_${i}`, appointment({ id: `done_${i}`, patient: FREQ, date, start: '09:00', procedures: ['D1110'], status: 'completed' }));
  }
  if (!ids.has(FREQ)) for (const i of [0, 1]) mocks.store.remove('appointment', `done_${i}`);

  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    ...(opts.connector === false ? {} : { MOCK_ELIGIBILITY_TOKEN: mocks.token('eligibility') }),
  });
  made = makeDeps({ env });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(deps.db, { key: 'billing', name: 'Billing' });
  expect(seedWorkflows(deps.db, 'atlantic', [ELIGIBILITY_SEED]).written).toEqual(['eligibility']);

  return {
    deps,
    mocks,
    async tick(date, time, down) {
      move(date, time);
      // The mock's outage ends ten minutes after it began: begun now, it holds through this run.
      if (down) mocks.store.put('elig_outage', `elig_${down}`, { patient_id: down, first_at: nowIso() });
      await deps.scheduler.tick();
    },
    rows: () => deps.db.prepare("SELECT ref, state, reason, attempts, checked_at, next_check_at FROM exception_checks WHERE check_key = 'eligibility' ORDER BY ref").all() as never,
    items: () =>
      (deps.db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_eligibility' ORDER BY id").pluck().all() as number[]).map((id) => getConversation(deps.db, id) as ConversationRow),
    counts: () => JSON.parse(deps.db.prepare("SELECT last_counts FROM exception_runs WHERE check_key = 'eligibility' AND job = 'scan'").pluck().get() as string) as Record<string, number>,
    async resync() {
      expect((await runFullSync(deps)).ok).toBe(true);
    },
  };
}

/** What the clearinghouse says about a patient, asked as the app would. */
async function answerOf(r: Rig, patient: string): Promise<{ status: string; subscriber_on_file: boolean }> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${r.mocks.url}/mcp/eligibility`), { requestInit: { headers: { authorization: `Bearer ${r.mocks.token('eligibility')}` } } }));
  try {
    return (await client.callTool({ name: 'check_eligibility', arguments: { patient_id: patient, date_of_service: '2026-11-12' } })).structuredContent as never;
  } finally {
    await client.close();
  }
}

describe('eligibility', () => {
  it('only failures become items: inactive, no subscriber, a frequency limit, a payer that never answers', async () => {
    const r = await rig({
      visits: [
        { id: 'a_ok', patient: ACTIVE, date: '2026-11-11', start: '11:00' },
        { id: 'a_inactive', patient: INACTIVE, date: '2026-11-11', start: '08:00' },
        { id: 'a_nosub', patient: NOSUB, date: '2026-11-11', start: '09:00' },
        { id: 'a_freq', patient: FREQ, date: '2026-11-11', start: '10:00', procedures: ['D1110'] },
        { id: 'a_outage', patient: OUTAGE, date: '2026-11-12', start: '08:00' },
      ],
    });
    // The mock still answers as these ids were found to be answered.
    expect(await answerOf(r, INACTIVE)).toMatchObject({ status: 'inactive' });
    expect(await answerOf(r, NOSUB)).toMatchObject({ status: 'active', subscriber_on_file: false });
    expect(await answerOf(r, ACTIVE)).toMatchObject({ status: 'active', subscriber_on_file: true });

    await r.tick('2026-11-10', '10:00', OUTAGE);
    expect(r.counts()).toEqual({ checked: 5, failed: 3, cleared: 0 });
    expect(r.rows().map((x) => [x.ref, x.state, x.reason])).toEqual([
      ['appt:a_freq', 'failed', 'frequency_D1110'],
      ['appt:a_inactive', 'failed', 'inactive'],
      ['appt:a_nosub', 'failed', 'no_subscriber'],
      ['appt:a_ok', 'verified', null],
      ['appt:a_outage', 'retry', null],
    ]);
    const items = r.items();
    // Titles carry the reason and the visit, never the patient (all five patients here are named Zephyrine Quillfeather).
    expect(items.map((i) => i.title).sort()).toEqual([
      'Cleaning (D1110) not covered until Jan 1 · visit Wed, Nov 11 at 10:00 AM',
      'Coverage inactive · visit Wed, Nov 11 at 8:00 AM',
      'Subscriber not found · visit Wed, Nov 11 at 9:00 AM',
    ]);
    for (const i of items) {
      expect(i).toMatchObject({ status: 'open', ops_type: 'exc_eligibility', promise_kind: 'due' });
      expect(i.patient_id).not.toBeNull();
      expect(i.team_id).toBe(r.deps.db.prepare("SELECT id FROM teams WHERE key = 'billing'").pluck().get());
      expect(JSON.stringify(i)).not.toMatch(/Zephyrine|Quillfeather|Delta/);
    }
    const checkedAt = Object.fromEntries(r.rows().map((x) => [x.ref, x.checked_at]));
    expect(checkedAt['appt:a_ok']).toBe(T0);

    // Quarter-hourly runs: a verified or failed row is not checked again, and the failure raises no second item. The
    // payer stays down for the 4th attempt, which fails it at last.
    for (const time of ['10:15', '10:30']) {
      await r.tick('2026-11-10', time, OUTAGE);
      expect(r.items()).toHaveLength(3);
    }
    await r.tick('2026-11-10', '10:45', OUTAGE);
    expect(r.rows().find((x) => x.ref === 'appt:a_outage')).toMatchObject({ state: 'failed', reason: 'payer_unavailable', attempts: 4 });
    expect(r.items()).toHaveLength(4);
    expect(r.items().map((i) => i.title)).toContain("Payer didn't answer · visit Thu, Nov 12 at 8:00 AM");
    expect(r.counts()).toEqual({ checked: 1, failed: 1, cleared: 0 });
    const after = Object.fromEntries(r.rows().map((x) => [x.ref, x.checked_at]));
    expect(after['appt:a_ok']).toBe(T0);
    expect(after['appt:a_inactive']).toBe(checkedAt['appt:a_inactive']);
    for (const i of r.items()) expect(listEvents(r.deps.db, i.id).filter((e) => e.type === 'exception').map((e) => e.detail.outcome)).toEqual(['raised']);
  });

  it('an unavailable payer is retried after 15 minutes and clears', async () => {
    const r = await rig({ visits: [{ id: 'a_outage', patient: OUTAGE, date: '2026-11-12', start: '08:00' }] });
    await r.tick('2026-11-10', '10:00');
    // At once: no item, and a retry is booked 15 minutes on.
    expect(r.items()).toHaveLength(0);
    expect(r.rows()[0]).toMatchObject({ state: 'retry', attempts: 1, next_check_at: new Date(at('2026-11-10', '10:15')).toISOString() });
    await r.tick('2026-11-10', '10:14');
    expect(r.rows()[0]).toMatchObject({ state: 'retry', attempts: 1 });
    // The mock's outage ends ten minutes after it began.
    await r.tick('2026-11-10', '10:15');
    expect(r.rows()[0]).toMatchObject({ state: 'verified', reason: null, next_check_at: null });
    expect(r.items()).toHaveLength(0);
  });

  it("a cancelled visit's item clears", async () => {
    const r = await rig({
      visits: [
        { id: 'a_gone', patient: INACTIVE, date: '2026-11-11', start: '13:00' },
        { id: 'a_past', patient: NOSUB, date: '2026-11-11', start: '08:00' },
      ],
    });
    await r.tick('2026-11-10', '10:00');
    expect(r.items().map((i) => i.status)).toEqual(['open', 'open']);

    // The front desk cancels one in Dentrix; the mirror follows.
    r.mocks.store.put('appointment', 'a_gone', appointment({ id: 'a_gone', patient: INACTIVE, date: '2026-11-11', start: '13:00', status: 'cancelled' }));
    await r.resync();
    await r.tick('2026-11-10', '10:15');
    const gone = r.items().find((i) => i.ops_ref === 'exc:eligibility:appt:a_gone') as ConversationRow;
    expect(gone.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_gone')?.state).toBe('cancelled');
    expect(r.counts()).toMatchObject({ cleared: 1 });
    const outcome = listEvents(r.deps.db, gone.id).find((e) => e.type === 'exception' && e.detail.outcome !== 'raised');
    expect(outcome).toMatchObject({ actor_kind: 'workflow', detail: { check: 'eligibility', outcome: 'visit_cancelled', workflow: 'eligibility' } });
    expect((r.items().find((i) => i.ops_ref === 'exc:eligibility:appt:a_past') as ConversationRow).status).toBe('open');

    // A visit that has started is no longer something to verify.
    await r.tick('2026-11-11', '09:00');
    const past = r.items().find((i) => i.ops_ref === 'exc:eligibility:appt:a_past') as ConversationRow;
    expect(past.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_past')?.state).toBe('passed');
    expect(listEvents(r.deps.db, past.id).some((e) => e.detail.outcome === 'visit_passed')).toBe(true);
  });

  it('only insured visits that are scheduled or confirmed, after now and within the horizon, are checked', async () => {
    const r = await rig({
      visits: [
        { id: 'a_in', patient: ACTIVE, date: '2026-11-11', start: '11:00' },
        { id: 'a_confirmed', patient: ACTIVE, date: '2026-11-12', start: '11:00', status: 'confirmed' },
        { id: 'a_noins', patient: 'p_u001', date: '2026-11-11', start: '12:00' },
        { id: 'a_far', patient: ACTIVE, date: '2026-11-13', start: '11:00' }, // 73 hours on
        { id: 'a_done', patient: ACTIVE, date: '2026-11-11', start: '14:00', status: 'completed' },
        { id: 'a_missed', patient: ACTIVE, date: '2026-11-11', start: '14:30', status: 'no_show' },
        { id: 'a_earlier', patient: ACTIVE, date: '2026-11-10', start: '09:00' }, // an hour ago
      ],
      uninsured: ['p_u001'],
    });
    await r.tick('2026-11-10', '10:00');
    expect(r.rows().map((x) => x.ref)).toEqual(['appt:a_confirmed', 'appt:a_in']);
    expect(r.counts()).toMatchObject({ checked: 2 });
  });

  it('40 a run, soonest first; no connector checks nothing', async () => {
    // Appointment ids run against the time order, so a run that took the first 40 by id would pick the wrong ones.
    const visits: Visit[] = Array.from({ length: 45 }, (_, i) => {
      const when = localParts(new Date(Date.parse(T0) + (30 + i * 30) * 60_000), PRACTICE_TIME_ZONE);
      return { id: `v_${String(45 - i).padStart(2, '0')}`, patient: `p_g${String(i + 1).padStart(2, '0')}`, date: when.date, start: when.time };
    });
    const r = await rig({ visits });
    await r.tick('2026-11-10', '10:00');
    expect(r.counts().checked).toBe(40);
    const soonest = visits.slice(0, 40).map((v) => `appt:${v.id}`).sort();
    expect(r.rows().map((x) => x.ref)).toEqual(soonest);

    // Without the clearinghouse connected, nothing is asked and nothing is written.
    await made?.deps.connectors.close();
    made?.tmp.cleanup();
    made = undefined;
    await mocksUp?.close();
    mocksUp = undefined;
    const none = await rig({ visits: [{ id: 'a_in', patient: INACTIVE, date: '2026-11-11', start: '08:00' }], connector: false });
    expect(none.deps.connectors.forRole('eligibility')).toBeNull();
    await none.tick('2026-11-10', '10:00');
    expect(none.rows()).toEqual([]);
    expect(none.items()).toEqual([]);
    expect(none.counts()).toEqual({ checked: 0, failed: 0, cleared: 0 });
  });

  it("eligibilityForVisits reads each visit's state", async () => {
    const r = await rig({ visits: [] });
    const row = (ref: string, state: string) => upsertCheck(r.deps.db, { check_key: 'eligibility', ref: `appt:${ref}`, patient_id: 'p_x', appointment_id: ref, state });
    row('v1', 'verified');
    row('v2', 'failed');
    row('v3', 'retry');
    row('v4', 'self_pay');
    row('v5', 'cancelled');
    upsertCheck(r.deps.db, { check_key: 'other_check', ref: 'appt:v6', patient_id: 'p_x', appointment_id: 'v6', state: 'verified' });
    expect([...eligibilityForVisits(r.deps.db, ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'])]).toEqual([
      ['v1', 'verified'],
      ['v2', 'failed'],
      ['v3', 'pending'],
      ['v4', 'self_pay'],
      ['v5', 'unchecked'],
      ['v6', 'unchecked'],
      ['v7', 'unchecked'],
    ]);
    expect(getCheck(r.deps.db, 'eligibility', 'appt:v1')?.state).toBe('verified');
  });
});

describe('eligibility actions', () => {
  const owner = { kind: 'owner' } as const;
  const act = (r: Rig, id: number, name: string, dry = false) => runAction(r.deps, id, name, { dry_run: dry }, owner, new AbortController().signal);

  it('recheck keeps a still-failing item with its new lines, and resolves one the payer now clears', async () => {
    const r = await rig({
      visits: [
        { id: 'a_inactive', patient: INACTIVE, date: '2026-11-11', start: '08:00' },
        { id: 'a_outage', patient: OUTAGE, date: '2026-11-12', start: '08:00' },
      ],
    });
    for (const time of ['10:00', '10:15', '10:30', '10:45']) await r.tick('2026-11-10', time, OUTAGE);
    const [stuck, down] = [r.items().find((i) => i.ops_ref === 'exc:eligibility:appt:a_inactive'), r.items().find((i) => i.ops_ref === 'exc:eligibility:appt:a_outage')] as [ConversationRow, ConversationRow];
    expect(down.title).toContain("Payer didn't answer");

    // Still inactive: the item stays, and a dry run changes nothing.
    move('2026-11-10', '11:00');
    const dry = await act(r, stuck.id, 'recheck', true);
    expect(dry).toMatchObject({ ok: true, outcome: 'still_failing', dry_run: true });
    const before = r.rows().find((x) => x.ref === 'appt:a_inactive')?.checked_at;
    const still = await act(r, stuck.id, 'recheck');
    expect(still).toMatchObject({ ok: true, outcome: 'still_failing', view: { resolved: false, reason: 'Coverage inactive' } });
    if (!still.ok) throw new Error('unreachable');
    expect(still.view.checklist.map((l) => [l.id, l.state])).toEqual([['answered', 'ok'], ['subscriber', 'na'], ['active', 'failed'], ['frequency', 'na']]);
    expect(still.view.actions.map((a) => a.name)).toEqual(['mark_verified', 'recheck', 'self_pay']);
    expect(getConversation(r.deps.db, stuck.id)?.status).toBe('open');
    expect(r.rows().find((x) => x.ref === 'appt:a_inactive')?.checked_at).not.toBe(before);

    // The payer is back (the mock's outage ended ten minutes after the last hold): the recheck clears it.
    move('2026-11-10', '11:00');
    const ok = await act(r, down.id, 'recheck');
    expect(ok).toMatchObject({ ok: true, outcome: 'rechecked_ok', view: { resolved: true, state: 'verified' } });
    expect(getConversation(r.deps.db, down.id)?.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_outage')?.state).toBe('verified');
  });

  it('a connector that does not answer leaves the item as it was', async () => {
    const r = await rig({ visits: [{ id: 'a_inactive', patient: INACTIVE, date: '2026-11-11', start: '08:00' }] });
    await r.tick('2026-11-10', '10:00');
    const item = r.items()[0] as ConversationRow;
    await r.mocks.close(); // the clearinghouse goes away
    const res = await act(r, item.id, 'recheck');
    expect(res).toMatchObject({ ok: false, error: 'unavailable' });
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'exception.action'").pluck().get()).toBe(0);
    expect(r.deps.db.prepare("SELECT lease_until FROM exception_checks WHERE ref = 'appt:a_inactive'").pluck().get()).toBeNull();
  });
});

describe('FD-54 review: what a row keeps', () => {
  it("a row's data holds codes and ids only, never the carrier, the member or the patient", async () => {
    const r = await rig({
      visits: [
        { id: 'a_ok', patient: ACTIVE, date: '2026-11-11', start: '11:00' },
        { id: 'a_inactive', patient: INACTIVE, date: '2026-11-11', start: '08:00' },
        { id: 'a_nosub', patient: NOSUB, date: '2026-11-11', start: '09:00' },
        { id: 'a_freq', patient: FREQ, date: '2026-11-11', start: '10:00', procedures: ['D1110'] },
      ],
    });
    await r.tick('2026-11-10', '10:00');
    const data = r.deps.db.prepare("SELECT data FROM exception_checks WHERE check_key = 'eligibility'").pluck().all() as string[];
    expect(data).toHaveLength(4);
    for (const d of data) {
      expect(Object.keys(JSON.parse(d) as object).sort()).toEqual(['freq', 'line', 'status', 'subscriber']);
      expect(d).not.toMatch(/Delta|Zephyrine|Quillfeather|4821|1984-03-02|example\.com/);
    }
  });
});
