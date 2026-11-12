import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { addDays } from '../lib/time.js';
import { insertWorkflow } from '../workflows/store.js';
import { countsSince, getRun, latestReport, listDays, reportForDay, saveRun, setPushes } from './store.js';
import type { ReportKind } from './types.js';

let tmp: TmpDb;
let restore: () => void;
beforeEach(() => {
  restore = freezeClock('2026-11-10T13:59:00.000Z');
  tmp = tmpDb();
  createTeam(tmp.db, { key: 'front_office', name: 'Front Office' });
  insertWorkflow(
    tmp.db,
    { key: 'rep_a', name: 'A report', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null },
    { team_key: 'front_office', at: '07:00', days: ['mon', 'tue'], push: 'on' },
    { kind: 'system' },
  );
});
afterEach(() => {
  tmp.cleanup();
  restore();
});

// A kind whose body holds an id, and whose `named` adds a name the way a real kind reads the mirror.
interface Body {
  patient_id: string;
  name: string | null;
}
const kind: ReportKind<Body> = {
  key: 'rep_a',
  label: 'Kind label',
  audience: 'team',
  async build() {
    throw new Error('not used');
  },
  named: (_db, b) => ({ ...b, name: `named ${b.patient_id}` }),
  pushLine: () => '',
};
const kinds = [kind as ReportKind];
const run = (day: string, n = 1) => ({
  key: 'rep_a',
  day,
  prepared_at: `${day}T14:00:00.000Z`,
  ms: 12,
  body: { patient_id: `p_${n}`, name: null },
  sources: [{ id: 'mirror', label: 'Mirror', ok: true }],
  demo_night: false,
});

describe('the report store', () => {
  it('a day has one row: a replace keeps the pushes already counted, and the body holds no name', () => {
    saveRun(tmp.db, run('2026-11-10', 1));
    setPushes(tmp.db, 'rep_a', '2026-11-10', 3);
    saveRun(tmp.db, { ...run('2026-11-10', 2), ms: 99, demo_night: true });
    expect(tmp.db.prepare("SELECT COUNT(*) FROM report_runs WHERE workflow_key = 'rep_a'").pluck().get()).toBe(1);
    expect(getRun(tmp.db, 'rep_a', '2026-11-10')).toMatchObject({ ms: 99, pushes: 3, demo_night: true, body: { patient_id: 'p_2', name: null } });
    expect(tmp.db.prepare('SELECT body FROM report_runs').pluck().get()).toBe('{"patient_id":"p_2","name":null}');
  });

  it('latestReport is the newest day on or before a date, with the workflow name, the team and the names filled', () => {
    for (const d of ['2026-11-06', '2026-11-09']) saveRun(tmp.db, run(d, Number(d.slice(-2))));
    expect(latestReport(tmp.db, 'rep_a', '2026-11-05', kinds)).toBeNull();
    expect(latestReport(tmp.db, 'rep_a', '2026-11-08', kinds)).toMatchObject({ day: '2026-11-06', body: { patient_id: 'p_6', name: 'named p_6' } });
    const latest = latestReport(tmp.db, 'rep_a', '2026-11-10', kinds);
    expect(latest).toEqual({
      key: 'rep_a',
      name: 'A report',
      day: '2026-11-09',
      prepared_at: '2026-11-09T14:00:00.000Z',
      ms: 12,
      team: { key: 'front_office', name: 'Front Office' },
      sources: [{ id: 'mirror', label: 'Mirror', ok: true }],
      demo_night: false,
      body: { patient_id: 'p_9', name: 'named p_9' },
    });
    expect(reportForDay(tmp.db, 'rep_a', '2026-11-07', kinds)).toBeNull();
    expect(reportForDay(tmp.db, 'rep_a', '2026-11-06', kinds)?.day).toBe('2026-11-06');
    // A key with no kind has no report to read.
    expect(latestReport(tmp.db, 'rep_a', '2026-11-10', [])).toBeNull();
  });

  it('days lists the last 30 prepared, newest first, and counts since a day sum the runs and pushes', () => {
    let d = '2026-10-01';
    for (let i = 0; i < 35; i += 1) {
      saveRun(tmp.db, run(d, i));
      setPushes(tmp.db, 'rep_a', d, 2);
      d = addDays(d, 1);
    }
    const days = listDays(tmp.db, 'rep_a');
    expect(days).toHaveLength(30);
    expect([days[0], days[29]]).toEqual(['2026-11-04', '2026-10-06']);
    expect(countsSince(tmp.db, 'rep_a', '2026-11-01')).toEqual({ runs: 4, pushes: 8 });
    expect(countsSince(tmp.db, 'other', '2026-11-01')).toEqual({ runs: 0, pushes: 0 });
  });
});
