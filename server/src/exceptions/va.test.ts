import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type ExceptionView } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { VaAuthorization } from '../integrations/contracts/payerPortal.js';
import type { Appointment, Patient, PatientDocument } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { payerModule } from '../mocks/payer/module.js';
import { seedWorkflows } from '../workflows/store.js';
import { runAction } from './run.js';
import { evaluateVaVisit, VA_SEED } from './va.js';
import { exceptionView, findException } from './view.js';

// ───────────── the pure part ─────────────

const AUTH: VaAuthorization = {
  id: 'vaauth_t1',
  status: 'approved',
  approved_codes: ['D0120', 'D1110'],
  visits_allowed: 3,
  visits_used: 1,
  valid_from: '2026-10-01',
  valid_until: '2027-03-04',
};
const lineOf = (lines: ReturnType<typeof evaluateVaVisit>, id: string) => lines.find((l) => l.id === id);
const summary = (lines: ReturnType<typeof evaluateVaVisit>): string[] => lines.map((l) => `${l.id}:${l.state}`);

describe('evaluateVaVisit', () => {
  it('pending, expired, outside the dates, an uncovered code, no visits left', () => {
    const visit = { date: '2026-11-12', procedures: ['D1110'] };
    // Covered: every line ok, nothing to say.
    const ok = evaluateVaVisit(AUTH, visit, 0);
    expect(summary(ok)).toEqual(['found:ok', 'approved:ok', 'dates:ok', 'codes:ok', 'visits:ok']);
    expect(ok.map((l) => l.detail)).toEqual([null, null, null, null, null]);

    // None on file: the first line fails and nothing after it can be judged.
    const none = evaluateVaVisit(null, visit, 0);
    expect(summary(none)).toEqual(['found:failed', 'approved:na', 'dates:na', 'codes:na', 'visits:na']);
    expect(lineOf(none, 'found')?.detail).toBe('No VA authorization on file');

    // Pending and expired are not approved, whatever else is true of them.
    const pending = evaluateVaVisit({ ...AUTH, status: 'pending' }, visit, 0);
    expect(lineOf(pending, 'approved')).toMatchObject({ state: 'failed', detail: 'VA authorization pending' });
    expect(lineOf(pending, 'dates')?.state).toBe('ok');
    const expired = evaluateVaVisit({ ...AUTH, status: 'expired' }, visit, 0);
    expect(lineOf(expired, 'approved')).toMatchObject({ state: 'failed', detail: 'VA authorization expired' });

    // The dates are inclusive at both ends; a day outside either fails with the date it would need.
    expect(lineOf(evaluateVaVisit(AUTH, { date: '2027-03-04', procedures: [] }, 0), 'dates')?.state).toBe('ok');
    expect(lineOf(evaluateVaVisit(AUTH, { date: '2026-10-01', procedures: [] }, 0), 'dates')?.state).toBe('ok');
    expect(lineOf(evaluateVaVisit(AUTH, { date: '2027-03-05', procedures: [] }, 0), 'dates')).toMatchObject({ state: 'failed', detail: 'Visit is after the authorization ends Mar 4' });
    expect(lineOf(evaluateVaVisit(AUTH, { date: '2026-09-30', procedures: [] }, 0), 'dates')).toMatchObject({ state: 'failed', detail: 'Visit is before the authorization starts Oct 1' });

    // A code the authorization does not list, named with its word.
    const codes = evaluateVaVisit(AUTH, { date: '2026-11-12', procedures: ['D1110', 'D2740', 'D3330'] }, 0);
    expect(lineOf(codes, 'codes')).toMatchObject({ state: 'failed', detail: 'Not covered: D2740 crown, D3330 root canal' });
    expect(lineOf(evaluateVaVisit(AUTH, { date: '2026-11-12', procedures: [] }, 0), 'codes')?.state).toBe('ok');

    // Two visits are left (3 allowed, 1 used): the patient's earlier future visits use them up first.
    expect(lineOf(evaluateVaVisit(AUTH, visit, 1), 'visits')?.state).toBe('ok');
    expect(lineOf(evaluateVaVisit(AUTH, visit, 2), 'visits')).toMatchObject({ state: 'failed', detail: 'No VA visits left' });
    expect(lineOf(evaluateVaVisit({ ...AUTH, visits_used: 3 }, visit, 0), 'visits')).toMatchObject({ state: 'failed', detail: 'No VA visits left' });
  });
});

// ───────────── the check, on the mocks ─────────────

// The payer mock decides a patient's VA authorization from a hash of (seed, patient id), and the harness fixes the seed,
// so these invented ids always get the same answer: found by scanning p_v001.. once. `authOf` checks each against the
// mock before use, so a mock that changes fails here on its own assertion rather than on a surprising item.
const COVERED = 'p_v016'; // approved, lists D2740, 4 visits left
const UNCOVERED = 'p_v001'; // approved, does not list D2740, 2 visits left
const ONE_LEFT = 'p_v015'; // approved, 1 visit left
const PENDING = 'p_v010'; // pending: approved three business days after it is first seen
const PENDING_TOO = 'p_v026';
const EXPIRED = 'p_v017';

// Tuesday 2026-11-10 01:29 practice time (UTC-7, no daylight saving); the office opens at 07:30.
const T0 = '2026-11-10T08:29:00.000Z';
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const move = (date: string, time: string): void => {
  const d = at(date, time).getTime();
  setClockForTests(() => d);
};

const FIRST = 'Zephyrine';
const LAST = 'Quillfeather';
const person = (id: string): Patient => ({
  id,
  first_name: FIRST,
  last_name: LAST,
  date_of_birth: '1984-03-02',
  phone: null,
  email: `${id}@example.com`,
  household_id: null,
  preferred_channel: 'sms',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: true },
  insurance: { carrier: 'VA Community Care', plan_type: 'va', member_id_last4: '4821' },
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

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  logs: ReturnType<typeof captureLogger>;
  tick(date: string, time: string): Promise<void>;
  rows(): { ref: string; state: string; reason: string | null }[];
  items(): ConversationRow[];
  counts(job: 'scan' | 'follow'): Record<string, number>;
  records(): unknown[];
  act(id: number, name: string, body?: { input?: Record<string, unknown>; dry_run?: boolean }): ReturnType<typeof runAction>;
  view(id: number): Promise<ExceptionView>;
  itemOf(ref: string): ConversationRow;
}

async function rig(opts: { visits: Visit[]; documents?: PatientDocument[] }): Promise<Rig> {
  restore = freezeClock(T0);
  const mocks = (mocksUp = await startMocks({ modules: [dentrixModule, payerModule] }));
  // The mock's own seeded patients and visits would be subjects too: only the invented ones remain.
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  for (const id of new Set(opts.visits.map((v) => v.patient))) mocks.store.put('patient', id, person(id));
  for (const v of opts.visits) mocks.store.put('appointment', v.id, appointment(v));
  for (const d of opts.documents ?? []) mocks.store.put('document', d.id, d);

  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_PAYER_PORTAL_TOKEN: mocks.token('payer_portal'),
  });
  const logs = captureLogger();
  made = makeDeps({ env, log: logs.log });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(deps.db, { key: 'billing', name: 'Billing' });
  expect(seedWorkflows(deps.db, 'atlantic', [VA_SEED]).written).toEqual(['va_authorization']);
  const staff = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast', role: 'staff' });
  const items = (): ConversationRow[] =>
    (deps.db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_va_authorization' ORDER BY id").pluck().all() as number[]).map((id) => getConversation(deps.db, id) as ConversationRow);
  const found = (id: number) => findException(deps.db, id) as NonNullable<ReturnType<typeof findException>>;
  return {
    deps,
    mocks,
    logs,
    async tick(date, time) {
      move(date, time);
      await deps.scheduler.tick();
    },
    rows: () => deps.db.prepare("SELECT ref, state, reason FROM exception_checks WHERE check_key = 'va_authorization' ORDER BY ref").all() as never,
    items,
    counts: (job) => JSON.parse(deps.db.prepare("SELECT last_counts FROM exception_runs WHERE check_key = 'va_authorization' AND job = ?").pluck().get(job) as string) as Record<string, number>,
    records: () => mocks.store.list('va_record'),
    act: (id, name, body = {}) => runAction(deps, id, name, body, { kind: 'staff', staff_id: staff.id, role: 'staff' }, new AbortController().signal),
    view: (id) => exceptionView(deps, found(id), now(), new AbortController().signal),
    itemOf(ref) {
      const item = items().find((i) => i.ops_ref === `exc:va_authorization:${ref}`);
      expect(item, `an item for ${ref}`).toBeDefined();
      return item as ConversationRow;
    },
  };
}

/** What the VA portal says about a patient, asked as the app would. */
async function authOf(r: Rig, patient: string): Promise<VaAuthorization> {
  const client = r.deps.connectors.forRole('payer_portal');
  const res = await client?.call('get_va_authorization', { patient_id: patient });
  if (!res?.ok || !res.value.authorization) throw new Error('the mock has no authorization for this patient');
  return res.value.authorization;
}

/** Makes the portal's answer to one write tool get lost: the call is made, and its answer never comes back. */
function loseAnswers(deps: TestDeps, tool: string, how: 'timeout' | 'throw'): { calls(): number; stop(): void } {
  const real = deps.connectors.forRole.bind(deps.connectors);
  let calls = 0;
  deps.connectors.forRole = ((role: 'payer_portal') => {
    const client = real(role);
    if (role !== 'payer_portal' || !client) return client;
    return {
      ...client,
      async call(name: string, args: never, signal?: AbortSignal) {
        const call = client.call as (n: string, a: never, s?: AbortSignal) => Promise<unknown>;
        if (name !== tool) return call.call(client, name, args, signal);
        calls += 1;
        await call.call(client, name, args, signal);
        if (how === 'throw') throw new Error('socket hang up');
        return { ok: false, code: 'timeout' };
      },
    };
  }) as typeof deps.connectors.forRole;
  return {
    calls: () => calls,
    stop() {
      deps.connectors.forRole = real as typeof deps.connectors.forRole;
    },
  };
}

const doc = (id: string, patient: string, kind: PatientDocument['kind'], date: string): PatientDocument => ({ id, patient_id: patient, kind, title: 'Chart document', created_on: date });
const outcomesOf = (r: Rig, id: number): unknown[] => listEvents(r.deps.db, id).filter((e) => e.type === 'exception').map((e) => e.detail.outcome);

describe('VA authorization, stage 1: before the visit', () => {
  it('a VA visit covered by an approved authorization raises nothing; a pending one raises one item that clears when it is approved', async () => {
    const r = await rig({
      visits: [
        { id: 'a_cov', patient: COVERED, date: '2026-11-12', start: '09:00', procedures: ['D1110'] },
        { id: 'a_pen', patient: PENDING, date: '2026-11-16', start: '09:00', procedures: ['D1110'] },
        { id: 'a_pen2', patient: PENDING_TOO, date: '2026-11-16', start: '10:00', procedures: ['D1110'] },
      ],
    });
    expect(await authOf(r, COVERED)).toMatchObject({ status: 'approved' });
    expect(await authOf(r, PENDING)).toMatchObject({ status: 'pending' });
    expect(await authOf(r, PENDING_TOO)).toMatchObject({ status: 'pending' });

    // One minute before 02:00 nothing runs; at 02:00 the scan looks at every future VA visit.
    await r.tick('2026-11-10', '01:59');
    expect(r.items()).toHaveLength(0);
    await r.tick('2026-11-10', '02:00');
    expect(r.counts('scan')).toEqual({ checked: 3, failed: 2, cleared: 0 });
    expect(r.rows()).toEqual([
      { ref: 'appt:a_cov', state: 'authorized', reason: null },
      { ref: 'appt:a_pen', state: 'failed', reason: 'authorization_pending' },
      { ref: 'appt:a_pen2', state: 'failed', reason: 'authorization_pending' },
    ]);
    const items = r.items();
    expect(items.map((i) => i.title)).toEqual([
      'VA authorization pending · visit Mon, Nov 16 at 9:00 AM',
      'VA authorization pending · visit Mon, Nov 16 at 10:00 AM',
    ]);
    for (const i of items) {
      expect(i).toMatchObject({ status: 'open', ops_type: 'exc_va_authorization', promise_kind: 'due' });
      expect(i.patient_id).not.toBeNull();
      expect(i.team_id).toBe(r.deps.db.prepare("SELECT id FROM teams WHERE key = 'billing'").pluck().get());
      expect(JSON.stringify(i)).not.toMatch(new RegExp(`${FIRST}|${LAST}|VA Community`));
    }
    const data = (r.deps.db.prepare("SELECT data FROM exception_checks WHERE check_key = 'va_authorization'").pluck().all() as string[]).join('');
    expect(data).not.toMatch(new RegExp(`${FIRST}|${LAST}|VA Community|@example`));

    // The card: the failing line first-class, the rest as the authorization stands.
    const view = await r.view((r.itemOf('appt:a_pen') as ConversationRow).id);
    expect(view.checklist.map((l) => `${l.id}:${l.state}`)).toEqual(['found:ok', 'approved:failed', 'dates:ok', 'codes:ok', 'visits:ok']);
    expect(view.checklist.find((l) => l.id === 'approved')?.detail).toBe('VA authorization pending');
    expect(view.actions.map((a) => a.name)).toEqual(['recheck', 'confirmed_by_phone']);
    expect(view.actions.find((a) => a.name === 'recheck')).toMatchObject({ primary: true, fields: [] });

    // Later runs the same day: still pending, no second item.
    await r.tick('2026-11-10', '10:00');
    expect(r.items()).toHaveLength(2);
    expect(r.items().every((i) => i.status === 'open')).toBe(true);

    // The mock approves them three business days after it first saw them: Friday 08:00. One is rechecked by a person
    // first (a dry run changes nothing), the other is found by the hourly follow-up.
    move('2026-11-13', '09:00');
    const penTwo = r.itemOf('appt:a_pen2');
    const dry = await r.act(penTwo.id, 'recheck', { dry_run: true });
    expect(dry).toMatchObject({ ok: true, dry_run: true, outcome: 'authorized' });
    expect(dry.ok && dry.preview?.length).toBeGreaterThan(0);
    expect(getConversation(r.deps.db, penTwo.id)?.status).toBe('open');
    expect(r.rows().find((x) => x.ref === 'appt:a_pen2')?.state).toBe('failed');
    const done = await r.act(penTwo.id, 'recheck');
    expect(done).toMatchObject({ ok: true, outcome: 'authorized', dry_run: false });
    expect(getConversation(r.deps.db, penTwo.id)?.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_pen2')?.state).toBe('authorized');
    expect(outcomesOf(r, penTwo.id)).toEqual(['raised', 'authorized', 'authorized']);

    await r.tick('2026-11-13', '09:30');
    expect(getConversation(r.deps.db, (r.itemOf('appt:a_pen') as ConversationRow).id)?.status).toBe('resolved');
    expect(r.rows().map((x) => [x.ref, x.state])).toEqual([
      ['appt:a_cov', 'authorized'],
      ['appt:a_pen', 'authorized'],
      ['appt:a_pen2', 'authorized'],
    ]);
    expect(outcomesOf(r, (r.itemOf('appt:a_pen') as ConversationRow).id)).toEqual(['raised', 'authorized']);
    expect(r.logs.text()).not.toMatch(new RegExp(`${FIRST}|${LAST}`));
  });

  it('a visit the authorization does not cover raises its first failing line; visits already booked count against it; a phone confirmation is final', async () => {
    const r = await rig({
      visits: [
        { id: 'a_exp', patient: EXPIRED, date: '2026-11-12', start: '09:00', procedures: ['D1110'] },
        { id: 'a_far', patient: COVERED, date: '2027-05-03', start: '09:00', procedures: ['D1110'] },
        { id: 'a_code', patient: UNCOVERED, date: '2026-11-13', start: '09:00', procedures: ['D2740'] },
        // One visit left: the first visit takes it, so the second has none.
        { id: 'a_one', patient: ONE_LEFT, date: '2026-11-12', start: '10:00', procedures: ['D1110'] },
        { id: 'a_two', patient: ONE_LEFT, date: '2026-11-13', start: '10:00', procedures: ['D1110'] },
        { id: 'a_gone', patient: UNCOVERED, date: '2026-11-17', start: '10:00', procedures: ['D2740'] },
      ],
    });
    expect(await authOf(r, EXPIRED)).toMatchObject({ status: 'expired' });
    expect(await authOf(r, COVERED)).toMatchObject({ status: 'approved', visits_allowed: 4 });
    expect(await authOf(r, UNCOVERED)).toMatchObject({ status: 'approved' });
    expect((await authOf(r, UNCOVERED)).approved_codes).not.toContain('D2740');
    expect(await authOf(r, ONE_LEFT)).toMatchObject({ status: 'approved', visits_allowed: 2, visits_used: 1 });

    await r.tick('2026-11-10', '02:00');
    expect(r.counts('scan')).toEqual({ checked: 6, failed: 5, cleared: 0 });
    expect(r.rows().map((x) => [x.ref, x.state, x.reason])).toEqual([
      ['appt:a_code', 'failed', 'not_covered'],
      ['appt:a_exp', 'failed', 'authorization_expired'],
      ['appt:a_far', 'failed', 'outside_dates'],
      ['appt:a_gone', 'failed', 'not_covered'],
      ['appt:a_one', 'authorized', null],
      ['appt:a_two', 'failed', 'no_visits_left'],
    ]);
    // Soonest visit first.
    expect(r.items().map((i) => i.title)).toEqual([
      'VA authorization expired · visit Thu, Nov 12 at 9:00 AM',
      'VA authorization does not cover the procedures · visit Fri, Nov 13 at 9:00 AM',
      'VA authorization has no visits left · visit Fri, Nov 13 at 10:00 AM',
      'VA authorization does not cover the procedures · visit Tue, Nov 17 at 10:00 AM',
      'VA authorization does not cover the visit date · visit Mon, May 3 at 9:00 AM',
    ]);
    const codes = await r.view(r.itemOf('appt:a_code').id);
    expect(codes.checklist.find((l) => l.id === 'codes')).toMatchObject({ state: 'failed', detail: 'Not covered: D2740 crown' });

    // A person confirms one by phone: it closes, and the next night's scan does not raise that visit again.
    const gone = r.itemOf('appt:a_gone');
    expect(await r.act(gone.id, 'confirmed_by_phone', { dry_run: true })).toMatchObject({ ok: true, outcome: 'confirmed' });
    expect(getConversation(r.deps.db, gone.id)?.status).toBe('open');
    expect(await r.act(gone.id, 'confirmed_by_phone')).toMatchObject({ ok: true, outcome: 'confirmed' });
    expect(getConversation(r.deps.db, gone.id)?.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_gone')?.state).toBe('confirmed');

    // A recheck that still fails keeps the item and says why; it writes no event beyond the action's own.
    const exp = r.itemOf('appt:a_exp');
    const before = listEvents(r.deps.db, exp.id).length;
    expect(await r.act(exp.id, 'recheck')).toMatchObject({ ok: true, outcome: 'still_failing', dry_run: false });
    expect(getConversation(r.deps.db, exp.id)?.status).toBe('open');
    expect(listEvents(r.deps.db, exp.id).length).toBe(before + 1);

    await r.tick('2026-11-11', '02:00');
    expect(r.items()).toHaveLength(5);
    expect(r.items().filter((i) => i.status === 'open')).toHaveLength(4);
    expect(r.rows().find((x) => x.ref === 'appt:a_gone')?.state).toBe('confirmed');

    // A visit that is cancelled in Dentrix clears its item.
    r.mocks.store.put('appointment', 'a_far', appointment({ id: 'a_far', patient: COVERED, date: '2027-05-03', start: '09:00', status: 'cancelled' }));
    expect((await runFullSync(r.deps)).ok).toBe(true);
    await r.tick('2026-11-12', '02:00');
    expect(r.itemOf('appt:a_far').status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'appt:a_far')?.state).toBe('cancelled');
    expect(outcomesOf(r, r.itemOf('appt:a_far').id)).toEqual(['raised', 'visit_cancelled']);
  });
});

describe('VA authorization, stage 2: after the visit', () => {
  it('a completed VA visit raises a record item; submit_record sends it once and resolves it', async () => {
    const r = await rig({
      visits: [
        { id: 'c_in', patient: COVERED, date: '2026-11-03', start: '09:00', procedures: ['D2740'], status: 'completed' },
        // 14 days ago is the last day inside record_days (14); 15 days ago is outside.
        { id: 'c_edge', patient: COVERED, date: '2026-10-27', start: '09:00', procedures: ['D1110'], status: 'completed' },
        { id: 'c_old', patient: COVERED, date: '2026-10-26', start: '09:00', procedures: ['D1110'], status: 'completed' },
        { id: 'c_noshow', patient: COVERED, date: '2026-11-04', start: '09:00', procedures: ['D1110'], status: 'no_show' },
      ],
      documents: [doc('doc_t1', COVERED, 'treatment_plan', '2026-10-01'), doc('doc_t2', COVERED, 'perio_chart', '2026-11-03')],
    });
    expect(await authOf(r, COVERED)).toMatchObject({ status: 'approved' });

    await r.tick('2026-11-10', '01:59');
    expect(r.items()).toHaveLength(0);
    await r.tick('2026-11-10', '02:00');
    expect(r.counts('scan')).toEqual({ checked: 2, failed: 2, cleared: 0 });
    expect(r.rows()).toEqual([
      { ref: 'rec:c_edge', state: 'to_send', reason: 'send_record' },
      { ref: 'rec:c_in', state: 'to_send', reason: 'send_record' },
    ]);
    const item = r.itemOf('rec:c_in');
    expect(item.title).toBe('Send VA treatment record · visit Tue, Nov 3');
    expect(r.itemOf('rec:c_edge').title).toBe('Send VA treatment record · visit Tue, Oct 27');
    expect(item).toMatchObject({ status: 'open', ops_type: 'exc_va_authorization' });

    // The one ops_type finds the item for either stage: this is what GET /api/exceptions/:id reads.
    expect(findException(r.deps.db, item.id)?.check.key).toBe('va_authorization');
    const view = await r.view(item.id);
    expect(view.checklist.map((l) => `${l.id}:${l.state}`)).toEqual(['found:ok', 'approved:ok', 'dates:ok', 'codes:ok', 'visits:ok', 'notes:todo']);
    expect(view.actions.map((a) => a.name)).toEqual(['submit_record']);
    const submit = view.actions[0];
    expect(submit).toMatchObject({ primary: true });
    // The chart's documents, newest first.
    expect(submit?.fields).toEqual([
      expect.objectContaining({ name: 'notes_document_id', type: 'enum', options: [expect.objectContaining({ value: 'doc_t2' }), expect.objectContaining({ value: 'doc_t1' })] }),
    ]);

    // A dry run previews the authorization, the visit, its codes and the document; it sends nothing.
    const dry = await r.act(item.id, 'submit_record', { dry_run: true, input: { notes_document_id: 'doc_t2' } });
    expect(dry).toMatchObject({ ok: true, dry_run: true, outcome: 'record_sent' });
    const preview = dry.ok ? (dry.preview ?? []) : [];
    expect(preview.map((p) => p.label)).toEqual(['Authorization', 'Visit', 'Codes', 'Document']);
    expect(preview.map((p) => p.value)).toEqual([(await authOf(r, COVERED)).id, 'Tue, Nov 3', 'D2740 crown', 'Perio chart · Nov 3']);
    expect(r.records()).toHaveLength(0);
    expect(r.rows().find((x) => x.ref === 'rec:c_in')?.state).toBe('to_send');
    expect(await r.act(item.id, 'submit_record', { dry_run: true, input: { notes_document_id: 'doc_not_here' } })).toMatchObject({ ok: true, outcome: 'document_not_found' });
    expect(await r.act(item.id, 'submit_record', { input: {} })).toMatchObject({ ok: false, error: 'invalid' });

    // Two clicks at once: the portal hears one.
    const both = await Promise.all([r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_t2' } }), r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_t2' } })]);
    expect(both.filter((x) => x.ok)).toHaveLength(1);
    expect(both.find((x) => x.ok)).toMatchObject({ ok: true, outcome: 'record_sent', dry_run: false });
    expect(both.find((x) => !x.ok)).toMatchObject({ ok: false });
    expect(r.records()).toHaveLength(1);
    expect(getConversation(r.deps.db, item.id)?.status).toBe('resolved');
    expect(r.rows().find((x) => x.ref === 'rec:c_in')?.state).toBe('record_sent');
    expect(outcomesOf(r, item.id)).toEqual(['raised', 'record_sent', 'record_sent']);
    expect(r.itemOf('rec:c_edge').status).toBe('open');

    // The next night nothing is raised again for it.
    await r.tick('2026-11-11', '02:00');
    expect(r.items()).toHaveLength(2);
    expect(r.logs.text()).not.toMatch(new RegExp(`${FIRST}|${LAST}`));
  });

  it('a conflict keeps the item with the failing line', async () => {
    const r = await rig({
      visits: [{ id: 'c_code', patient: UNCOVERED, date: '2026-11-03', start: '09:00', procedures: ['D2740'], status: 'completed' }],
      documents: [doc('doc_c1', UNCOVERED, 'perio_chart', '2026-11-03')],
    });
    expect((await authOf(r, UNCOVERED)).approved_codes).not.toContain('D2740');
    await r.tick('2026-11-10', '02:00');
    const item = r.itemOf('rec:c_code');
    // The scan already shows what the VA will refuse.
    expect((await r.view(item.id)).checklist.find((l) => l.id === 'codes')).toMatchObject({ state: 'failed', detail: 'Not covered: D2740 crown' });

    const res = await r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_c1' } });
    expect(res).toMatchObject({ ok: true, outcome: 'conflict', dry_run: false });
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(r.rows().find((x) => x.ref === 'rec:c_code')?.state).toBe('to_send');
    expect(r.records()).toHaveLength(0);
    if (!res.ok) throw new Error('unreachable');
    const lines = res.view.checklist.map((l) => `${l.id}:${l.state}`);
    expect(lines).toEqual(['found:ok', 'approved:ok', 'dates:ok', 'codes:failed', 'visits:ok', 'notes:todo']);
    expect(res.view.checklist.find((l) => l.id === 'codes')?.detail).toBe('Not covered: D2740 crown');
    // The portal's own words never reach the card.
    expect(JSON.stringify(res)).not.toMatch(/not covered by the authorization/i);
    // The person can try again once it is fixed, and the action is still offered.
    expect(res.view.actions.map((a) => a.name)).toEqual(['submit_record']);
    expect(outcomesOf(r, item.id)).toEqual(['raised', 'conflict']);
  });

  it('a lost answer leaves the row unknown, is never retried by itself, and a recheck makes the same record safe to send again', async () => {
    const r = await rig({
      visits: [
        { id: 'c_lost', patient: COVERED, date: '2026-11-03', start: '09:00', procedures: ['D1110'], status: 'completed' },
        { id: 'c_thrown', patient: ONE_LEFT, date: '2026-11-04', start: '09:00', procedures: ['D1110'], status: 'completed' },
      ],
      documents: [doc('doc_l1', COVERED, 'perio_chart', '2026-11-03'), doc('doc_l2', ONE_LEFT, 'perio_chart', '2026-11-04')],
    });
    await r.tick('2026-11-10', '02:00');
    const item = r.itemOf('rec:c_lost');

    // The portal cannot be reached at all: nothing was sent, so nothing changes and the person is told.
    const real = r.deps.connectors.forRole.bind(r.deps.connectors);
    r.deps.connectors.forRole = ((role: string) => (role === 'payer_portal' ? null : real(role as 'pms'))) as typeof r.deps.connectors.forRole;
    expect(await r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_l1' } })).toMatchObject({ ok: false, error: 'unavailable' });
    r.deps.connectors.forRole = real;
    expect(r.rows().find((x) => x.ref === 'rec:c_lost')?.state).toBe('to_send');
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(r.records()).toHaveLength(0);

    const lose = loseAnswers(r.deps, 'submit_va_treatment_record', 'timeout');

    // The portal took the record; its answer never came back.
    const res = await r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_l1' } });
    expect(res).toMatchObject({ ok: true, outcome: 'unknown' });
    expect(lose.calls()).toBe(1);
    expect(r.records()).toHaveLength(1);
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(r.rows().find((x) => x.ref === 'rec:c_lost')?.state).toBe('unknown');
    if (!res.ok) throw new Error('unreachable');
    expect(res.view.checklist.find((l) => l.id === 'notes')).toMatchObject({ state: 'failed', detail: "We couldn't confirm it went through. Check the portal before you try again." });
    // Sending again is refused until a person looks: only recheck is offered.
    expect(res.view.actions.map((a) => a.name)).toEqual(['recheck']);
    expect(await r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_l1' } })).toMatchObject({ ok: false, error: 'state' });

    // Nothing retries it by itself, however many nights and hours pass.
    await r.tick('2026-11-10', '10:00');
    await r.tick('2026-11-11', '02:00');
    await r.tick('2026-11-11', '10:00');
    expect(lose.calls()).toBe(1);
    expect(r.rows().find((x) => x.ref === 'rec:c_lost')?.state).toBe('unknown');

    // The person checked the portal: the record is there, and the same record comes back when it is sent again.
    expect(await r.act(item.id, 'recheck', { dry_run: true })).toMatchObject({ ok: true, outcome: 'reopened' });
    expect(r.rows().find((x) => x.ref === 'rec:c_lost')?.state).toBe('unknown');
    expect(await r.act(item.id, 'recheck')).toMatchObject({ ok: true, outcome: 'reopened' });
    expect(r.rows().find((x) => x.ref === 'rec:c_lost')?.state).toBe('to_send');
    lose.stop();
    expect(await r.act(item.id, 'submit_record', { input: { notes_document_id: 'doc_l1' } })).toMatchObject({ ok: true, outcome: 'record_sent' });
    expect(r.records()).toHaveLength(1);
    expect(getConversation(r.deps.db, item.id)?.status).toBe('resolved');

    // An error thrown after the call began is the same: unknown, item open.
    const thrown = r.itemOf('rec:c_thrown');
    const boom = loseAnswers(r.deps, 'submit_va_treatment_record', 'throw');
    expect(await r.act(thrown.id, 'submit_record', { input: { notes_document_id: 'doc_l2' } })).toMatchObject({ ok: true, outcome: 'unknown' });
    expect(boom.calls()).toBe(1);
    expect(r.rows().find((x) => x.ref === 'rec:c_thrown')?.state).toBe('unknown');
    expect(getConversation(r.deps.db, thrown.id)?.status).toBe('open');
    boom.stop();
  });
});

describe('VA authorization, recheck dry run', () => {
  it('a recheck dry run on a visit cancelled since the last scan still answers with a preview and writes nothing', async () => {
    const r = await rig({ visits: [{ id: 'a_pen', patient: PENDING, date: '2026-11-16', start: '09:00', procedures: ['D1110'] }] });
    await r.tick('2026-11-10', '02:00');
    const item = r.itemOf('appt:a_pen');
    r.mocks.store.put('appointment', 'a_pen', appointment({ id: 'a_pen', patient: PENDING, date: '2026-11-16', start: '09:00', status: 'cancelled' }));
    expect((await runFullSync(r.deps)).ok).toBe(true);
    const dry = await r.act(item.id, 'recheck', { dry_run: true });
    expect(dry).toMatchObject({ ok: true, outcome: 'visit_cancelled', dry_run: true });
    // FD-118's form reads a null preview as "nothing to show" and runs the real action at once.
    expect(dry.ok && dry.preview).not.toBeNull();
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
  });
});
