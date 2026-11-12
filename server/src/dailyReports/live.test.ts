import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { insertWorkflow } from '../workflows/store.js';
import type { WorkflowRecord } from '../workflows/types.js';
import { reportLive } from './live.js';
import { saveRun, setPushes } from './store.js';

// Tuesday 2026-11-10 04:50 practice time (11:50 UTC): 2 h 10 m before the 07:00 report.
const T = '2026-11-10T11:50:00.000Z';
let restore: (() => void) | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  restore?.();
  restore = undefined;
});

const SETTINGS = { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' };
const run = (day: string, ok = true) => ({
  key: 'rep_a',
  day,
  prepared_at: `${day}T14:00:00.000Z`,
  ms: 640,
  body: { n: 1 },
  sources: [
    { id: 'mirror', label: 'Mirror', ok: true },
    { id: 'book', label: 'Schedule', ok },
  ],
  demo_night: false,
});

function rig(settings: Record<string, unknown> = SETTINGS): { deps: TestDeps; wf: WorkflowRecord<never> } {
  restore = freezeClock(T);
  made = makeDeps();
  const { deps } = made;
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  const wf = insertWorkflow(deps.db, { key: 'rep_a', name: 'A report', description: '', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, settings as never, { kind: 'system' });
  return { deps, wf: wf as never };
}

describe('reportLive', () => {
  it('next run, last sources and 7-day counts', () => {
    const { deps, wf } = rig();
    // Runs on six days, Mon 2 Nov to Mon 9 Nov. The window is the last seven days, from Wed 4 Nov to today.
    for (const day of ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09']) {
      saveRun(deps.db, run(day, day !== '2026-11-09'));
      setPushes(deps.db, 'rep_a', day, 2);
    }
    const live = reportLive(deps.db, wf, new Date('2026-11-10T11:50:00.000Z'));
    expect(live).toEqual({
      at: '2026-11-10T11:50:00.000Z',
      schedule: '07:00 · Mon–Fri',
      // 07:00 Tuesday practice time is 14:00 UTC.
      next_at: '2026-11-10T14:00:00.000Z',
      last: {
        day: '2026-11-09',
        prepared_at: '2026-11-09T14:00:00.000Z',
        ms: 640,
        sources: [
          { id: 'mirror', label: 'Mirror', ok: true },
          { id: 'book', label: 'Schedule', ok: false },
        ],
      },
      // 4 Nov to 10 Nov: the 4th, 5th, 6th and 9th.
      runs_7d: 4,
      pushes_7d: 8,
      delivery: { today_card: true, push: true, team: 'Front Office' },
    });
  });

  it("once today's report is prepared, or on a closed day, the next run is the next open day's", () => {
    const { deps, wf } = rig({ ...SETTINGS, push: 'off', days: ['tue', 'sat'] });
    saveRun(deps.db, run('2026-11-10'));
    // Tuesday is done; Saturday is in the days but the practice is shut, so the next is the following Tuesday.
    expect(reportLive(deps.db, wf, new Date('2026-11-10T11:50:00.000Z'))).toMatchObject({
      schedule: '07:00 · Tue, Sat',
      next_at: '2026-11-17T14:00:00.000Z',
      delivery: { today_card: true, push: false, team: 'Front Office' },
    });
  });

  it('a report that is due and not yet prepared reads as due now; an off workflow has no next run and no runs reads null', () => {
    const { deps, wf } = rig();
    restore?.();
    restore = freezeClock('2026-11-10T14:20:00.000Z'); // 07:20, 20 minutes past
    expect(reportLive(deps.db, wf, new Date('2026-11-10T14:20:00.000Z'))).toMatchObject({ next_at: '2026-11-10T14:20:00.000Z', last: null, runs_7d: 0, pushes_7d: 0 });
    deps.db.prepare("UPDATE workflows SET status = 'off'").run();
    expect(reportLive(deps.db, { ...wf, status: 'off' }, new Date('2026-11-10T14:20:00.000Z')).next_at).toBeNull();
  });

  it('a long list of days reads as a run, a gap as names', () => {
    const { deps, wf } = rig();
    const at = new Date('2026-11-10T11:50:00.000Z');
    const withSettings = (s: Record<string, unknown>): WorkflowRecord<never> => ({ ...wf, settings: s as never });
    expect(reportLive(deps.db, withSettings({ ...SETTINGS, days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], at: '08:30' }), at).schedule).toBe('08:30 · Mon–Sat');
    expect(reportLive(deps.db, withSettings({ ...SETTINGS, days: ['mon', 'wed', 'fri'] }), at).schedule).toBe('07:00 · Mon, Wed, Fri');
    expect(reportLive(deps.db, withSettings({ ...SETTINGS, days: ['fri', 'mon', 'tue'] }), at).schedule).toBe('07:00 · Mon, Tue, Fri');
    expect(reportLive(deps.db, withSettings({ ...SETTINGS, days: ['sat'] }), at).schedule).toBe('07:00 · Sat');
  });

  it('a stored settings that is no report\'s (an empty object) reads as no time and no days, and never throws', () => {
    const { deps, wf } = rig();
    const live = reportLive(deps.db, { ...wf, settings: {} as never }, new Date('2026-11-10T11:50:00.000Z'));
    expect(live).toMatchObject({ schedule: '— · no days', next_at: null, last: null, delivery: { today_card: true, push: false, team: null } });
  });
});
