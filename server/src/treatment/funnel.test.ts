import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Db } from '../db/core.js';
import { addDays } from '../lib/time.js';
import { startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';
import { treatmentFunnel } from './funnel.js';

// Tuesday 2026-11-10 10:00 in Phoenix.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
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

type Status = 'proposed' | 'scheduled' | 'completed' | 'declined';
type Priority = 'A' | 'B' | 'C';
const items = (...list: [Priority, Status][]): string =>
  JSON.stringify(list.map(([priority, status], i) => ({ id: `ti_${i}`, cdt_code: 'D2740', description: 'Crown', tooth: '8', priority, fee_cents: 100000, status })));

interface Rig {
  db: Db;
  wfId: number;
  recallWfId: number;
}

function rig(clock = NOW_ISO): Rig {
  restore = freezeClock(clock);
  t = tmpDb();
  const db = t.db;
  const wf = insertWorkflow(db, { key: 'treatment_followup', name: 'T', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null }, testCadence({ audience: { key: 'treatment_unscheduled', params: {} } }), { kind: 'system' });
  const other = insertWorkflow(db, { key: 'recall', name: 'R', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: true, banner: null }, testCadence(), { kind: 'system' });
  return { db, wfId: wf.id, recallWfId: other.id };
}

let phone = 10;
/** An invented patient with a plan in the mirror. */
function plan(r: Rig, id: string, list: [Priority, Status][], created: string, status = 'open'): void {
  phone += 1;
  addCrmPatient(r.db, { id: `pt_${id}`, phone: `+160255504${phone}` });
  r.db.prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, `pt_${id}`, created, status, items(...list), NOW_ISO);
}

let stepSeq = 0;
/** A run on the plan; `ref` is the audience_ref (a run that reached its goal carries `#<id>` after the plan). */
function run(r: Rig, id: string, o: { sent?: boolean; replied?: boolean; goal?: boolean; exhausted?: boolean; ref?: string; wf?: number } = {}): number {
  const runId = startRun(
    r.db,
    o.wf ?? r.wfId,
    'patient',
    { subject_id: `pt_${id}`, patient_id: `pt_${id}`, conversation_id: null, audience_ref: o.ref ?? `plan:${id}`, anchor: day(-10), rank: 0, first_name: 'Quill', language: 'en' },
    { step_id: 's1', due_at: NOW, passed_offset: null },
    NOW,
  ) as number;
  if (o.sent) {
    stepSeq += 1;
    r.db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, 's1', 1, 1, 'message', 'sms', ?, 'sent', ?)").run(runId, `wf:${runId}:s1:${stepSeq}`, NOW_ISO);
  }
  if (o.replied) r.db.prepare('UPDATE workflow_runs SET replied_at = ? WHERE id = ?').run(NOW_ISO, runId);
  if (o.goal) r.db.prepare("UPDATE workflow_runs SET goal = 'treatment_scheduled', goal_ref = ?, state = 'exited', exit_reason = 'treatment_scheduled' WHERE id = ?").run(id, runId);
  if (o.exhausted) r.db.prepare("UPDATE workflow_runs SET state = 'completed', exit_reason = 'exhausted' WHERE id = ?").run(runId);
  return runId;
}

let reasonAt = 0;
function reason(r: Rig, id: string, what: string, at?: string): void {
  reasonAt += 1;
  r.db
    .prepare("INSERT INTO treatment_reasons (patient_id, plan_id, reason, source, actor_kind, at) VALUES (?, ?, ?, 'staff', 'staff', ?)")
    .run(`pt_${id}`, id, what, at ?? `2026-11-0${Math.min(reasonAt, 9)}T17:00:00.000Z`);
}

const counts = (f: ReturnType<typeof treatmentFunnel>): Record<string, number> => Object.fromEntries(f.stages.map((s) => [s.key, s.count]));

describe('the acceptance funnel', () => {
  it('each plan counts once per stage, filtered by priority and window', () => {
    const r = rig();
    // 1: everything. Two runs on one plan (the one that reached its goal carries `#id`), two reasons, scheduled by the goal.
    plan(r, 'tp1', [['A', 'scheduled'], ['B', 'proposed']], day(-10));
    run(r, 'tp1', { sent: true, replied: true, goal: true, ref: 'plan:tp1#9' });
    run(r, 'tp1', { sent: true, replied: true });
    reason(r, 'tp1', 'cost');
    reason(r, 'tp1', 'timing');
    // 2: contacted, one reason, still proposed.
    plan(r, 'tp2', [['B', 'proposed']], day(-20));
    run(r, 'tp2', { sent: true });
    reason(r, 'tp2', 'cost');
    // 3: presented, never contacted.
    plan(r, 'tp3', [['A', 'proposed']], day(-30));
    // 4: a C plan with a completed item (scheduled and completed, though no run credited it); contacted, replied, no reason.
    plan(r, 'tp4', [['C', 'completed']], day(-5));
    run(r, 'tp4', { sent: true, replied: true });
    // 5: outside 90 days, inside 180.
    plan(r, 'tp5', [['A', 'proposed']], day(-100));
    run(r, 'tp5', { sent: true, exhausted: true });
    // 6: a run that ended exhausted with no reason: no response.
    plan(r, 'tp6', [['A', 'proposed']], day(-60));
    run(r, 'tp6', { sent: true, exhausted: true });
    // 7: exhausted, but a reason was recorded: the reason counts, not no response.
    plan(r, 'tp7', [['B', 'proposed']], day(-15));
    run(r, 'tp7', { sent: true, exhausted: true });
    reason(r, 'tp7', 'spouse');
    // 8: scheduled by an item alone (no run), a closed plan: still presented.
    plan(r, 'tp8', [['B', 'scheduled']], day(-12), 'closed');
    // 9: a run that was queued but sent nothing, and a run of another workflow on the same ref (not a treatment run).
    plan(r, 'tp9', [['A', 'proposed']], day(-3));
    run(r, 'tp9', {});
    plan(r, 'tp10', [['A', 'proposed']], day(-4));
    run(r, 'tp10', { sent: true, replied: true, wf: r.recallWfId });
    // A reason row of a plan outside the window never counts.
    reason(r, 'tp5', 'fear');

    const all = treatmentFunnel(r.db, NOW, { days: 90, priority: null });
    expect(all).toMatchObject({ days: 90, priority: null });
    expect(all.stages.map((s) => s.key)).toEqual(['presented', 'contacted', 'replied', 'reason', 'scheduled', 'completed']);
    // Plans in the window: 1, 2, 3, 4, 6, 7, 8, 9, 10 (nine); contacted: 1, 2, 4, 6, 7; replied: 1, 4; reason: 1, 2, 7;
    // scheduled: 1 (goal and item), 4, 8; completed: 4.
    expect(counts(all)).toEqual({ presented: 9, contacted: 5, replied: 2, reason: 3, scheduled: 3, completed: 1 });
    // The latest reason of each plan: tp1 timing (not cost), tp2 cost, tp7 spouse; tp6 had none and ran out.
    expect(all.reasons).toEqual({ timing: 1, cost: 1, spouse: 1, no_response: 1 });

    // The window: 180 days brings tp5 in, with its run that ended with no reason (and its reason row, fear, which is its own).
    const wide = treatmentFunnel(r.db, NOW, { days: 180, priority: null });
    expect(counts(wide)).toEqual({ presented: 10, contacted: 6, replied: 2, reason: 4, scheduled: 3, completed: 1 });
    expect(wide.reasons).toEqual({ timing: 1, cost: 1, spouse: 1, fear: 1, no_response: 1 });
    // 30 days: tp1 (10), tp2 (20), tp4 (5), tp8, tp9, tp10, tp3 (30 days exactly) are in; tp7 (15) too.
    expect(counts(treatmentFunnel(r.db, NOW, { days: 30, priority: null }))).toEqual({ presented: 8, contacted: 4, replied: 2, reason: 3, scheduled: 3, completed: 1 });

    // Priority: a plan's best item. A: 1 (A, B), 3, 6, 9, 10. B: 2, 7, 8. C: 4.
    expect(counts(treatmentFunnel(r.db, NOW, { days: 90, priority: 'A' }))).toEqual({ presented: 5, contacted: 2, replied: 1, reason: 1, scheduled: 1, completed: 0 });
    const b = treatmentFunnel(r.db, NOW, { days: 90, priority: 'B' });
    expect(b.priority).toBe('B');
    expect(counts(b)).toEqual({ presented: 3, contacted: 2, replied: 0, reason: 2, scheduled: 1, completed: 0 });
    expect(b.reasons).toEqual({ cost: 1, spouse: 1 });
    expect(counts(treatmentFunnel(r.db, NOW, { days: 90, priority: 'C' }))).toEqual({ presented: 1, contacted: 1, replied: 1, reason: 0, scheduled: 1, completed: 1 });
  });

  it('a plan with two reasons, or two runs, counts once in every stage', () => {
    const r = rig();
    plan(r, 'tp_x', [['A', 'completed']], day(-2));
    run(r, 'tp_x', { sent: true, replied: true, goal: true, ref: 'plan:tp_x#1' });
    run(r, 'tp_x', { sent: true, replied: true, ref: 'plan:tp_x#2' });
    run(r, 'tp_x', { sent: true, replied: true });
    for (const what of ['cost', 'fear', 'timing', 'insurance']) reason(r, 'tp_x', what);
    const f = treatmentFunnel(r.db, NOW, { days: 30, priority: null });
    expect(counts(f)).toEqual({ presented: 1, contacted: 1, replied: 1, reason: 1, scheduled: 1, completed: 1 });
    expect(f.reasons).toEqual({ insurance: 1 });
  });

  it('an empty funnel is zeros, and the practice date, not the server date, bounds the window', () => {
    const r = rig('2026-11-10T03:00:00.000Z'); // 20:00 on the 9th in Phoenix
    const none = treatmentFunnel(r.db, new Date('2026-11-10T03:00:00.000Z'), { days: 90, priority: null });
    expect(counts(none)).toEqual({ presented: 0, contacted: 0, replied: 0, reason: 0, scheduled: 0, completed: 0 });
    expect(none.reasons).toEqual({});
    // 90 days before the practice's 9th is 2026-08-11; before the server's 10th it would be the 12th.
    plan(r, 'tp_edge', [['A', 'proposed']], '2026-08-11');
    plan(r, 'tp_out', [['A', 'proposed']], '2026-08-10');
    plan(r, 'tp_late', [['B', 'proposed']], '2026-11-10'); // tomorrow in Phoenix: not created yet
    const at = new Date('2026-11-10T03:00:00.000Z');
    expect(counts(treatmentFunnel(r.db, at, { days: 90, priority: 'A' })).presented).toBe(1);
    expect(counts(treatmentFunnel(r.db, at, { days: 90, priority: 'B' })).presented).toBe(0);
    expect(counts(treatmentFunnel(r.db, at, { days: 90, priority: null })).presented).toBe(1);
  });

  it('is one pass of SQL with bound parameters: a hostile priority is a value, never SQL', () => {
    const r = rig();
    plan(r, 'tp_q', [['A', 'proposed']], day(-2));
    const f = treatmentFunnel(r.db, NOW, { days: 90, priority: "A' OR '1'='1" as 'A' });
    expect(counts(f).presented).toBe(0);
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_treatment_plans').pluck().get()).toBe(1);
  });
});
