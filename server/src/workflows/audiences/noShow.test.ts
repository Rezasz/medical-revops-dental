import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, testCadence, tmpDb, type TmpDb } from '../../../test/helpers.js';
import type { CadenceSettings } from '../../contracts.js';
import type { Db } from '../../db/index.js';
import { addDays } from '../../lib/time.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun, stopRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { RunRecord, WorkflowRecord } from '../types.js';
import { noShow } from './noShow.js';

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

const patient = (db: Db, id: string, over: Partial<Parameters<typeof addCrmPatient>[1]> = {}): void => addCrmPatient(db, { id, phone: '+16025550101', ...over });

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

const missed = (db: Db, patientId: string, date: string, id?: string): string => appt(db, patientId, { date, status: 'no_show', ...(id ? { id } : {}) });

const refs = (db: Db, params: Record<string, unknown> = {}, at: Date = NOW): string[] =>
  noShow
    .members(db, noShow.parse(params), at)
    .map((m) => m.audience_ref)
    .sort();

function runOf(patientId: string, appointmentId: string, date: string, createdAt = NOW_ISO): RunRecord {
  return {
    id: 1,
    workflow_id: 1,
    workflow_key: 'no_show_followup',
    subject_kind: 'patient',
    subject_id: patientId,
    patient_id: patientId,
    conversation_id: null,
    audience_ref: `appt:${appointmentId}`,
    anchor: date,
    state: 'active',
    created_at: createdAt,
    last_sent_at: null,
    ended_at: null,
  };
}

function workflow(db: Db): WorkflowRecord<CadenceSettings> {
  const s = testCadence({ audience: { key: 'no_show', params: {} } });
  const inserted = insertWorkflow(db, { key: 'wf_no_show', name: 'No-show', description: '', pattern: 'cadence', kind: 'no_show', status: 'on', seeded: false, banner: null }, s, { kind: 'system' });
  return { ...inserted, settings: s };
}

describe('the no_show audience', () => {
  it('no-shows of the last 7 days with nothing booked since, one run per missed visit', () => {
    const db = open();
    // The window: the last 7 days, today included.
    patient(db, 'p_today');
    missed(db, 'p_today', TODAY, 'm_today');
    patient(db, 'p_edge');
    missed(db, 'p_edge', day(-7), 'm_edge');
    patient(db, 'p_beyond');
    missed(db, 'p_beyond', day(-8), 'm_beyond');
    patient(db, 'p_long_ago');
    missed(db, 'p_long_ago', day(-20), 'm_long_ago');
    // Only a visit that was a no-show: not another status, and not one dated ahead.
    patient(db, 'p_cancelled');
    appt(db, 'p_cancelled', { date: day(-2), status: 'cancelled' });
    patient(db, 'p_completed');
    appt(db, 'p_completed', { date: day(-2), status: 'completed' });
    patient(db, 'p_scheduled_past');
    appt(db, 'p_scheduled_past', { date: day(-2), status: 'scheduled' });
    patient(db, 'p_ahead');
    missed(db, 'p_ahead', day(1), 'm_ahead');
    patient(db, 'p_inactive', { status: 'inactive' });
    missed(db, 'p_inactive', day(-2), 'm_inactive');
    // Nothing booked since: a scheduled or confirmed visit dated today or later leaves the patient out, of any type.
    patient(db, 'p_fut_sched');
    missed(db, 'p_fut_sched', day(-2), 'm_fut_sched');
    appt(db, 'p_fut_sched', { date: day(10), status: 'scheduled' });
    patient(db, 'p_fut_conf');
    missed(db, 'p_fut_conf', day(-3), 'm_fut_conf');
    appt(db, 'p_fut_conf', { date: day(10), status: 'confirmed', type: 'filling' });
    patient(db, 'p_rebooked_today');
    missed(db, 'p_rebooked_today', day(-1), 'm_rebooked_today');
    appt(db, 'p_rebooked_today', { date: TODAY, status: 'scheduled' });
    // These do not count as booked: cancelled, no-show, past and another patient's visits.
    patient(db, 'p_fut_cancelled');
    missed(db, 'p_fut_cancelled', day(-2), 'm_fut_cancelled');
    appt(db, 'p_fut_cancelled', { date: day(10), status: 'cancelled' });
    patient(db, 'p_past_done');
    missed(db, 'p_past_done', day(-2), 'm_past_done');
    appt(db, 'p_past_done', { date: day(-1), status: 'completed' });
    patient(db, 'p_other_visit');
    missed(db, 'p_other_visit', day(-4), 'm_other_visit');
    appt(db, 'p_somebody_else', { date: day(10) });

    expect(refs(db)).toEqual(['appt:m_today', 'appt:m_edge', 'appt:m_fut_cancelled', 'appt:m_past_done', 'appt:m_other_visit'].sort());

    // `within_days` is the window: 3 days reaches back to the 7th, 30 days to the 11th of October.
    expect(refs(db, { within_days: 3 })).toEqual(['appt:m_today', 'appt:m_fut_cancelled', 'appt:m_past_done'].sort());
    expect(refs(db, { within_days: 1 })).toEqual(['appt:m_today']);
    expect(refs(db, { within_days: 30 })).toEqual(['appt:m_today', 'appt:m_edge', 'appt:m_beyond', 'appt:m_long_ago', 'appt:m_fut_cancelled', 'appt:m_past_done', 'appt:m_other_visit'].sort());
    patient(db, 'p_31_days');
    missed(db, 'p_31_days', day(-31), 'm_31_days');
    expect(refs(db, { within_days: 30 })).not.toContain('appt:m_31_days');
  });

  it('a member is the missed visit: its id is the episode, its date the anchor, with the mirror\'s name and language', () => {
    const db = open();
    patient(db, 'p_es', { first_name: 'Quill', preferred_language: 'es' });
    missed(db, 'p_es', day(-2), 'm_es');
    patient(db, 'p_en', { first_name: 'Orla' });
    missed(db, 'p_en', day(-5), 'm_en');
    const members = noShow.members(db, noShow.parse({}), NOW);
    expect(members.sort((a, b) => (a.subject_id < b.subject_id ? -1 : 1))).toEqual([
      { subject_id: 'p_en', patient_id: 'p_en', conversation_id: null, audience_ref: 'appt:m_en', anchor: day(-5), rank: 0, first_name: 'Orla', language: 'en' },
      { subject_id: 'p_es', patient_id: 'p_es', conversation_id: null, audience_ref: 'appt:m_es', anchor: day(-2), rank: 0, first_name: 'Quill', language: 'es' },
    ]);
    expect(noShow).toMatchObject({ key: 'no_show', kind: 'no_show', subject: 'patient', anchor: 'date', goal: 'booked', reply_scenario: 'missed_visit' });
    expect(noShow.excludes_active).toEqual(['recall']);
  });

  it('a patient who misses a second visit gets a second run, while the first miss never starts a second one', () => {
    const db = open();
    const wf = workflow(db);
    patient(db, 'p_twice');
    missed(db, 'p_twice', day(-6), 'm_first');
    const enrol = (): string[] =>
      enrolment(db, wf, noShow, NOW).eligible.flatMap((e) => (startRun(db, wf.id, 'patient', e.member, e.start, NOW) !== null ? [e.member.audience_ref] : []));
    expect(enrol()).toEqual(['appt:m_first']);
    expect(enrol()).toEqual([]);

    // The first run ends without a booking; a second miss is a new episode, the first is not enrolled again.
    const first = db.prepare("SELECT id FROM workflow_runs WHERE audience_ref = 'appt:m_first'").pluck().get() as number;
    stopRun(db, first, { kind: 'system' });
    expect(enrol()).toEqual([]);
    missed(db, 'p_twice', day(-1), 'm_second');
    expect(noShow.members(db, noShow.parse({}), NOW).map((m) => m.audience_ref).sort()).toEqual(['appt:m_first', 'appt:m_second']);
    expect(enrol()).toEqual(['appt:m_second']);
    expect(db.prepare('SELECT audience_ref, state FROM workflow_runs ORDER BY id').all()).toEqual([
      { audience_ref: 'appt:m_first', state: 'exited' },
      { audience_ref: 'appt:m_second', state: 'active' },
    ]);
  });

  it('a patient in an active recall run is not enrolled in the follow-up', () => {
    const db = open();
    const wf = workflow(db);
    const recall = insertWorkflow(
      db,
      { key: 'wf_recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null },
      testCadence({ audience: { key: 'no_show', params: {} } }),
      { kind: 'system' },
    );
    patient(db, 'p_recall');
    missed(db, 'p_recall', day(-1), 'm_recall');
    patient(db, 'p_plain');
    missed(db, 'p_plain', day(-1), 'm_plain');
    const m = { subject_id: 'p_recall', patient_id: 'p_recall', conversation_id: null, audience_ref: 'recall:2026-11-01', anchor: TODAY, rank: 0, first_name: 'Quill', language: 'en' };
    startRun(db, recall.id, 'patient', m, { step_id: 's1', due_at: NOW, passed_offset: null }, NOW);
    const out = enrolment(db, wf, noShow, NOW);
    expect(out.eligible.map((e) => e.member.subject_id)).toEqual(['p_plain']);
    expect(out.excluded.in_other_run).toBe(1);
  });

  it('booking anything ends it', () => {
    const db = open();
    const wf = workflow(db);
    const after = '2026-11-10T17:00:01.000Z';
    const goal = (run: RunRecord): { ref: string; at: string } | null => noShow.goalMet(db, run, NOW);

    patient(db, 'p_book');
    missed(db, 'p_book', day(-2), 'm_book');
    const run = runOf('p_book', 'm_book', day(-2));
    expect(goal(run)).toBeNull();
    // The missed visit is not a booking; nor is a visit booked before the run, a past one, a cancelled one, or someone else's.
    appt(db, 'p_book', { id: 'a_before', date: day(5), updated: '2026-11-10T16:59:59.999Z' });
    appt(db, 'p_book', { id: 'a_past', date: day(-1), status: 'completed', updated: after });
    appt(db, 'p_book', { id: 'a_cancelled', date: day(5), status: 'cancelled', updated: after });
    appt(db, 'p_book', { id: 'a_noshow', date: day(5), status: 'no_show', updated: after });
    appt(db, 'p_other', { id: 'a_other', date: day(5), updated: after });
    expect(goal(run)).toBeNull();
    // Any visit booked after it began, of any type, is the goal.
    appt(db, 'p_book', { id: 'a_filling', date: day(5), type: 'filling', updated: after });
    expect(goal(run)).toEqual({ ref: 'a_filling', at: after });

    // Through the engine: the run ends booked with the goal's ref, and a patient who only misses stays.
    patient(db, 'p_wait');
    missed(db, 'p_wait', day(-3), 'm_wait');
    const start = { step_id: 's1', due_at: NOW, passed_offset: null };
    const mem = (p: string, a: string, d: string) => ({ subject_id: p, patient_id: p, conversation_id: null, audience_ref: `appt:${a}`, anchor: d, rank: 0, first_name: 'Quill', language: 'en' });
    const book = startRun(db, wf.id, 'patient', mem('p_book', 'm_book', day(-2)), start, NOW) as number;
    const wait = startRun(db, wf.id, 'patient', mem('p_wait', 'm_wait', day(-3)), start, NOW) as number;
    expect(checkRunExits(db, wf, noShow, wait, NOW)).toBe('active');
    expect(checkRunExits(db, wf, noShow, book, NOW)).toBe('exited');
    expect(getRun(db, book)).toMatchObject({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'a_filling' });
    expect(getRun(db, wait)).toMatchObject({ state: 'active', goal: null });
  });

  it('it stays while the visit is still missed and nothing is booked, even once it is older than the window; a corrected visit or a left patient ends it', () => {
    const db = open();
    patient(db, 'p_stay');
    const miss = missed(db, 'p_stay', day(-20), 'm_stay');
    const run = runOf('p_stay', miss, day(-20));
    // The window is for enrolling: a run whose send was held back past it goes on.
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(true);
    // A future visit that is not the run's booking (older than the run) ends it.
    appt(db, 'p_stay', { date: day(9), status: 'confirmed' });
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(false);
    db.prepare("UPDATE crm_appointments SET status = 'cancelled' WHERE id != 'm_stay'").run();
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(true);
    // Dentrix corrects the missed visit: it was not missed.
    db.prepare("UPDATE crm_appointments SET status = 'completed' WHERE id = 'm_stay'").run();
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(false);
    db.prepare("UPDATE crm_appointments SET status = 'no_show' WHERE id = 'm_stay'").run();
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(true);
    db.prepare("UPDATE crm_patients SET status = 'inactive' WHERE id = 'p_stay'").run();
    expect(noShow.stillMatches(db, noShow.parse({}), run, NOW)).toBe(false);
    // A visit dated the practice's today is still to come: 02:00 UTC on the 11th is the 10th in Phoenix.
    db.prepare("UPDATE crm_patients SET status = 'active' WHERE id = 'p_stay'").run();
    appt(db, 'p_stay', { date: '2026-11-10', status: 'scheduled' });
    expect(noShow.stillMatches(db, noShow.parse({}), run, new Date('2026-11-11T02:00:00.000Z'))).toBe(false);
  });

  it('the practice date, not the server date, says what today is', () => {
    const db = open();
    // 2026-11-11 02:00 UTC is still the 10th in Phoenix: a miss dated the 3rd is 7 days back, the 2nd is 8.
    const late = new Date('2026-11-11T02:00:00.000Z');
    patient(db, 'p_seven');
    missed(db, 'p_seven', '2026-11-03', 'm_seven');
    patient(db, 'p_eight');
    missed(db, 'p_eight', '2026-11-02', 'm_eight');
    expect(refs(db, {}, late)).toEqual(['appt:m_seven']);
  });

  it('params outside their ranges are refused', () => {
    expect(noShow.parse({})).toEqual({ within_days: 7 });
    expect(noShow.parse({ within_days: 1 })).toEqual({ within_days: 1 });
    expect(noShow.parse({ within_days: 30 })).toEqual({ within_days: 30 });
    for (const bad of [{ within_days: 0 }, { within_days: 31 }, { within_days: 7.5 }, { within_days: '7' }, { within_days: null }, { days: 7 }]) {
      expect(() => noShow.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(noShow.params.map((p) => [p.name, p.type, p.min, p.max, p.unit, p.default])).toEqual([['within_days', 'int', 1, 30, 'days', 7]]);
  });
});
