import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, testCadence, tmpDb, type TmpDb } from '../../../test/helpers.js';
import type { CadenceSettings } from '../../contracts.js';
import type { Db } from '../../db/index.js';
import { addDays } from '../../lib/time.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { RunRecord, WorkflowRecord } from '../types.js';
import { HYGIENE_TYPES, recallDue } from './recallDue.js';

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

let seq = 0;
/** An appointment written straight into the mirror. `updated` is Dentrix's own timestamp. */
function appt(
  db: Db,
  patient: string,
  o: { date: string; type?: string; status?: string; updated?: string; booked_by?: 'staff' | 'assistant' | 'online'; id?: string },
): string {
  seq += 1;
  const id = o.id ?? `a_${seq}`;
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'pr_test', ?, '09:00', '10:00', ?, '[]', ?, ?, ?, ?)`,
  ).run(id, patient, o.date, o.type ?? 'prophy', o.status ?? 'scheduled', o.booked_by ?? 'staff', o.updated ?? '2026-10-01T00:00:00.000Z', NOW_ISO);
  return id;
}

const ids = (db: Db, params: Record<string, unknown> = {}): string[] =>
  recallDue
    .members(db, recallDue.parse(params), NOW)
    .map((m) => m.subject_id)
    .sort();

function runOf(patient: string, due: string, createdAt = NOW_ISO): RunRecord {
  return {
    id: 1,
    workflow_id: 1,
    workflow_key: 'recall',
    subject_kind: 'patient',
    subject_id: patient,
    patient_id: patient,
    conversation_id: null,
    audience_ref: `recall:${due}`,
    anchor: due,
    state: 'active',
    created_at: createdAt,
    last_sent_at: null,
    ended_at: null,
  };
}

const settings = (): CadenceSettings => testCadence({ audience: { key: 'recall_due', params: {} } });

describe('the recall_due audience', () => {
  it('members are active patients due from 30 days ahead to 365 days overdue with no future hygiene visit', () => {
    const db = open();
    const due = (id: string, date: string | null, over: Partial<Parameters<typeof addCrmPatient>[1]> = {}): void =>
      addCrmPatient(db, { id, phone: '+16025550101', recall_due: date, ...over });
    // The window's edges, in practice dates.
    due('p_ahead_20', day(20));
    due('p_ahead_30', day(30));
    due('p_ahead_31', day(31));
    due('p_today', day(0));
    due('p_over_365', day(-365));
    due('p_over_366', day(-366));
    due('p_over_400', day(-400));
    due('p_none', null);
    due('p_inactive', day(5), { status: 'inactive' });
    // Visits: the future scheduled and confirmed hygiene visit excludes, of either hygiene type.
    due('p_fut_sched', day(5));
    appt(db, 'p_fut_sched', { date: day(14), status: 'scheduled' });
    due('p_fut_conf', day(5));
    appt(db, 'p_fut_conf', { date: day(14), status: 'confirmed' });
    due('p_fut_perio', day(5));
    appt(db, 'p_fut_perio', { date: day(14), type: 'perio_maint' });
    due('p_visit_today', day(5));
    appt(db, 'p_visit_today', { date: TODAY });
    // These do not exclude: another type, a past hygiene visit, a cancelled or no-show one.
    due('p_fut_filling', day(5));
    appt(db, 'p_fut_filling', { date: day(14), type: 'filling' });
    due('p_past_hyg', day(5));
    appt(db, 'p_past_hyg', { date: day(-1), status: 'scheduled' });
    due('p_past_done', day(5));
    appt(db, 'p_past_done', { date: day(-120), status: 'completed' });
    due('p_fut_cancelled', day(5));
    appt(db, 'p_fut_cancelled', { date: day(14), status: 'cancelled' });
    due('p_fut_noshow', day(5));
    appt(db, 'p_fut_noshow', { date: day(14), status: 'no_show' });
    // Another patient's visit is not this one's.
    due('p_other_visit', day(5));
    appt(db, 'p_somebody_else', { date: day(14) });

    expect(ids(db)).toEqual(
      ['p_ahead_20', 'p_ahead_30', 'p_today', 'p_over_365', 'p_fut_filling', 'p_past_hyg', 'p_past_done', 'p_fut_cancelled', 'p_fut_noshow', 'p_other_visit'].sort(),
    );

    // Each param moves its own edge: 10 days ahead stops at +10, and 30 days overdue starts at -30.
    expect(ids(db, { before_due_days: 10, overdue_max_days: 30 })).toEqual(['p_today', 'p_fut_filling', 'p_past_hyg', 'p_past_done', 'p_fut_cancelled', 'p_fut_noshow', 'p_other_visit'].sort());
    expect(ids(db, { before_due_days: 0, overdue_max_days: 0 })).toEqual(['p_today']);
    expect(ids(db, { before_due_days: 60, overdue_max_days: 730 })).toEqual(
      ['p_ahead_20', 'p_ahead_30', 'p_ahead_31', 'p_today', 'p_over_365', 'p_over_366', 'p_over_400', 'p_fut_filling', 'p_past_hyg', 'p_past_done', 'p_fut_cancelled', 'p_fut_noshow', 'p_other_visit'].sort(),
    );
    // The hygiene types are the two the mirror holds.
    expect([...HYGIENE_TYPES].sort()).toEqual(['perio_maint', 'prophy']);
  });

  it('a member carries its episode, its anchor and the mirror\'s name and language', () => {
    const db = open();
    addCrmPatient(db, { id: 'p_es', first_name: 'Quill', phone: '+16025550102', recall_due: day(3), preferred_language: 'es' });
    addCrmPatient(db, { id: 'p_en', first_name: 'Orla', phone: '+16025550103', recall_due: day(-3) });
    const members = recallDue.members(db, recallDue.parse({}), NOW);
    expect(members.sort((a, b) => (a.subject_id < b.subject_id ? -1 : 1))).toEqual([
      { subject_id: 'p_en', patient_id: 'p_en', conversation_id: null, audience_ref: `recall:${day(-3)}`, anchor: day(-3), rank: 0, first_name: 'Orla', language: 'en' },
      { subject_id: 'p_es', patient_id: 'p_es', conversation_id: null, audience_ref: `recall:${day(3)}`, anchor: day(3), rank: 0, first_name: 'Quill', language: 'es' },
    ]);
    expect(recallDue).toMatchObject({ key: 'recall_due', kind: 'recall', subject: 'patient', anchor: 'date', goal: 'booked', reply_scenario: 'recall_reply' });
  });

  it('the practice date, not the server date, says what today is', () => {
    const db = open();
    // 2026-11-11 02:00 UTC is still the 10th in Phoenix (UTC-7): a patient due the 11th is a day ahead, not due today.
    addCrmPatient(db, { id: 'p_tomorrow', phone: '+16025550104', recall_due: '2026-11-11' });
    addCrmPatient(db, { id: 'p_yesterday', phone: '+16025550105', recall_due: '2026-11-09' });
    appt(db, 'p_yesterday', { date: '2026-11-10' });
    appt(db, 'p_tomorrow', { date: '2026-11-10', status: 'cancelled' });
    const late = new Date('2026-11-11T02:00:00.000Z');
    expect(recallDue.members(db, { before_due_days: 0, overdue_max_days: 5 }, late).map((m) => m.subject_id)).toEqual([]);
    expect(recallDue.members(db, { before_due_days: 1, overdue_max_days: 5 }, late).map((m) => m.subject_id)).toEqual(['p_tomorrow']);
    // A visit dated the practice's today is a future visit still.
    expect(recallDue.stillMatches(db, { before_due_days: 1, overdue_max_days: 5 }, runOf('p_yesterday', '2026-11-09'), late)).toBe(false);
  });

  it('the goal is a hygiene visit booked after the run started, by anyone; a visit booked before it is not', () => {
    const db = open();
    addCrmPatient(db, { id: 'p_goal', phone: '+16025550106', recall_due: day(0) });
    const run = runOf('p_goal', day(0));
    const after = '2026-11-10T17:00:01.000Z';
    const goal = (): { ref: string; at: string } | null => recallDue.goalMet(db, run, NOW);
    expect(goal()).toBeNull();

    // Booked before the run started: not the run's goal, whatever its date.
    appt(db, 'p_goal', { id: 'a_before', date: day(14), updated: '2026-11-10T16:59:59.999Z' });
    expect(goal()).toBeNull();
    // A hygiene visit of a past date, even if Dentrix touched it after: not a booking for the run.
    appt(db, 'p_goal', { id: 'a_past', date: day(-1), status: 'completed', updated: after });
    expect(goal()).toBeNull();
    // Cancelled and no-show visits are not bookings; nor is another type or another patient's.
    appt(db, 'p_goal', { id: 'a_cancelled', date: day(14), status: 'cancelled', updated: after });
    appt(db, 'p_goal', { id: 'a_noshow', date: day(14), status: 'no_show', updated: after });
    appt(db, 'p_goal', { id: 'a_filling', date: day(14), type: 'filling', updated: after });
    appt(db, 'p_other', { id: 'a_other', date: day(14), updated: after });
    expect(goal()).toBeNull();

    // Booked after the run started counts, whoever booked it, of either hygiene type and in any live status.
    for (const [id, over] of [
      ['a_staff', { booked_by: 'staff' as const, status: 'scheduled' }],
      ['a_online', { booked_by: 'online' as const, status: 'confirmed' }],
      ['a_assistant', { booked_by: 'assistant' as const, status: 'completed', date: TODAY }],
      ['a_perio', { type: 'perio_maint', status: 'scheduled' }],
    ] as const) {
      appt(db, 'p_goal', { id, date: day(14), updated: after, ...over });
      expect(goal(), id).toEqual({ ref: id, at: after });
      db.prepare('DELETE FROM crm_appointments WHERE id = ?').run(id);
    }

    // At the run's own instant counts too.
    appt(db, 'p_goal', { id: 'a_exact', date: day(7), updated: NOW_ISO });
    expect(goal()).toEqual({ ref: 'a_exact', at: NOW_ISO });
  });

  it('a moved due date ends the run as not eligible and the new date is a new episode', () => {
    const db = open();
    addCrmPatient(db, { id: 'p_moved', phone: '+16025550107', recall_due: day(2) });
    const inserted = insertWorkflow(db, { key: 'wf_recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings(), { kind: 'system' });
    const wf: WorkflowRecord<CadenceSettings> = { ...inserted, settings: settings() };
    const enrol = (): number[] =>
      enrolment(db, wf, recallDue, NOW).eligible.map((e) => startRun(db, wf.id, 'patient', e.member, e.start, NOW)).filter((n): n is number => n !== null);

    const [first] = enrol();
    expect(first).toBeDefined();
    expect(getRun(db, first as number)).toMatchObject({ audience_ref: `recall:${day(2)}`, anchor: day(2), state: 'active' });
    // Still the same episode: nothing new.
    expect(enrol()).toEqual([]);

    // Dentrix moves the due date.
    db.prepare("UPDATE crm_patients SET recall_due = ? WHERE id = 'p_moved'").run(day(40));
    expect(checkRunExits(db, wf, recallDue, first as number, NOW)).toBe('exited');
    expect(getRun(db, first as number)).toMatchObject({ state: 'exited', exit_reason: 'not_eligible' });
    // 40 days ahead is outside the window; once the window reaches it, the new date is a new run.
    expect(enrol()).toEqual([]);
    db.prepare("UPDATE crm_patients SET recall_due = ? WHERE id = 'p_moved'").run(day(9));
    const [second] = enrol();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(getRun(db, second as number)).toMatchObject({ audience_ref: `recall:${day(9)}`, anchor: day(9), state: 'active' });

    // A future hygiene visit that is not the run's booking (older than the run) ends it too; another type does not.
    appt(db, 'p_moved', { date: day(20), type: 'filling' });
    expect(recallDue.stillMatches(db, recallDue.parse({}), runOf('p_moved', day(9)), NOW)).toBe(true);
    appt(db, 'p_moved', { date: day(20), type: 'perio_maint', status: 'confirmed' });
    expect(recallDue.stillMatches(db, recallDue.parse({}), runOf('p_moved', day(9)), NOW)).toBe(false);
    // A patient who is no longer active is not matched either.
    db.prepare("DELETE FROM crm_appointments WHERE patient_id = 'p_moved'").run();
    expect(recallDue.stillMatches(db, recallDue.parse({}), runOf('p_moved', day(9)), NOW)).toBe(true);
    db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = 'p_moved'").run();
    expect(recallDue.stillMatches(db, recallDue.parse({}), runOf('p_moved', day(9)), NOW)).toBe(false);
  });

  it('params outside their ranges are refused', () => {
    expect(recallDue.parse({})).toEqual({ before_due_days: 30, overdue_max_days: 365 });
    expect(recallDue.parse({ before_due_days: 0, overdue_max_days: 0 })).toEqual({ before_due_days: 0, overdue_max_days: 0 });
    expect(recallDue.parse({ before_due_days: 60, overdue_max_days: 730 })).toEqual({ before_due_days: 60, overdue_max_days: 730 });
    for (const bad of [{ before_due_days: 61 }, { before_due_days: -1 }, { before_due_days: 1.5 }, { overdue_max_days: 731 }, { overdue_max_days: -1 }, { overdue_max_days: '30' }, { before_due_days: null }, { days: 30 }]) {
      expect(() => recallDue.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(recallDue.params.map((p) => [p.name, p.label, p.type, p.min, p.max, p.default])).toEqual([
      ['before_due_days', 'Start before the due date', 'int', 0, 60, 30],
      ['overdue_max_days', 'Stop after overdue by', 'int', 0, 730, 365],
    ]);
  });
});
