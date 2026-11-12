import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, testCadence, tmpDb, type TmpDb } from '../../../test/helpers.js';
import type { CadenceSettings } from '../../contracts.js';
import type { Db } from '../../db/index.js';
import { addDays } from '../../lib/time.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { AudienceMember, RunRecord, WorkflowRecord } from '../types.js';
import { dormant, monthsBefore } from './dormant.js';

// Tuesday 2026-11-10 10:00 in Phoenix; the practice date is the 10th, and 18 months before it is 2025-05-10.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const NOW = new Date(NOW_ISO);
const TODAY = '2026-11-10';
const CUTOFF = '2025-05-10';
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

/** A patient in the mirror with Dentrix's last visit. */
function patient(db: Db, id: string, lastVisit: string | null, over: Partial<Parameters<typeof addCrmPatient>[1]> = {}): void {
  addCrmPatient(db, { id, phone: '+16025550101', ...over });
  db.prepare('UPDATE crm_patients SET last_visit = ? WHERE id = ?').run(lastVisit, id);
}

let seq = 0;
/** An appointment written straight into the mirror. `updated` is Dentrix's own timestamp. */
function appt(db: Db, patientId: string, o: { date: string; type?: string; status?: string; updated?: string; id?: string }): string {
  seq += 1;
  const id = o.id ?? `a_${seq}`;
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'pr_test', ?, '09:00', '10:00', ?, '[]', ?, 'staff', ?, ?)`,
  ).run(id, patientId, o.date, o.type ?? 'prophy', o.status ?? 'scheduled', o.updated ?? '2026-10-01T00:00:00.000Z', NOW_ISO);
  return id;
}

const ids = (db: Db, params: Record<string, unknown> = {}, at: Date = NOW): string[] =>
  dormant
    .members(db, dormant.parse(params), at)
    .map((m) => m.subject_id)
    .sort();

function runOf(patientId: string, lastVisit: string, createdAt = NOW_ISO): RunRecord {
  return {
    id: 1,
    workflow_id: 1,
    workflow_key: 'reactivation',
    subject_kind: 'patient',
    subject_id: patientId,
    patient_id: patientId,
    conversation_id: null,
    audience_ref: `dormant:${lastVisit}`,
    anchor: TODAY,
    state: 'active',
    created_at: createdAt,
    last_sent_at: null,
    ended_at: null,
  };
}

const settings = (): CadenceSettings => testCadence({ audience: { key: 'dormant', params: {} } });

function workflow(db: Db, key: string, kind: 'reactivation' | 'recall', audience: string): WorkflowRecord<CadenceSettings> {
  const s = testCadence({ audience: { key: audience, params: {} } });
  const inserted = insertWorkflow(db, { key, name: key, description: '', pattern: 'cadence', kind, status: 'on', seeded: false, banner: null }, s, { kind: 'system' });
  return { ...inserted, settings: s };
}

const member = (id: string, ref: string): AudienceMember => ({ subject_id: id, patient_id: id, conversation_id: null, audience_ref: ref, anchor: TODAY, rank: 0, first_name: 'Quill', language: 'en' });
const START = { step_id: 's1', due_at: NOW, passed_offset: null };

describe('the dormant audience', () => {
  it('patients not seen for 18 months with nothing booked, leaving out those in an active recall run', () => {
    const db = open();
    // The edge: 18 months before the practice date, to the day.
    patient(db, 'p_edge', CUTOFF);
    patient(db, 'p_after_edge', '2025-05-11');
    patient(db, 'p_old', '2024-01-01');
    patient(db, 'p_recent', '2026-10-01');
    patient(db, 'p_yesterday', day(-1));
    patient(db, 'p_never', null);
    patient(db, 'p_inactive', '2024-01-01', { status: 'inactive' });
    // Nothing booked: a scheduled or confirmed visit dated today or later leaves the patient out, of any type.
    patient(db, 'p_fut_sched', '2024-01-01');
    appt(db, 'p_fut_sched', { date: day(14), status: 'scheduled' });
    patient(db, 'p_fut_conf', '2024-01-01');
    appt(db, 'p_fut_conf', { date: day(14), status: 'confirmed', type: 'filling' });
    patient(db, 'p_visit_today', '2024-01-01');
    appt(db, 'p_visit_today', { date: TODAY });
    // These do not: cancelled and no-show visits, a past one, a completed one, and another patient's.
    patient(db, 'p_fut_cancelled', '2024-01-01');
    appt(db, 'p_fut_cancelled', { date: day(14), status: 'cancelled' });
    patient(db, 'p_fut_noshow', '2024-01-01');
    appt(db, 'p_fut_noshow', { date: day(14), status: 'no_show' });
    patient(db, 'p_past_sched', '2024-01-01');
    appt(db, 'p_past_sched', { date: day(-1), status: 'scheduled' });
    patient(db, 'p_past_done', '2024-01-01');
    appt(db, 'p_past_done', { date: day(-30), status: 'completed' });
    patient(db, 'p_other_visit', '2024-01-01');
    appt(db, 'p_somebody_else', { date: day(14) });

    const quiet = ['p_edge', 'p_old', 'p_fut_cancelled', 'p_fut_noshow', 'p_past_sched', 'p_past_done', 'p_other_visit'];
    expect(ids(db)).toEqual([...quiet].sort());

    // `months` moves the edge: 12 months is 2025-11-10, 60 months is 2021-11-10.
    patient(db, 'p_13_months', '2025-10-01');
    patient(db, 'p_12_exact', '2025-11-10');
    patient(db, 'p_12_after', '2025-11-11');
    patient(db, 'p_60_exact', '2021-11-10');
    patient(db, 'p_60_before', '2021-11-09');
    patient(db, 'p_60_after', '2021-11-11');
    expect(ids(db, { months: 12 })).toEqual([...quiet, 'p_after_edge', 'p_13_months', 'p_12_exact', 'p_60_exact', 'p_60_before', 'p_60_after'].sort());
    expect(ids(db, { months: 60 })).toEqual(['p_60_before', 'p_60_exact']);
    expect(ids(db, {})).toEqual([...quiet, 'p_60_exact', 'p_60_before', 'p_60_after'].sort());

    // A patient in an active recall run is never in reactivation too; one whose recall run ended is.
    const recall = workflow(db, 'wf_recall', 'recall', 'dormant');
    const reactivation = workflow(db, 'wf_reactivation', 'reactivation', 'dormant');
    const before = enrolment(db, reactivation, dormant, NOW);
    expect(before.eligible.map((e) => e.member.subject_id).sort()).toEqual(ids(db));
    const inRecall = startRun(db, recall.id, 'patient', member('p_old', 'recall:2026-11-01'), START, NOW) as number;
    startRun(db, recall.id, 'patient', member('p_edge', 'recall:2026-11-02'), START, NOW);
    db.prepare("UPDATE workflow_runs SET state = 'exited', exit_reason = 'replied', ended_at = ? WHERE subject_id = 'p_edge'").run(NOW_ISO);
    const during = enrolment(db, reactivation, dormant, NOW);
    expect(during.excluded.in_other_run).toBe(1);
    expect(during.eligible.map((e) => e.member.subject_id).sort()).toEqual(ids(db).filter((x) => x !== 'p_old'));
    expect(dormant.excludes_active).toEqual(['recall']);
    expect(getRun(db, inRecall)).toMatchObject({ state: 'active' });
  });

  it('a member carries its episode, its anchor and the mirror\'s name and language', () => {
    const db = open();
    patient(db, 'p_es', '2024-02-01', { first_name: 'Quill', preferred_language: 'es' });
    patient(db, 'p_en', '2025-01-15', { first_name: 'Orla' });
    const members = dormant.members(db, dormant.parse({}), NOW);
    // The episode is the last visit it lapsed from; the anchor is the practice date the patient first matched.
    expect(members.sort((a, b) => (a.subject_id < b.subject_id ? -1 : 1))).toEqual([
      { subject_id: 'p_en', patient_id: 'p_en', conversation_id: null, audience_ref: 'dormant:2025-01-15', anchor: TODAY, rank: 0, first_name: 'Orla', language: 'en' },
      { subject_id: 'p_es', patient_id: 'p_es', conversation_id: null, audience_ref: 'dormant:2024-02-01', anchor: TODAY, rank: 0, first_name: 'Quill', language: 'es' },
    ]);
    expect(dormant).toMatchObject({ key: 'dormant', kind: 'reactivation', subject: 'patient', anchor: 'date', goal: 'booked', reply_scenario: 'recall_reply' });
  });

  it('months back is a calendar-month step on the practice date, clamped to the month\'s last day', () => {
    expect(monthsBefore('2026-11-10', 18)).toBe('2025-05-10');
    expect(monthsBefore('2026-05-18', 18)).toBe('2024-11-18');
    expect(monthsBefore('2027-05-18', 18)).toBe('2025-11-18');
    expect(monthsBefore('2026-02-10', 18)).toBe('2024-08-10');
    expect(monthsBefore('2026-01-15', 12)).toBe('2025-01-15');
    expect(monthsBefore('2026-08-31', 18)).toBe('2025-02-28');
    expect(monthsBefore('2028-08-31', 18)).toBe('2027-02-28');
    expect(monthsBefore('2029-08-31', 18)).toBe('2028-02-29');
    expect(monthsBefore('2028-02-29', 12)).toBe('2027-02-28');
    expect(monthsBefore('2026-03-31', 13)).toBe('2025-02-28');
    expect(monthsBefore('2026-12-31', 60)).toBe('2021-12-31');

    // The clamp reaches the members: on the 31st of August the edge is the last day of February.
    const db = open();
    patient(db, 'p_feb_28', '2025-02-28');
    patient(db, 'p_mar_1', '2025-03-01');
    expect(ids(db, {}, new Date('2026-08-31T19:00:00.000Z'))).toEqual(['p_feb_28']);
  });

  it('the practice date, not the server date, says what today is', () => {
    const db = open();
    // 2026-11-11 02:00 UTC is still the 10th in Phoenix (UTC-7): the edge is 2025-05-10, not 2025-05-11.
    const late = new Date('2026-11-11T02:00:00.000Z');
    patient(db, 'p_may_10', '2025-05-10');
    patient(db, 'p_may_11', '2025-05-11');
    expect(ids(db, {}, late)).toEqual(['p_may_10']);
    // A visit dated the practice's today is still to come.
    patient(db, 'p_visit_today', '2024-01-01');
    appt(db, 'p_visit_today', { date: '2026-11-10' });
    expect(ids(db, {}, late)).toEqual(['p_may_10']);
    expect(dormant.stillMatches(db, {}, runOf('p_visit_today', '2024-01-01'), late)).toBe(false);
  });

  it('the goal is any visit booked after the run started', () => {
    const db = open();
    patient(db, 'p_goal', '2024-01-01');
    const run = runOf('p_goal', '2024-01-01');
    const after = '2026-11-10T17:00:01.000Z';
    const goal = (): { ref: string; at: string } | null => dormant.goalMet(db, run, NOW);
    expect(goal()).toBeNull();

    // Booked before the run started: not the run's goal, whatever its date.
    appt(db, 'p_goal', { id: 'a_before', date: day(14), updated: '2026-11-10T16:59:59.999Z' });
    expect(goal()).toBeNull();
    // A visit of a past date, even if Dentrix touched it after: not a booking for the run.
    appt(db, 'p_goal', { id: 'a_past', date: day(-1), status: 'completed', updated: after });
    expect(goal()).toBeNull();
    // Cancelled and no-show visits are not bookings; nor is another patient's.
    appt(db, 'p_goal', { id: 'a_cancelled', date: day(14), status: 'cancelled', updated: after });
    appt(db, 'p_goal', { id: 'a_noshow', date: day(14), status: 'no_show', updated: after });
    appt(db, 'p_other', { id: 'a_other', date: day(14), updated: after });
    expect(goal()).toBeNull();

    // Any visit booked after the run started counts, of any type and in any live or done status.
    for (const [id, over] of [
      ['a_prophy', { status: 'scheduled' }],
      ['a_filling', { type: 'filling', status: 'confirmed' }],
      ['a_exam', { type: 'new_patient_exam', status: 'scheduled' }],
      ['a_today_done', { status: 'completed', date: TODAY }],
    ] as const) {
      appt(db, 'p_goal', { id, date: day(14), updated: after, ...over });
      expect(goal(), id).toEqual({ ref: id, at: after });
      db.prepare('DELETE FROM crm_appointments WHERE id = ?').run(id);
    }

    // At the run's own instant counts too, and "…:00Z" compares as the instant it is.
    appt(db, 'p_goal', { id: 'a_exact', date: day(7), updated: '2026-11-10T17:00:00Z' });
    expect(goal()).toEqual({ ref: 'a_exact', at: '2026-11-10T17:00:00Z' });
  });

  it('a visit booked after the run started ends it as booked; a changed last visit or a left patient ends it as not eligible', () => {
    const db = open();
    const reactivation = workflow(db, 'wf_reactivation', 'reactivation', 'dormant');
    patient(db, 'p_book', '2024-01-01');
    patient(db, 'p_seen', '2024-02-01');
    patient(db, 'p_gone', '2024-03-01');
    patient(db, 'p_future', '2024-04-01');
    const run = (id: string, lastVisit: string): number => startRun(db, reactivation.id, 'patient', member(id, `dormant:${lastVisit}`), START, NOW) as number;
    const book = run('p_book', '2024-01-01');
    const seen = run('p_seen', '2024-02-01');
    const gone = run('p_gone', '2024-03-01');
    const future = run('p_future', '2024-04-01');
    for (const id of [book, seen, gone, future]) expect(checkRunExits(db, reactivation, dormant, id, NOW)).toBe('active');

    appt(db, 'p_book', { date: day(9), updated: '2026-11-10T17:05:00.000Z' });
    db.prepare("UPDATE crm_patients SET last_visit = '2026-11-03' WHERE id = 'p_seen'").run();
    db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = 'p_gone'").run();
    // A visit made before the run began is still a future visit: the patient is not dormant any more, but it is no goal.
    appt(db, 'p_future', { date: day(20), updated: '2026-10-01T00:00:00.000Z' });

    expect(checkRunExits(db, reactivation, dormant, book, NOW)).toBe('exited');
    expect(getRun(db, book)).toMatchObject({ state: 'exited', exit_reason: 'booked', goal: 'booked' });
    for (const id of [seen, gone, future]) {
      expect(checkRunExits(db, reactivation, dormant, id, NOW)).toBe('exited');
      expect(getRun(db, id), String(id)).toMatchObject({ state: 'exited', exit_reason: 'not_eligible', goal: null });
    }
  });

  it('params outside their ranges are refused', () => {
    expect(dormant.parse({})).toEqual({ months: 18 });
    expect(dormant.parse({ months: 12 })).toEqual({ months: 12 });
    expect(dormant.parse({ months: 60 })).toEqual({ months: 60 });
    for (const bad of [{ months: 11 }, { months: 61 }, { months: 18.5 }, { months: '18' }, { months: null }, { days: 18 }]) {
      expect(() => dormant.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(dormant.params.map((p) => [p.name, p.label, p.type, p.min, p.max, p.unit, p.default])).toEqual([['months', 'Not seen for', 'int', 12, 60, 'months', 18]]);
    // The settings the seed will carry parse against it.
    expect(() => dormant.parse(settings().audience.params)).not.toThrow();
  });
});
