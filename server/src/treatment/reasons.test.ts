import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, addCrmPatient, freezeClock, makeDeps, testCadence, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { actionsIn, getScenario, upsertScenario } from '../assistant/scenarios.js';
import { TREATMENT_REASONS, type CadenceSettings, type RecordedTreatmentReason } from '../contracts.js';
import { listEvents } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { zonedInstant } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { ATLANTIC_SCENARIOS, seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { getRun, startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';
import { openItemFor, openItems, planFor, recordTreatmentReason, TreatmentReasonError, upgradeTreatmentScenario } from './reasons.js';

// Tuesday 2026-11-10 10:00 in Phoenix.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const TODAY = '2026-11-10';
const staff = { kind: 'staff', id: 7 } as const;

let restore: (() => void) | null = null;
let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
  restore?.();
  restore = null;
});

interface Rig {
  deps: TestDeps;
  db: Db;
  wfId: number;
}

const STEPS: CadenceSettings['steps'] = [
  { id: 's1', timing: { day: 2, at: '10:00' }, kind: 'message', channel: 'sms', template: 'Hi {first_name}. Reply STOP to opt out.' },
  { id: 's2', timing: { day: 7, at: '10:00' }, kind: 'assistant', channel: 'sms', scenario_key: 'treatment_followup', template: 'Hi {first_name}. Reply STOP to opt out.' },
  { id: 's3', timing: { day: 14, at: '10:00' }, kind: 'assistant', channel: 'sms', scenario_key: 'treatment_followup', label: 'Objection question', template: 'Hi {first_name}. Reply STOP to opt out.' },
];

/** A migrated database with the Atlantic teams and scenarios, the clock frozen, and a treatment workflow row. */
function rig(log?: ReturnType<typeof captureLogger>): Rig {
  restore = freezeClock(NOW_ISO);
  const made = makeDeps(log ? { log: log.log } : {});
  tmp = made.tmp;
  const db = made.deps.db;
  seedAtlanticSetup(db);
  const wf = insertWorkflow(
    db,
    { key: 'treatment_followup', name: 'Treatment follow-up', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null },
    testCadence({ audience: { key: 'treatment_unscheduled', params: {} }, steps: STEPS, exit_on: ['treatment_scheduled'] }),
    { kind: 'system' },
  );
  return { deps: made.deps, db, wfId: wf.id };
}

let phoneSeq = 10;
const item = (id: string, priority: 'A' | 'B' | 'C', status: 'proposed' | 'scheduled' | 'completed' | 'declined' = 'proposed') => ({
  id,
  cdt_code: 'D2740',
  description: 'Crown',
  tooth: '8',
  priority,
  fee_cents: 100000,
  status,
});

/** An invented patient with one open plan and an active treatment run on it (the plan is `plan_<id>`). */
function enrolled(r: Rig, id: string, o: { run?: boolean; created_on?: string; items?: ReturnType<typeof item>[]; planStatus?: string } = {}): { patient: string; plan: string; run: number | null } {
  phoneSeq += 1;
  addCrmPatient(r.db, { id, first_name: 'Quill', phone: `+160255501${phoneSeq}` });
  const plan = `plan_${id}`;
  r.db
    .prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(plan, id, o.created_on ?? '2026-11-01', o.planStatus ?? 'open', JSON.stringify(o.items ?? [item(`${id}_1`, 'A')]), NOW_ISO);
  let run: number | null = null;
  if (o.run !== false) {
    run = startRun(
      r.db,
      r.wfId,
      'patient',
      { subject_id: id, patient_id: id, conversation_id: null, audience_ref: `plan:${plan}`, anchor: o.created_on ?? '2026-11-01', rank: 0, first_name: 'Quill', language: 'en' },
      { step_id: 's2', due_at: new Date('2026-11-12T17:00:00.000Z'), passed_offset: 2 * 1440 + 600 },
      new Date(NOW_ISO),
    );
  }
  return { patient: id, plan, run };
}

const rows = (db: Db): { id: number; patient_id: string; plan_id: string; reason: string; follow_up_on: string | null; source: string; actor_kind: string; actor_id: number | null; conversation_id: number | null; run_id: number | null; task_conversation_id: number | null; at: string }[] =>
  db.prepare('SELECT * FROM treatment_reasons ORDER BY id').all() as never;
const tasks = (db: Db) =>
  db
    .prepare(
      `SELECT c.id, c.title, c.ops_type, c.ops_ref, c.payload, c.patient_id, t.key AS team FROM conversations c LEFT JOIN teams t ON t.id = c.team_id
        WHERE c.kind = 'operations' ORDER BY c.id`,
    )
    .all() as { id: number; title: string; ops_type: string; ops_ref: string; payload: string; patient_id: string | null; team: string | null }[];
const dayAt = (date: string): string => zonedInstant(date, '10:00', PRACTICE_TIME_ZONE).toISOString();
const plusDays = (n: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('treatment reasons', () => {
  it('each reason does its next action: the right team\'s task, a deferral to the date, an exit handed_off, or nothing', () => {
    const r = rig();
    const cases: { reason: RecordedTreatmentReason; date?: string; next: string; team: string | null; title: string | null; run: 'exited' | 'active' | 'deferred' }[] = [
      { reason: 'cost', next: 'billing_task', team: 'billing', title: 'Treatment follow-up: cost question', run: 'exited' },
      { reason: 'fear', next: 'clinical_task', team: 'clinical', title: 'Treatment follow-up: patient is anxious', run: 'active' },
      { reason: 'timing', next: 'continue', team: null, title: null, run: 'active' },
      { reason: 'insurance', next: 'billing_task', team: 'billing', title: 'Treatment follow-up: check benefits', run: 'exited' },
      { reason: 'spouse', date: plusDays(3), next: 'defer', team: null, title: null, run: 'deferred' },
      { reason: 'wait', date: plusDays(120), next: 'defer', team: null, title: null, run: 'deferred' },
      { reason: 'second_opinion', next: 'front_office_task', team: 'front_office', title: 'Treatment follow-up: second opinion', run: 'exited' },
    ];
    for (const c of cases) {
      const e = enrolled(r, `p_${c.reason}`);
      const before = getRun(r.db, e.run as number)!;
      const tasksBefore = tasks(r.db).length;
      const eventsBefore = r.db.prepare("SELECT COUNT(*) FROM conversation_events WHERE type = 'treatment_reason'").pluck().get() as number;
      const out = recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason: c.reason, ...(c.date ? { follow_up_on: c.date } : {}), source: 'staff', actor: staff });
      expect(out.next, c.reason).toBe(c.next);
      expect(out.id, c.reason).toBeTypeOf('number');

      // The reason row: ids, codes, the actor, the run it acted on.
      const row = rows(r.db).find((x) => x.id === out.id)!;
      expect(row, c.reason).toMatchObject({ patient_id: e.patient, plan_id: e.plan, reason: c.reason, follow_up_on: c.date ?? null, source: 'staff', actor_kind: 'staff', actor_id: 7, run_id: e.run, at: NOW_ISO });

      // The task: one, for the right team, the fixed title, ops_ref from the row id, ids and the reason key only, the patient linked.
      const made = tasks(r.db).slice(tasksBefore);
      if (c.team === null) {
        expect(made, c.reason).toEqual([]);
        expect(row.task_conversation_id, c.reason).toBeNull();
      } else {
        expect(made, c.reason).toHaveLength(1);
        expect(made[0], c.reason).toMatchObject({ title: c.title, ops_type: 'treatment_reason', ops_ref: `treason:${out.id}`, patient_id: e.patient, team: c.team });
        expect(JSON.parse(made[0]!.payload), c.reason).toEqual({ patient_id: e.patient, plan_id: e.plan, reason: c.reason, run_id: e.run });
        expect(row.task_conversation_id, c.reason).toBe(made[0]!.id);
      }

      // The run: handed off, deferred to the date at 10:00 practice time, or untouched.
      const after = getRun(r.db, e.run as number)!;
      if (c.run === 'exited') expect(after, c.reason).toMatchObject({ state: 'exited', exit_reason: 'handed_off', next_due_at: null });
      else if (c.run === 'deferred') expect(after, c.reason).toMatchObject({ state: 'active', next_due_at: dayAt(c.date as string), claimed_by: null });
      else expect(after, c.reason).toMatchObject({ state: 'active', next_due_at: before.next_due_at });

      // One event, the reason: on the task when there is one; with no task and no thread of the patient's there is nowhere to put it.
      const eventCount = (): number => r.db.prepare("SELECT COUNT(*) FROM conversation_events WHERE type = 'treatment_reason'").pluck().get() as number;
      if (c.team !== null) {
        expect(listEvents(r.db, row.task_conversation_id as number).filter((ev) => ev.type === 'treatment_reason').map((ev) => [ev.detail, ev.actor_kind, ev.actor_id]), c.reason).toEqual([[{ reason: c.reason }, 'staff', 7]]);
      }
      expect(eventCount(), c.reason).toBe(eventsBefore + (c.team !== null ? 1 : 0));
    }
    // Seven recordings, seven rows; every other run is still where it was.
    expect(rows(r.db).map((x) => x.reason)).toEqual(cases.map((c) => c.reason));
  });

  it('family and wait need a date within 90 and 365 days', () => {
    const r = rig();
    const e = enrolled(r, 'p_dates');
    const rec = (reason: RecordedTreatmentReason, follow_up_on?: string) => recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason, ...(follow_up_on !== undefined ? { follow_up_on } : {}), source: 'staff', actor: staff });
    const code = (fn: () => unknown): string => {
      try {
        fn();
        return 'accepted';
      } catch (err) {
        return err instanceof TreatmentReasonError ? err.code : `other:${String(err)}`;
      }
    };
    // Spouse: at most 90 days ahead, and from tomorrow.
    expect(code(() => rec('spouse'))).toBe('invalid_date');
    expect(code(() => rec('spouse', plusDays(91)))).toBe('invalid_date');
    expect(code(() => rec('spouse', TODAY))).toBe('invalid_date');
    expect(code(() => rec('spouse', plusDays(-1)))).toBe('invalid_date');
    expect(code(() => rec('spouse', '2027-02-30'))).toBe('invalid_date');
    expect(code(() => rec('spouse', 'next friday'))).toBe('invalid_date');
    expect(rows(r.db)).toEqual([]);
    expect(code(() => rec('spouse', plusDays(90)))).toBe('accepted');
    // Wait: at most 365.
    expect(code(() => rec('wait'))).toBe('invalid_date');
    expect(code(() => rec('wait', plusDays(366)))).toBe('invalid_date');
    expect(code(() => rec('wait', plusDays(365)))).toBe('accepted');
    expect(rows(r.db).map((x) => [x.reason, x.follow_up_on])).toEqual([['spouse', plusDays(90)], ['wait', plusDays(365)]]);
    // The table the web reads says the same.
    expect(TREATMENT_REASONS.filter((x) => x.needs_date).map((x) => [x.key, x.max_days])).toEqual([['spouse', 90], ['wait', 365]]);
    // Any other reason takes no date: one that is given is not kept.
    rec('cost', plusDays(5));
    expect(rows(r.db).at(-1)).toMatchObject({ reason: 'cost', follow_up_on: null });
  });

  it('the dates are practice dates: 20:00 in Phoenix is still the day before in UTC', () => {
    restore = freezeClock('2026-11-10T03:00:00.000Z'); // Mon 2026-11-09 20:00 in Phoenix
    const made = makeDeps();
    tmp = made.tmp;
    const r: Rig = { deps: made.deps, db: made.deps.db, wfId: 0 };
    seedAtlanticSetup(r.db);
    const wf = insertWorkflow(r.db, { key: 'treatment_followup', name: 'T', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null }, testCadence({ steps: STEPS }), { kind: 'system' });
    r.wfId = wf.id;
    const e = enrolled(r, 'p_tz');
    const rec = (date: string) => () => recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason: 'spouse', follow_up_on: date, source: 'staff', actor: staff });
    // The 10th is tomorrow in Phoenix; the 9th is today.
    expect(rec('2026-11-09')).toThrow(TreatmentReasonError);
    expect(rec('2026-11-10')).not.toThrow();
    // 90 days ahead of the 9th is 2027-02-07; of the 10th (the server's UTC date) it would be the 8th.
    expect(rec('2027-02-08')).toThrow(TreatmentReasonError);
    expect(rec('2027-02-07')).not.toThrow();
  });

  it('reasons are append-only and the latest per plan counts', () => {
    const r = rig();
    const e = enrolled(r, 'p_latest');
    const first = recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason: 'timing', source: 'staff', actor: staff });
    expect(openItemFor(r.db, e.patient, e.plan)).toMatchObject({ reason: 'timing', reason_at: NOW_ISO, follow_up_on: null, run_id: e.run, priority: 'A', plan_id: e.plan, patient_id: e.patient, name: 'Quill Testperson' });
    restore?.();
    restore = freezeClock('2026-11-10T18:00:00.000Z');
    const second = recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason: 'spouse', follow_up_on: plusDays(4), source: 'staff', actor: staff });
    // The latest row is the plan's reason; the first stays.
    expect(openItemFor(r.db, e.patient, e.plan)).toMatchObject({ reason: 'spouse', reason_at: '2026-11-10T18:00:00.000Z', follow_up_on: plusDays(4) });
    expect(rows(r.db).map((x) => [x.id, x.reason])).toEqual([[first.id, 'timing'], [second.id, 'spouse']]);
    expect(openItems(r.db)).toEqual([expect.objectContaining({ plan_id: e.plan, reason: 'spouse' })]);

    expect(() => r.db.prepare("UPDATE treatment_reasons SET reason = 'cost' WHERE id = ?").run(first.id)).toThrow(/treatment_reasons is append-only/);
    expect(() => r.db.prepare('DELETE FROM treatment_reasons WHERE id = ?').run(first.id)).toThrow(/treatment_reasons is append-only/);
    expect(() => r.db.prepare('DELETE FROM treatment_reasons').run()).toThrow(/append-only/);
    // The table refuses a reason the funnel derives, and a source nobody has.
    const bad = (reason: string, source: string) => () =>
      r.db.prepare("INSERT INTO treatment_reasons (patient_id, plan_id, reason, source, actor_kind, at) VALUES ('p', 'x', ?, ?, 'staff', ?)").run(reason, source, NOW_ISO);
    expect(bad('no_response', 'staff')).toThrow(/CHECK/);
    expect(bad('cost', 'patient')).toThrow(/CHECK/);
    expect(rows(r.db)).toHaveLength(2);
  });

  it('finds the plan: the active run\'s, else the newest open plan with a proposed item, else none', () => {
    const r = rig();
    // A run's plan wins over a newer plan.
    const a = enrolled(r, 'p_run', { created_on: '2026-10-01' });
    r.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('plan_newer', 'p_run', '2026-11-05', 'open', ?, ?)").run(JSON.stringify([item('n1', 'B')]), NOW_ISO);
    expect(planFor(r.db, a.patient)).toBe(a.plan);
    // No run: the newest open plan that still has a proposed item; a closed one, one with nothing proposed and another patient's never.
    const b = enrolled(r, 'p_norun', { run: false, created_on: '2026-09-01' });
    r.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('plan_b2', 'p_norun', '2026-10-01', 'open', ?, ?)").run(JSON.stringify([item('b2', 'C')]), NOW_ISO);
    r.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('plan_b3', 'p_norun', '2026-10-20', 'closed', ?, ?)").run(JSON.stringify([item('b3', 'A')]), NOW_ISO);
    r.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('plan_b4', 'p_norun', '2026-10-25', 'open', ?, ?)").run(JSON.stringify([item('b4', 'A', 'completed')]), NOW_ISO);
    expect(planFor(r.db, b.patient)).toBe('plan_b2');
    const none = enrolled(r, 'p_none', { run: false, items: [item('x', 'A', 'declined')] });
    expect(planFor(r.db, none.patient)).toBeNull();
    expect(planFor(r.db, 'nobody')).toBeNull();
    // A run that has ended no longer names the plan.
    r.db.prepare("UPDATE workflow_runs SET state = 'exited' WHERE subject_id = 'p_run'").run();
    expect(planFor(r.db, a.patient)).toBe('plan_newer');
  });

  it('a plan that is not the patient\'s, or has nothing proposed, is no plan and writes nothing', () => {
    const r = rig();
    const mine = enrolled(r, 'p_mine');
    const theirs = enrolled(r, 'p_theirs');
    const done = enrolled(r, 'p_done', { run: false, items: [item('d1', 'A', 'completed')] });
    const closed = enrolled(r, 'p_closed', { run: false, planStatus: 'closed' });
    const rec = (patient: string, plan: string) => () => recordTreatmentReason(r.deps, { patient_id: patient, plan_id: plan, reason: 'cost', source: 'staff', actor: staff });
    for (const [patient, plan] of [[mine.patient, theirs.plan], [mine.patient, 'plan_nope'], [done.patient, done.plan], [closed.patient, closed.plan], ['p_nobody', mine.plan]] as const) {
      expect(rec(patient, plan), `${patient} ${plan}`).toThrow(expect.objectContaining({ name: 'TreatmentReasonError', code: 'no_plan' }));
    }
    expect(rows(r.db)).toEqual([]);
    expect(tasks(r.db)).toEqual([]);
    expect(getRun(r.db, theirs.run as number)?.state).toBe('active');
    expect(getRun(r.db, mine.run as number)?.state).toBe('active');
  });

  it('a dry run validates and writes nothing: no row, task, event, exit or deferral', () => {
    const r = rig();
    const e = enrolled(r, 'p_dry');
    const before = {
      run: getRun(r.db, e.run as number),
      events: r.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get(),
      conversations: r.db.prepare('SELECT COUNT(*) FROM conversations').pluck().get(),
    };
    const dry = (reason: RecordedTreatmentReason, follow_up_on?: string) =>
      recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason, ...(follow_up_on !== undefined ? { follow_up_on } : {}), source: 'assistant', actor: { kind: 'assistant' }, dryRun: true });
    const nexts = [dry('cost'), dry('fear'), dry('timing'), dry('insurance'), dry('spouse', plusDays(5)), dry('wait', plusDays(50)), dry('second_opinion')].map((o) => o.next);
    expect(nexts).toEqual(['billing_task', 'clinical_task', 'continue', 'billing_task', 'defer', 'defer', 'front_office_task']);
    expect(nexts.length).toBe(7);
    expect(dry('cost').id).toBeNull();
    expect(rows(r.db)).toEqual([]);
    expect(tasks(r.db)).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get()).toBe(before.events);
    expect(r.db.prepare('SELECT COUNT(*) FROM conversations').pluck().get()).toBe(before.conversations);
    expect(getRun(r.db, e.run as number)).toEqual(before.run);
    // It validates: a missing or out-of-range date and a plan that is not the patient's are refused, as for real.
    expect(() => dry('spouse')).toThrow(TreatmentReasonError);
    expect(() => dry('wait', plusDays(366))).toThrow(TreatmentReasonError);
    expect(() => recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: 'plan_nope', reason: 'cost', source: 'assistant', actor: { kind: 'assistant' }, dryRun: true })).toThrow(TreatmentReasonError);
  });

  it('a run of another plan of the same patient is left alone, and a plan with no run still records', () => {
    const r = rig();
    const e = enrolled(r, 'p_two');
    r.db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('plan_two_b', 'p_two', '2026-10-01', 'open', ?, ?)").run(JSON.stringify([item('t2', 'B')]), NOW_ISO);
    const out = recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: 'plan_two_b', reason: 'cost', source: 'staff', actor: staff });
    // The task is opened, but the run belongs to the other plan: it stays.
    expect(out.next).toBe('billing_task');
    expect(getRun(r.db, e.run as number)?.state).toBe('active');
    expect(rows(r.db)[0]).toMatchObject({ plan_id: 'plan_two_b', run_id: null });
    expect(tasks(r.db)).toHaveLength(1);
    // A deferral with no run to move is a "continue".
    expect(recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: 'plan_two_b', reason: 'wait', follow_up_on: plusDays(30), source: 'staff', actor: staff }).next).toBe('continue');
    expect(openItemFor(r.db, e.patient, 'plan_two_b')).toMatchObject({ run_id: null, reason: 'wait', priority: 'B', step_label: null });
  });

  it('the event goes on the thread the reason came in on, else the task, else the patient\'s newest thread', () => {
    const r = rig();
    const talking = enrolled(r, 'p_talk');
    const thread = (patient: string, address: string): number => {
      r.db.prepare("INSERT INTO conversations (kind, channel, address, patient_id, identity, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, 'verified', ?, ?, ?)").run(address, patient, NOW_ISO, NOW_ISO, NOW_ISO);
      return r.db.prepare('SELECT max(id) FROM conversations').pluck().get() as number;
    };
    const own = thread(talking.patient, '+16025550177');
    // The assistant's reason: on the conversation it came in on, even though a task was opened too.
    const cost = recordTreatmentReason(r.deps, { patient_id: talking.patient, plan_id: talking.plan, reason: 'cost', source: 'assistant', actor: { kind: 'assistant' }, conversation_id: own });
    expect(rows(r.db).find((x) => x.id === cost.id)).toMatchObject({ source: 'assistant', actor_kind: 'assistant', actor_id: null, conversation_id: own });
    expect(listEvents(r.db, own).filter((e) => e.type === 'treatment_reason').map((e) => [e.detail, e.actor_kind])).toEqual([[{ reason: 'cost' }, 'assistant']]);
    // Staff on a patient with a thread and no task: the patient's newest thread.
    const quiet = enrolled(r, 'p_quiet');
    const t1 = thread(quiet.patient, '+16025550178');
    recordTreatmentReason(r.deps, { patient_id: quiet.patient, plan_id: quiet.plan, reason: 'timing', source: 'staff', actor: staff });
    expect(listEvents(r.db, t1).filter((e) => e.type === 'treatment_reason')).toHaveLength(1);
    // No thread and no task: the row is the record, and there is no event to write.
    const alone = enrolled(r, 'p_alone');
    const before = r.db.prepare("SELECT COUNT(*) FROM conversation_events WHERE type = 'treatment_reason'").pluck().get() as number;
    recordTreatmentReason(r.deps, { patient_id: alone.patient, plan_id: alone.plan, reason: 'timing', source: 'staff', actor: staff });
    expect(r.db.prepare("SELECT COUNT(*) FROM conversation_events WHERE type = 'treatment_reason'").pluck().get()).toBe(before);
    expect(rows(r.db).at(-1)).toMatchObject({ patient_id: alone.patient, conversation_id: null });
  });

  it('the log line carries ids and reason keys only', () => {
    const log = captureLogger();
    const r = rig(log);
    const e = enrolled(r, 'p_log');
    recordTreatmentReason(r.deps, { patient_id: e.patient, plan_id: e.plan, reason: 'spouse', follow_up_on: plusDays(9), source: 'staff', actor: staff });
    const lines = log.lines().filter((l) => l.msg === 'treatment reason');
    expect(lines).toEqual([expect.objectContaining({ reason: 'spouse', source: 'staff', next: 'defer', plan_id: e.plan })]);
    expect(log.text()).not.toContain(plusDays(9));
    expect(log.text()).not.toContain('Quill');
    expect(log.text()).not.toContain('Testperson');
  });
});

describe('the scenario upgrade', () => {
  const SEEDED = ATLANTIC_SCENARIOS.find((s) => s.key === 'treatment_followup')!;

  it('the scenario upgrade touches only the seeded text', () => {
    const r = rig();
    const was = getScenario(r.db, 'treatment_followup')!;
    expect(was.steps).toBe(SEEDED.steps);
    const others = r.db.prepare("SELECT key, steps, updated_at FROM scenarios WHERE key != 'treatment_followup' ORDER BY id").all();

    upgradeTreatmentScenario(r.db);
    const now = getScenario(r.db, 'treatment_followup')!;
    expect(now.steps).not.toBe(was.steps);
    // The steps name the action, and every action they name exists.
    expect(actionsIn(now.steps)).toEqual(['get_patient_overview', 'find_slots', 'book_slot', 'record_treatment_reason']);
    expect(now.steps).toContain('ask which date to follow up on first');
    // Nothing but the steps changed; no other scenario was touched.
    expect({ ...now, steps: was.steps }).toEqual(was);
    expect(r.db.prepare("SELECT key, steps, updated_at FROM scenarios WHERE key != 'treatment_followup' ORDER BY id").all()).toEqual(others);

    // Twice is once: the second run writes nothing.
    const stamp = r.db.prepare("SELECT updated_at FROM scenarios WHERE key = 'treatment_followup'").pluck().get();
    restore?.();
    restore = freezeClock('2026-11-11T17:00:00.000Z');
    upgradeTreatmentScenario(r.db);
    expect(getScenario(r.db, 'treatment_followup')).toEqual(now);
    expect(r.db.prepare("SELECT updated_at FROM scenarios WHERE key = 'treatment_followup'").pluck().get()).toBe(stamp);
  });

  it('an edited scenario is never touched, whatever the edit', () => {
    for (const edit of [(s: string) => `${s}\n5. Mention the weather.`, (s: string) => s.replace('Ask whether', 'Ask if'), (s: string) => `${s} `]) {
      const r = rig();
      const edited = edit(SEEDED.steps);
      expect(edited).not.toBe(SEEDED.steps);
      upsertScenario(r.db, { ...SEEDED, steps: edited });
      const was = r.db.prepare("SELECT * FROM scenarios WHERE key = 'treatment_followup'").get();
      upgradeTreatmentScenario(r.db);
      expect(r.db.prepare("SELECT * FROM scenarios WHERE key = 'treatment_followup'").get()).toEqual(was);
      tmp?.cleanup();
      tmp = null;
      restore?.();
      restore = null;
    }
  });

  it('a scenario already upgraded, or deleted, is left as it is and nothing throws', () => {
    const r = rig();
    r.db.prepare("DELETE FROM scenarios WHERE key = 'treatment_followup'").run();
    expect(() => upgradeTreatmentScenario(r.db)).not.toThrow();
    expect(getScenario(r.db, 'treatment_followup')).toBeNull();
  });
});
