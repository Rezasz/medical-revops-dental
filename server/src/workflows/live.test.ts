import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, testAudience, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings } from '../contracts.js';
import { addEvent, openOperationsItem, openPatientConversation, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { cadenceLive, goalsSince, openWorkflowTasks, resultsSince, runRow, workflowSummary } from './live.js';
import { archiveWorkflow, insertWorkflow } from './store.js';
import type { WorkflowRecord } from './types.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const TODAY = '2026-11-10';
const NOW = phx(TODAY, '10:00');
const ago = (days: number): string => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const ahead = (hours: number): string => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const TEXT = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

type RunFields = Partial<Record<'state' | 'next_step_id' | 'last_step_id' | 'next_due_at' | 'exit_reason' | 'goal' | 'goal_ref' | 'goal_at' | 'replied_at' | 'ended_at', string>>;

function run(db: TmpDb['db'], wf: number, patient: string, f: RunFields): number {
  const cols = Object.keys(f);
  return Number(
    db
      .prepare(
        `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, created_at, updated_at${cols.map((c) => `, ${c}`).join('')})
         VALUES (?, 'patient', ?, ?, 'due:${TODAY}', '${TODAY}', ?, ?${cols.map(() => ', ?').join('')})`,
      )
      .run(wf, patient, patient, ago(20), ago(20), ...Object.values(f)).lastInsertRowid,
  );
}

function stepRow(db: TmpDb['db'], runId: number, step: string, outcome: string, at: string, attempt = 1): void {
  db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, 1, ?, 'message', 'sms', ?, ?, ?)").run(
    runId,
    step,
    attempt,
    `wf:${runId}:${step}:${attempt}`,
    outcome,
    at,
  );
}

describe('live counts', () => {
  it('counts by step, exits, goals and open tasks; the summary and the open tasks by team', () => {
    setClockForTests(() => NOW.getTime());
    tmp = tmpDb();
    const db = tmp.db;
    createTeam(db, { key: 'front_office', name: 'Front office' });
    const settings: CadenceSettings = testCadence({
      steps: [
        { id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: TEXT },
        { id: 's2', timing: { day: 7 }, kind: 'message', channel: 'sms', template: TEXT },
        { id: 's3', timing: { day: 14 }, kind: 'task', team_key: 'front_office', title: 'Call about the recall' },
      ],
      on_exhausted: { team_key: 'front_office', title: 'Recall not booked' },
    });
    const wf = insertWorkflow(db, { key: 'wf_live', name: 'Live recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' }) as WorkflowRecord<CadenceSettings>;
    const gone = insertWorkflow(db, { key: 'wf_gone', name: 'Gone', description: '', pattern: 'cadence', kind: 'review', status: 'off', seeded: false, banner: null }, settings, { kind: 'system' });

    run(db, wf.id, 'p_a', { state: 'active', next_step_id: 's1', next_due_at: ahead(1) });
    const b = run(db, wf.id, 'p_b', { state: 'active', next_step_id: 's2', last_step_id: 's1', next_due_at: ahead(72) });
    stepRow(db, b, 's1', 'sent', ago(2));
    stepRow(db, b, 's2', 'deferred', ago(0.1));
    run(db, wf.id, 'p_c', { state: 'exited', exit_reason: 'replied', last_step_id: 's1', replied_at: ago(2), ended_at: ago(2) });
    run(db, wf.id, 'p_d', { state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'apt_live_1', goal_at: ago(1), ended_at: ago(1), last_step_id: 's1' });
    run(db, wf.id, 'p_e', { state: 'completed', exit_reason: 'exhausted', last_step_id: 's3', ended_at: ago(1) });
    run(db, wf.id, 'p_f', { state: 'exited', exit_reason: 'not_eligible', ended_at: ago(40) });
    // The booking the assistant made for p_d's goal.
    const thread = openPatientConversation(db, { channel: 'sms', address: '+16025550181', patient_id: 'p_d' }, { kind: 'system' }).conversation;
    addEvent(db, thread.id, 'visit_booked', { appointment_id: 'apt_live_1', rescheduled: false, via: 'wf:wf_live' }, { kind: 'assistant' });
    // One open task item, one resolved, and another workflow's.
    const actor = { kind: 'workflow', key: 'wf_live' } as const;
    openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:9:s3', title: 'Call about the recall', payload: { workflow: 'wf_live', run: 9 }, team_key: 'front_office' }, actor);
    const done = openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:8:s3', title: 'Call about the recall', payload: { workflow: 'wf_live', run: 8 }, team_key: 'front_office' }, actor);
    updateConversation(db, done.conversation.id, { status: 'resolved' }, actor);
    openOperationsItem(db, { ops_type: 'workflow_task', ops_ref: 'wf:7:s3', title: 'Ask for a review', payload: { workflow: 'wf_gone', run: 7 }, team_key: 'front_office' }, { kind: 'workflow', key: 'wf_gone' });
    // The audience: one eligible, one inactive.
    addCrmPatient(db, { id: 'p_g', phone: '+16025550182', recall_due: TODAY });
    addCrmPatient(db, { id: 'p_h', phone: '+16025550183', recall_due: TODAY, status: 'inactive' });

    const live = cadenceLive(db, wf, NOW, [testAudience()]);
    expect(live.at).toBe(NOW.toISOString());
    expect(live.audience).toEqual({ eligible: 1, excluded: { opted_out: 0, no_address: 0, assistant_off: 0, inactive: 1, in_other_run: 0 } });
    expect(live.steps).toEqual([
      { step_id: 's1', waiting: 1, due_today: 1, sent_30d: 1, replied_30d: 1, deferred: 0 },
      { step_id: 's2', waiting: 1, due_today: 0, sent_30d: 0, replied_30d: 0, deferred: 1 },
      { step_id: 's3', waiting: 0, due_today: 0, sent_30d: 0, replied_30d: 0, deferred: 0 },
    ]);
    expect(live.in_conversation).toBe(1);
    expect(live.staff_open).toBe(1);
    expect(live.goals_30d).toBe(1);
    expect(live.by_assistant_30d).toBe(1);
    expect(live.exits_30d).toEqual({ booked: 1, exhausted: 1, replied: 1 });
    expect(live.completed_30d).toBe(1);

    archiveWorkflow(db, gone.key);
    expect(workflowSummary(db, new Date(NOW.getTime() - 7 * 86_400_000))).toEqual([
      { key: 'wf_live', name: 'Live recall', kind: 'recall', sent: 1, replied: 1, booked: 1, by_assistant: 1 },
    ]);
    expect(workflowSummary(db, new Date(NOW.getTime() - 3_600_000))).toEqual([
      { key: 'wf_live', name: 'Live recall', kind: 'recall', sent: 0, replied: 0, booked: 0, by_assistant: 0 },
    ]);
    expect(openWorkflowTasks(db)).toEqual([{ team_key: 'front_office', count: 2 }]);
  });
});

describe('goals reached', () => {
  it('goalsSince counts every goal reached in the window, whatever the goal; resultsSince.booked stays the booked ones', () => {
    setClockForTests(() => NOW.getTime());
    tmp = tmpDb();
    const db = tmp.db;
    const wf = insertWorkflow(db, { key: 'wf_goals', name: 'Goals', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const other = insertWorkflow(db, { key: 'wf_else', name: 'Else', description: '', pattern: 'cadence', kind: 'review', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    run(db, wf.id, 'p_1', { state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'a1', goal_at: ago(1), ended_at: ago(1) });
    run(db, wf.id, 'p_2', { state: 'exited', exit_reason: 'paid', goal: 'paid', goal_ref: 'a2', goal_at: ago(3), ended_at: ago(3) });
    run(db, wf.id, 'p_3', { state: 'exited', exit_reason: 'review_left', goal: 'review_left', goal_ref: 'a3', goal_at: ago(6.9), ended_at: ago(6.9) });
    run(db, wf.id, 'p_4', { state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'a4', goal_at: ago(8), ended_at: ago(8) });
    run(db, wf.id, 'p_5', { state: 'active', next_step_id: 's1', next_due_at: ahead(1) });
    run(db, other.id, 'p_6', { state: 'exited', exit_reason: 'paid', goal: 'paid', goal_ref: 'a6', goal_at: ago(1), ended_at: ago(1) });
    const since = new Date(NOW.getTime() - 7 * 86_400_000);
    expect(goalsSince(db, wf.id, since)).toBe(3);
    expect(goalsSince(db, other.id, since)).toBe(1);
    const r = resultsSince(db, wf.id, since);
    expect([r.booked, 'goals' in r]).toEqual([1, false]);
  });
});

describe('a run row', () => {
  it('carries ended_at from the run, null while it has not ended', () => {
    setClockForTests(() => NOW.getTime());
    tmp = tmpDb();
    const db = tmp.db;
    const wf = insertWorkflow(db, { key: 'wf_row', name: 'Row', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const active = run(db, wf.id, 'p_r1', { state: 'active', next_step_id: 's1', next_due_at: ahead(1) });
    const done = run(db, wf.id, 'p_r2', { state: 'exited', exit_reason: 'opted_out', last_step_id: 's1', ended_at: ago(2) });
    const raw = (id: number) => db.prepare('SELECT r.*, w.key AS workflow_key FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?').get(id) as Parameters<typeof runRow>[1];
    expect(runRow(db, raw(active), testCadence()).ended_at).toBeNull();
    expect(runRow(db, raw(done), testCadence()).ended_at).toBe(ago(2));
  });

  it("an active run whose next step is a call reads 'Call (a text if no answer)'", () => {
    setClockForTests(() => NOW.getTime());
    tmp = tmpDb();
    const db = tmp.db;
    const settings = testCadence({
      steps: [{ id: 's1', timing: { day: 0, at: '10:00' }, kind: 'call', fallback: { template: TEXT } }],
    });
    const wf = insertWorkflow(db, { key: 'wf_call', name: 'Call', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, settings, { kind: 'system' });
    const active = run(db, wf.id, 'p_c1', { state: 'active', next_step_id: 's1', next_due_at: ahead(1) });
    const paused = run(db, wf.id, 'p_c2', { state: 'paused', next_step_id: 's1', next_due_at: ahead(1) });
    const raw = (id: number) => db.prepare('SELECT r.*, w.key AS workflow_key FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?').get(id) as Parameters<typeof runRow>[1];
    expect(runRow(db, raw(active), settings).next_action).toBe('Call (a text if no answer)');
    expect(runRow(db, raw(paused), settings).next_action).toBe('Paused');
  });
});
