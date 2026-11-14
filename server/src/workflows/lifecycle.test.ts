import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, freezeClock, seedAgent, testCadence, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { CADENCE_PRIORITY, LIFECYCLE_STAGES, type CadenceSettings, type LifecycleStage, type LifecycleStageView } from '../contracts.js';
import type { Db } from '../db/core.js';
import { addDays } from '../lib/time.js';
import { seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { lifecycle } from './lifecycle.js';
import { WORKFLOW_SEEDS } from './seeds.js';
import { STAGE_OF_KIND, STAGE_OF_WORKFLOW } from './stages.js';
import { archiveWorkflow, getWorkflow, insertWorkflow, saveSettings, seedWorkflows, setStatus } from './store.js';
import type { WorkflowRecord } from './types.js';

// Tuesday 2026-11-10, 19:00 in Phoenix: the UTC date is already the 11th, so a window read in UTC would be a day off.
const NOW_ISO = '2026-11-11T02:00:00.000Z';
const NOW = new Date(NOW_ISO);
const TODAY = '2026-11-10';
const day = (n: number): string => addDays(TODAY, n);

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

function open(): Db {
  restore = freezeClock(NOW_ISO);
  t = tmpDb();
  return t.db;
}

let seq = 0;
function visit(db: Db, date: string, status: string, patient = 'pt_visits', type = 'filling'): void {
  seq += 1;
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'pr_test', ?, '09:00', '10:00', ?, '[]', ?, 'staff', ?, ?)`,
  ).run(`a_${seq}`, patient, date, type, status, NOW_ISO, NOW_ISO);
}

function plan(db: Db, id: string, patient: string, status: 'open' | 'closed', items: { status: string; priority: string }[]): void {
  db.prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    patient,
    day(-30),
    status,
    JSON.stringify(items.map((i, n) => ({ id: `${id}_i${n}`, cdt_code: 'D2391', description: 'Filling', tooth: '14', priority: i.priority, fee_cents: 20000, status: i.status }))),
    NOW_ISO,
  );
}

function balance(db: Db, patient: string, b: { d0_30?: number; d31_60?: number; d61_90?: number; d90_plus?: number }): void {
  const [a, c, d, e] = [b.d0_30 ?? 0, b.d31_60 ?? 0, b.d61_90 ?? 0, b.d90_plus ?? 0];
  db.prepare('INSERT INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(patient, TODAY, a + c + d + e, a, c, d, e, NOW_ISO);
}

const stage = (views: LifecycleStageView[], key: LifecycleStage): LifecycleStageView => {
  const v = views.find((s) => s.key === key);
  expect(v, key).toBeDefined();
  return v as LifecycleStageView;
};
const counts = (views: LifecycleStageView[]): Record<string, number | null> => Object.fromEntries(views.map((s) => [s.key, s.patients]));
const keysOf = (views: LifecycleStageView[], key: LifecycleStage): string[] => stage(views, key).workflows.map((w) => w.key);

/** Every seed, switched off (profile none), after the Atlantic install's teams and scenarios that the seeds' steps name. */
function seedAll(db: Db): void {
  seedAtlanticSetup(db);
  const r = seedWorkflows(db, 'none', WORKFLOW_SEEDS);
  expect(r.skipped).toEqual([]);
  expect(r.written).toHaveLength(WORKFLOW_SEEDS.length);
}

describe('lifecycle map', () => {
  it('stage populations from the mirror at now', () => {
    const db = open();
    addCrmPatient(db, { id: 'pt_visits' });
    // One patient per row below, so each window's edges are read on their own. The date is the offset from the practice date.
    const rows: [number, string][] = [
      [-9, 'completed'],
      [-8, 'completed'], // out of review by one day
      [-7, 'completed'], // review's first day
      [-3, 'completed'], // out of post-visit by one day
      [-2, 'completed'], // post-visit's first day
      [-1, 'completed'],
      [0, 'completed'], // the last day of both
      [0, 'scheduled'], // out of confirmation and pre-visit by one day, and in today
      [0, 'confirmed'],
      [0, 'cancelled'], // today, but never counted
      [0, 'no_show'],
      [1, 'scheduled'], // confirmation's first day
      [1, 'confirmed'], // pre-visit only: a confirmed visit is already confirmed
      [2, 'scheduled'], // confirmation's last day
      [3, 'scheduled'], // out of confirmation by one day
      [7, 'confirmed'], // pre-visit's last day
      [7, 'cancelled'],
      [8, 'scheduled'], // out of pre-visit by one day
      [8, 'confirmed'],
    ];
    for (const [off, status] of rows) visit(db, day(off), status);

    // Treatment: a patient counts once, however many open plans or proposed items; closed plans and plans with nothing proposed do not.
    plan(db, 'pl1', 'pt_t1', 'open', [{ status: 'proposed', priority: 'A' }, { status: 'proposed', priority: 'C' }]);
    plan(db, 'pl2', 'pt_t2', 'open', [{ status: 'scheduled', priority: 'A' }, { status: 'completed', priority: 'B' }, { status: 'declined', priority: 'B' }]);
    plan(db, 'pl3', 'pt_t3', 'closed', [{ status: 'proposed', priority: 'A' }]);
    plan(db, 'pl4', 'pt_t4', 'open', [{ status: 'proposed', priority: 'B' }]);
    plan(db, 'pl5', 'pt_t4', 'open', [{ status: 'proposed', priority: 'A' }]);
    plan(db, 'pl6', 'pt_t5', 'open', []);
    plan(db, 'pl7', 'pt_t6', 'open', [{ status: 'scheduled', priority: 'A' }, { status: 'proposed', priority: 'B' }]);

    // AR: anything past 30 days, in any of the three older buckets.
    balance(db, 'pt_a1', { d31_60: 100 });
    balance(db, 'pt_a2', { d61_90: 5 });
    balance(db, 'pt_a3', { d90_plus: 1 });
    balance(db, 'pt_a4', { d0_30: 50_000 });
    balance(db, 'pt_a5', {});

    // Recall (FD-47's audience, defaults 30 days before to 365 after): two members.
    addCrmPatient(db, { id: 'pt_r1', recall_due: day(10) });
    addCrmPatient(db, { id: 'pt_r2', recall_due: day(-60) });
    addCrmPatient(db, { id: 'pt_r3', recall_due: day(-400) });
    addCrmPatient(db, { id: 'pt_r4', recall_due: day(45) });
    addCrmPatient(db, { id: 'pt_r5', recall_due: day(10), status: 'inactive' });

    // Reactivation (FD-61's audience, default 18 months): two members.
    for (const [id, last] of [['pt_d1', '2025-01-10'], ['pt_d2', '2024-06-01'], ['pt_d3', '2025-09-01'], ['pt_d4', null]] as const) {
      addCrmPatient(db, { id });
      db.prepare('UPDATE crm_patients SET last_visit = ? WHERE id = ?').run(last, id);
    }

    const views = lifecycle(db, NOW);
    expect(views.map((s) => s.key)).toEqual(['confirmation', 'pre_visit', 'appointment', 'post_visit', 'treatment', 'recall', 'reactivation', 'review', 'ar']);
    expect(counts(views)).toEqual({
      confirmation: 2, // the scheduled visits on the 11th and 12th, not the confirmed one beside them
      pre_visit: 5, // scheduled or confirmed, the 11th to the 17th
      appointment: 4, // today's, but the cancelled one
      post_visit: 3, // completed on the 8th, 9th and 10th
      treatment: 3, // pt_t1, pt_t4, pt_t6
      recall: 2,
      reactivation: 2,
      review: 5, // completed from the 3rd to the 10th
      ar: 3,
    });
  });

  it('the recall and reactivation counts take the parameters of the workflow keyed recall and reactivation', () => {
    const db = open();
    seedAll(db);
    addCrmPatient(db, { id: 'pt_r1', recall_due: day(-60) });
    addCrmPatient(db, { id: 'pt_r2', recall_due: day(-10) });
    addCrmPatient(db, { id: 'pt_d1' });
    db.prepare("UPDATE crm_patients SET last_visit = '2025-01-10' WHERE id = 'pt_d1'").run();
    // The seeds' own parameters: both overdue patients are inside 365 days, and the visit of 2025-01-10 is 22 months back.
    expect(counts(lifecycle(db, NOW))).toMatchObject({ recall: 2, reactivation: 1 });
    // A narrower window on the workflow itself: only the patient overdue by less than 30 days; and 24 months.
    const narrow = (key: string, params: Record<string, number>): void => {
      const wf = getWorkflow(db, key) as WorkflowRecord;
      const settings = wf.settings as CadenceSettings;
      saveSettings(db, key, { ...settings, audience: { ...settings.audience, params } }, { kind: 'system' });
    };
    narrow('recall', { before_due_days: 30, overdue_max_days: 30 });
    narrow('reactivation', { months: 24 });
    expect(counts(lifecycle(db, NOW))).toMatchObject({ recall: 1, reactivation: 0 });
  });

  it("an archived workflow's stored parameters are not used; the audience's defaults are", () => {
    const db = open();
    addCrmPatient(db, { id: 'pt_r1', recall_due: day(-60) });
    addCrmPatient(db, { id: 'pt_r2', recall_due: day(-10) });
    // A copy keyed recall, with a window that holds only the patient overdue by less than 30 days.
    const narrow = testCadence({ audience: { key: 'recall_due', params: { before_due_days: 30, overdue_max_days: 30 } } });
    insertWorkflow(db, { key: 'recall', name: 'Recall copy', description: 'A copy.', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, narrow, { kind: 'system' });
    expect(counts(lifecycle(db, NOW)).recall).toBe(1);
    // Archived, it no longer holds the parameters: the audience's own defaults count both patients again.
    archiveWorkflow(db, 'recall');
    expect(counts(lifecycle(db, NOW)).recall).toBe(2);
  });

  it('every stage is null while the mirror holds no patients', () => {
    const db = open();
    seedAll(db);
    visit(db, TODAY, 'scheduled');
    const views = lifecycle(db, NOW);
    expect(views).toHaveLength(9);
    expect(views.map((s) => s.patients)).toEqual([null, null, null, null, null, null, null, null, null]);
    // The workflows are still listed: the map shows coverage without a population.
    expect(keysOf(views, 'recall')).toEqual(['recall']);
  });

  it('each seeded workflow maps to one stage; a stage with none on is not covered', () => {
    const db = open();
    seedAll(db);
    let views = lifecycle(db, NOW);
    expect(views.map((s) => [s.key, s.label])).toEqual([
      ['confirmation', 'Confirmation'],
      ['pre_visit', 'Pre-visit'],
      ['appointment', 'Appointment'],
      ['post_visit', 'Post-visit'],
      ['treatment', 'Treatment'],
      ['recall', 'Recall'],
      ['reactivation', 'Reactivation'],
      ['review', 'Review'],
      ['ar', 'AR'],
    ]);
    // The stage of every seed, as the brief writes it; a key that is off the journey is on no stage.
    expect(Object.fromEntries(views.map((s) => [s.key, [...keysOf(views, s.key)].sort()]))).toEqual({
      confirmation: [],
      pre_visit: ['eligibility', 'prior_auth_ahcccs', 'va_authorization'],
      appointment: ['morning_huddle', 'no_show_followup'],
      post_visit: ['records_requests', 'unsigned_notes'],
      treatment: ['referrals', 'treatment_followup', 'treatment_list'],
      recall: ['recall'],
      reactivation: ['reactivation'],
      review: ['review_reply_approval', 'review_requests'],
      ar: ['ar_aging', 'balance_reminders'],
    });
    // Everything is off: nothing is covered, though most stages have workflows.
    expect(views.map((s) => s.covered)).toEqual([false, false, false, false, false, false, false, false, false]);
    expect(stage(views, 'pre_visit').workflows.every((w) => w.status === 'off')).toBe(true);

    // One on makes its own stage covered and no other.
    setStatus(db, 'eligibility', 'on');
    views = lifecycle(db, NOW);
    expect(views.map((s) => [s.key, s.covered])).toEqual([
      ['confirmation', false],
      ['pre_visit', true],
      ['appointment', false],
      ['post_visit', false],
      ['treatment', false],
      ['recall', false],
      ['reactivation', false],
      ['review', false],
      ['ar', false],
    ]);
    expect(stage(views, 'pre_visit').workflows.map((w) => [w.key, w.status])).toEqual([
      ['eligibility', 'on'],
      ['prior_auth_ahcccs', 'off'],
      ['va_authorization', 'off'],
    ]);

    // A copy takes its stage from its kind; an archived one never counts and is not listed.
    insertWorkflow(db, { key: 'no_show_2', name: 'No-show copy', description: 'A copy.', pattern: 'cadence', kind: 'no_show', status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    views = lifecycle(db, NOW);
    expect(stage(views, 'appointment').covered).toBe(true);
    expect(keysOf(views, 'appointment')).toContain('no_show_2');
    archiveWorkflow(db, 'no_show_2');
    views = lifecycle(db, NOW);
    expect(stage(views, 'appointment').covered).toBe(false);
    expect([...keysOf(views, 'appointment')].sort()).toEqual(['morning_huddle', 'no_show_followup']);

    // Off the journey: switched on, a null key and a lead's copy are on no stage; nor is a key nobody mapped.
    setStatus(db, 'speed_to_lead_followup', 'on');
    setStatus(db, 'content_approval', 'on');
    insertWorkflow(db, { key: 'speed_to_lead_2', name: 'Lead copy', description: 'A copy.', pattern: 'cadence', kind: 'speed_to_lead', status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    views = lifecycle(db, NOW);
    for (const key of ['speed_to_lead_followup', 'content_approval', 'speed_to_lead_2', 'weekly_summary', 'assistant_proposals']) {
      expect(views.flatMap((s) => s.workflows.map((w) => w.key)), key).not.toContain(key);
    }
    expect(views.filter((s) => s.covered).map((s) => s.key)).toEqual(['pre_visit']);
  });

  it('the workflows on a stage carry their pattern and the counts of the last seven days', () => {
    const db = open();
    seedAll(db);
    setStatus(db, 'recall', 'on');
    const recallId = (db.prepare("SELECT id FROM workflows WHERE key = 'recall'").pluck().get() as number);
    const ago = (days: number): string => new Date(NOW.getTime() - days * 86_400_000).toISOString();
    const run = (patient: string, f: { state: string; goal?: string; goal_at?: string }): number =>
      Number(
        db
          .prepare(
            `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, state, goal, goal_at, created_at, updated_at)
             VALUES (?, 'patient', ?, ?, 'due:x', ?, ?, ?, ?, ?, ?)`,
          )
          .run(recallId, patient, patient, TODAY, f.state, f.goal ?? null, f.goal_at ?? null, ago(20), ago(20)).lastInsertRowid,
      );
    const sent = (runId: number, step: string, at: string): void => {
      db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, 1, 1, 'message', 'sms', ?, 'sent', ?)").run(runId, step, `ref:${runId}:${step}`, at);
    };
    const a = run('pt_x1', { state: 'active' });
    const b = run('pt_x2', { state: 'exited', goal: 'booked', goal_at: ago(6) });
    const c = run('pt_x3', { state: 'exited', goal: 'booked', goal_at: ago(8) });
    sent(a, 's1', ago(1));
    sent(a, 's2', ago(6.5));
    sent(b, 's1', ago(6.5));
    sent(c, 's1', ago(7.5)); // just outside the seven days
    const w = stage(lifecycle(db, NOW), 'recall').workflows;
    expect(w).toEqual([{ key: 'recall', name: 'Recall', pattern: 'cadence', status: 'on', active: 1, sent_7d: 3, booked_7d: 1 }]);
    // An exception and a report have no runs of their own: their counts are 0.
    const pre = stage(lifecycle(db, NOW), 'pre_visit').workflows;
    expect(pre.map((x) => [x.key, x.pattern, x.active, x.sent_7d, x.booked_7d])).toEqual([
      ['eligibility', 'exception', 0, 0, 0],
      ['prior_auth_ahcccs', 'exception', 0, 0, 0],
      ['va_authorization', 'exception', 0, 0, 0],
    ]);
    expect(stage(lifecycle(db, NOW), 'treatment').workflows.find((x) => x.key === 'treatment_list')?.pattern).toBe('report');
  });

  it('every seeded workflow key has a stage', () => {
    for (const seed of WORKFLOW_SEEDS) {
      expect(Object.hasOwn(STAGE_OF_WORKFLOW, seed.key), seed.key).toBe(true);
      const s = STAGE_OF_WORKFLOW[seed.key];
      expect(s === null || (LIFECYCLE_STAGES as readonly string[]).includes(s as string), seed.key).toBe(true);
    }
    for (const kind of CADENCE_PRIORITY) {
      expect(Object.hasOwn(STAGE_OF_KIND, kind), kind).toBe(true);
    }
    expect(Object.keys(STAGE_OF_KIND).sort()).toEqual([...CADENCE_PRIORITY].sort());
  });
});

describe('GET /api/workflows/lifecycle', () => {
  let app: TestApp | undefined;
  afterEach(async () => {
    await app?.cleanup();
    app = undefined;
  });

  it('answers any signed-in user with the nine stages, and nobody else; a workflow named Lifecycle does not shadow it', async () => {
    restore = freezeClock(NOW_ISO);
    app = await buildTestApp();
    seedAll(app.db);
    insertWorkflow(app.db, { key: 'recall_2', name: 'Lifecycle', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const staff = seedAgent(app.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
    const get = async (cookie?: string) => app?.app.inject({ method: 'GET', url: '/api/workflows/lifecycle', headers: cookie ? { cookie } : {}, remoteAddress: '10.45.0.1' });
    expect((await get())?.statusCode).toBe(401);
    for (const cookie of [authCookie(app.app, app.db, { kind: 'owner' }), authCookie(app.app, app.db, { kind: 'staff', staff_id: staff.id, role: 'staff' })]) {
      const res = await get(cookie);
      expect(res?.statusCode).toBe(200);
      const body = JSON.parse(res?.body ?? '{}') as { stages: LifecycleStageView[]; demo: unknown };
      // FD-78 adds `demo`: null here, since nothing is flagged (surfaces.test.ts holds the counts)
      expect(Object.keys(body)).toEqual(['stages', 'demo']);
      expect(body.demo).toBeNull();
      expect(body.stages.map((s) => s.key)).toEqual([...LIFECYCLE_STAGES]);
      expect(body.stages.find((s) => s.key === 'recall')?.workflows.map((w) => w.key)).toEqual(['recall', 'recall_2']);
    }
  });
});
