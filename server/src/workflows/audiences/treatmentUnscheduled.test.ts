import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, testCadence, tmpDb, type TmpDb } from '../../../test/helpers.js';
import type { Db } from '../../db/index.js';
import { addDays } from '../../lib/time.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { RunRecord, WorkflowRecord } from '../types.js';
import { treatmentUnscheduled } from './treatmentUnscheduled.js';
import type { CadenceSettings } from '../../contracts.js';

// Tuesday 2026-11-10 10:00 in Phoenix; the practice date is the 10th.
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

function open(): Db {
  restore = freezeClock(NOW_ISO);
  t = tmpDb();
  return t.db;
}

type Status = 'proposed' | 'scheduled' | 'completed' | 'declined';
type Priority = 'A' | 'B' | 'C';
const items = (...list: [Priority, Status][]): string =>
  JSON.stringify(list.map(([priority, status], i) => ({ id: `ti_${i}`, cdt_code: 'D2740', description: 'Crown', tooth: '8', priority, fee_cents: 100000, status })));

let phone = 10;
/** An invented active patient with one plan written straight into the mirror (`plan_<patient>` unless `id` is given). */
function plan(db: Db, patient: string, list: [Priority, Status][], o: { created?: string; status?: string; id?: string; language?: 'en' | 'es'; inactive?: boolean; first?: string } = {}): string {
  if (db.prepare('SELECT 1 FROM crm_patients WHERE id = ?').get(patient) === undefined) {
    phone += 1;
    addCrmPatient(db, { id: patient, first_name: o.first ?? 'Quill', phone: `+160255503${phone}`, preferred_language: o.language ?? 'en', status: o.inactive ? 'inactive' : 'active' });
  }
  const id = o.id ?? `plan_${patient}`;
  db.prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, patient, o.created ?? day(-10), o.status ?? 'open', items(...list), NOW_ISO);
  return id;
}

const members = (db: Db, params: Record<string, unknown> = {}, at = NOW) => treatmentUnscheduled.members(db, treatmentUnscheduled.parse(params), at);
const ids = (db: Db, params: Record<string, unknown> = {}, at = NOW): string[] => members(db, params, at).map((m) => m.subject_id).sort();

function runOf(patient: string, planId: string, createdAt = NOW_ISO): RunRecord {
  return {
    id: 1,
    workflow_id: 1,
    workflow_key: 'treatment_followup',
    subject_kind: 'patient',
    subject_id: patient,
    patient_id: patient,
    conversation_id: null,
    audience_ref: `plan:${planId}`,
    anchor: day(-10),
    state: 'active',
    created_at: createdAt,
    last_sent_at: null,
    ended_at: null,
  };
}

const settings = (params: Record<string, number | string | string[]> = {}): CadenceSettings => testCadence({ audience: { key: 'treatment_unscheduled', params }, exit_on: ['treatment_scheduled'] });

describe('the treatment_unscheduled audience', () => {
  it('open plans with proposed items of the chosen priorities, within the window, A first', () => {
    const db = open();
    plan(db, 'p_a', [['A', 'proposed']]);
    plan(db, 'p_b', [['B', 'proposed']]);
    plan(db, 'p_c', [['C', 'proposed']]);
    // The plan's best proposed priority ranks it: A declined leaves B; A and C still proposed is A.
    plan(db, 'p_a_declined', [['A', 'declined'], ['B', 'proposed']]);
    plan(db, 'p_a_done', [['A', 'completed'], ['C', 'proposed']]);
    plan(db, 'p_ac', [['C', 'proposed'], ['A', 'proposed']]);
    // Nothing to schedule, a closed plan, an inactive patient: not members.
    plan(db, 'p_all_done', [['A', 'completed'], ['B', 'scheduled']]);
    plan(db, 'p_declined', [['A', 'declined']]);
    plan(db, 'p_closed', [['A', 'proposed']], { status: 'closed' });
    plan(db, 'p_inactive', [['A', 'proposed']], { inactive: true });
    // The window: 365 days by default, both edges.
    plan(db, 'p_w_365', [['A', 'proposed']], { created: day(-365) });
    plan(db, 'p_w_366', [['A', 'proposed']], { created: day(-366) });
    plan(db, 'p_w_today', [['A', 'proposed']], { created: TODAY });
    plan(db, 'p_w_future', [['A', 'proposed']], { created: day(1) });

    const got = members(db);
    // Default priorities A and B: a plan whose only proposed items are C is out, and so is everything above that is not a member.
    expect(got.map((m) => m.subject_id).sort()).toEqual(['p_a', 'p_a_declined', 'p_ac', 'p_b', 'p_w_365', 'p_w_today'].sort());
    // A first: the rank is 0, 1, 2 by the best proposed priority, and the list comes back in that order.
    expect(Object.fromEntries(got.map((m) => [m.subject_id, m.rank]))).toEqual({ p_a: 0, p_ac: 0, p_w_365: 0, p_w_today: 0, p_b: 1, p_a_declined: 1 });
    expect(got.map((m) => m.rank)).toEqual([...got.map((m) => m.rank)].sort((a, b) => a - b));

    // Each param moves its own edge.
    expect(ids(db, { priorities: ['A'] })).toEqual(['p_a', 'p_ac', 'p_w_365', 'p_w_today'].sort());
    expect(ids(db, { priorities: ['C'] })).toEqual(['p_a_done', 'p_ac', 'p_c'].sort());
    expect(ids(db, { priorities: ['A', 'B', 'C'] })).toEqual(['p_a', 'p_a_declined', 'p_a_done', 'p_ac', 'p_b', 'p_c', 'p_w_365', 'p_w_today'].sort());
    expect(ids(db, { presented_within_days: 7 })).toEqual(['p_w_today']);
    expect(ids(db, { presented_within_days: 10 })).toEqual(['p_a', 'p_a_declined', 'p_ac', 'p_b', 'p_w_today'].sort());
    expect(ids(db, { presented_within_days: 9 })).toEqual(['p_w_today']);
    expect(ids(db, { presented_within_days: 366 })).toEqual(['p_a', 'p_a_declined', 'p_ac', 'p_b', 'p_w_365', 'p_w_366', 'p_w_today'].sort());
  });

  it('a patient with two plans is one member: the best rank, then the newest', () => {
    const db = open();
    plan(db, 'p_two', [['B', 'proposed']], { id: 'plan_two_b', created: day(-3) });
    plan(db, 'p_two', [['A', 'proposed']], { id: 'plan_two_a_old', created: day(-30) });
    plan(db, 'p_two', [['A', 'proposed']], { id: 'plan_two_a_new', created: day(-20) });
    plan(db, 'p_three', [['B', 'proposed']], { id: 'plan_three_old', created: day(-9) });
    plan(db, 'p_three', [['B', 'proposed']], { id: 'plan_three_new', created: day(-2) });
    expect(members(db).map((m) => [m.subject_id, m.audience_ref, m.anchor, m.rank]).sort()).toEqual([
      ['p_three', 'plan:plan_three_new', day(-2), 1],
      ['p_two', 'plan:plan_two_a_new', day(-20), 0],
    ]);
  });

  it('a member carries its plan, its anchor and the mirror\'s name and language', () => {
    const db = open();
    plan(db, 'p_es', [['A', 'proposed']], { language: 'es', first: 'Quill', created: day(-4) });
    expect(members(db)).toEqual([{ subject_id: 'p_es', patient_id: 'p_es', conversation_id: null, audience_ref: 'plan:plan_p_es', anchor: day(-4), rank: 0, first_name: 'Quill', language: 'es' }]);
    expect(treatmentUnscheduled).toMatchObject({ key: 'treatment_unscheduled', kind: 'treatment', subject: 'patient', anchor: 'date', goal: 'treatment_scheduled', reply_scenario: 'treatment_followup' });
  });

  it('the practice date, not the server date, says what today is', () => {
    const db = open();
    // 2026-11-10 03:00 UTC is 20:00 on the 9th in Phoenix: the window starts 365 days before the 9th.
    const late = new Date('2026-11-10T03:00:00.000Z');
    plan(db, 'p_edge', [['A', 'proposed']], { created: '2025-11-09' });
    plan(db, 'p_out', [['A', 'proposed']], { created: '2025-11-08' });
    plan(db, 'p_today', [['A', 'proposed']], { created: '2026-11-09' });
    plan(db, 'p_tomorrow', [['A', 'proposed']], { created: '2026-11-10' });
    expect(ids(db, {}, late)).toEqual(['p_edge', 'p_today']);
  });

  it('params outside their ranges are refused', () => {
    expect(treatmentUnscheduled.parse({})).toEqual({ priorities: ['A', 'B'], presented_within_days: 365 });
    expect(treatmentUnscheduled.parse({ priorities: ['C'], presented_within_days: 7 })).toEqual({ priorities: ['C'], presented_within_days: 7 });
    expect(treatmentUnscheduled.parse({ presented_within_days: 730 })).toMatchObject({ presented_within_days: 730 });
    for (const bad of [{ presented_within_days: 6 }, { presented_within_days: 731 }, { presented_within_days: 7.5 }, { presented_within_days: '30' }, { priorities: [] }, { priorities: ['D'] }, { priorities: 'A' }, { priorities: ['A', 'A', 'A', 'A'] }, { days: 30 }]) {
      expect(() => treatmentUnscheduled.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(treatmentUnscheduled.params).toEqual([
      { name: 'priorities', label: 'Priority', type: 'multi', options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }], default: ['A', 'B'] },
      { name: 'presented_within_days', label: 'Presented within', type: 'int', min: 7, max: 730, unit: 'days', default: 365 },
    ]);
  });

  it('it stays a member while the plan is open with a chosen proposed item, whatever the window', () => {
    const db = open();
    const still = (patient: string, planId: string, params: Record<string, unknown> = {}): boolean => treatmentUnscheduled.stillMatches(db, treatmentUnscheduled.parse(params), runOf(patient, planId), NOW);
    plan(db, 'p_live', [['A', 'proposed']], { created: day(-500) });
    expect(still('p_live', 'plan_p_live')).toBe(true);
    // The item was scheduled, declined, or is not of a chosen priority any more.
    plan(db, 'p_sched', [['A', 'scheduled'], ['C', 'proposed']]);
    expect(still('p_sched', 'plan_p_sched')).toBe(false);
    expect(still('p_sched', 'plan_p_sched', { priorities: ['C'] })).toBe(true);
    plan(db, 'p_closed', [['A', 'proposed']], { status: 'closed' });
    expect(still('p_closed', 'plan_p_closed')).toBe(false);
    // An inactive patient, a plan that is gone and another patient's plan are not matched either.
    plan(db, 'p_gone', [['A', 'proposed']]);
    db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = 'p_gone'").run();
    expect(still('p_gone', 'plan_p_gone')).toBe(false);
    expect(still('p_live', 'plan_nope')).toBe(false);
    expect(still('p_live', 'plan_p_sched')).toBe(false);
    // The practice date does not matter to a plan already in a run: the same answer at a far date.
    expect(treatmentUnscheduled.stillMatches(db, treatmentUnscheduled.parse({}), runOf('p_live', 'plan_p_live'), new Date('2027-12-19T17:00:00.000Z'))).toBe(true);
  });

  it('the goal when no chosen proposed item is left and one is scheduled or completed', () => {
    const db = open();
    const wf = insertWorkflow(db, { key: 'treatment_followup', name: 'T', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null }, settings(), { kind: 'system' });
    const goal = (patient: string, planId: string, at: Date = NOW): { ref: string; at: string } | null => treatmentUnscheduled.goalMet(db, { ...runOf(patient, planId), workflow_id: wf.id }, at);

    plan(db, 'p_g1', [['A', 'scheduled'], ['B', 'proposed']]);
    // A chosen item is still proposed: not the goal, however much else is booked.
    expect(goal('p_g1', 'plan_p_g1')).toBeNull();
    plan(db, 'p_g2', [['A', 'proposed']]);
    expect(goal('p_g2', 'plan_p_g2')).toBeNull();
    // Nothing is proposed, but nothing was scheduled either: declined is not a goal.
    plan(db, 'p_g3', [['A', 'declined'], ['B', 'declined']]);
    expect(goal('p_g3', 'plan_p_g3')).toBeNull();
    // Scheduled, or completed, with no chosen item left: the goal, at the instant the check saw it.
    plan(db, 'p_g4', [['A', 'scheduled'], ['B', 'declined']]);
    expect(goal('p_g4', 'plan_p_g4')).toEqual({ ref: 'plan_p_g4', at: NOW_ISO });
    plan(db, 'p_g5', [['A', 'completed']]);
    const later = new Date('2026-11-12T18:30:00.000Z');
    expect(goal('p_g5', 'plan_p_g5', later)).toEqual({ ref: 'plan_p_g5', at: later.toISOString() });
    // A C item still proposed is not a chosen one, with the default A and B.
    plan(db, 'p_g6', [['A', 'scheduled'], ['C', 'proposed']]);
    expect(goal('p_g6', 'plan_p_g6')).toEqual({ ref: 'plan_p_g6', at: NOW_ISO });
    // A plan that is gone has no goal.
    expect(goal('p_g6', 'plan_nope')).toBeNull();

    // The chosen priorities are the workflow's own params: with C chosen, the same plan has an item left.
    const only = insertWorkflow(db, { key: 'treatment_c', name: 'T', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: false, banner: null }, settings({ priorities: ['C'] }), { kind: 'system' });
    expect(treatmentUnscheduled.goalMet(db, { ...runOf('p_g6', 'plan_p_g6'), workflow_id: only.id }, NOW)).toBeNull();
    plan(db, 'p_g7', [['A', 'proposed'], ['C', 'completed']]);
    expect(treatmentUnscheduled.goalMet(db, { ...runOf('p_g7', 'plan_p_g7'), workflow_id: only.id }, NOW)).toEqual({ ref: 'plan_p_g7', at: NOW_ISO });
  });

  it('the engine enrols the best plans first, ends a run on its goal, and a scheduled plan leaves the audience', () => {
    const db = open();
    plan(db, 'p_b', [['B', 'proposed']], { created: day(-1) });
    plan(db, 'p_a', [['A', 'proposed']], { created: day(-1) });
    const inserted = insertWorkflow(db, { key: 'treatment_followup', name: 'T', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: false, banner: null }, settings(), { kind: 'system' });
    const wf: WorkflowRecord<CadenceSettings> = { ...inserted, settings: settings() };
    const eligible = enrolment(db, wf, treatmentUnscheduled, NOW).eligible;
    // A before B, though b's id sorts first.
    expect(eligible.map((e) => e.member.subject_id)).toEqual(['p_a', 'p_b']);
    const runIds = eligible.map((e) => startRun(db, wf.id, 'patient', e.member, e.start, NOW)).filter((n): n is number => n !== null);
    expect(runIds).toHaveLength(2);
    const [first] = runIds;

    // Dentrix schedules the plan's item: the goal is met and the run ends with it.
    db.prepare("UPDATE crm_treatment_plans SET items = ? WHERE id = 'plan_p_a'").run(items(['A', 'scheduled']));
    expect(checkRunExits(db, wf, treatmentUnscheduled, first as number, NOW)).toBe('exited');
    expect(getRun(db, first as number)).toMatchObject({ state: 'exited', exit_reason: 'treatment_scheduled', goal: 'treatment_scheduled', goal_ref: 'plan_p_a', goal_at: NOW_ISO });
    // The plan has nothing proposed any more: no longer a member.
    expect(ids(db)).toEqual(['p_b']);
  });
});
