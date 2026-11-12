import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type EngineLine } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { saveRun } from '../dailyReports/store.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { insertWorkflow } from '../workflows/store.js';
import { enginesFor } from './engines.js';

// The "Morning huddle and reports" line (FD-122), pinned apart from engines.test.ts so FD-59's line can be pinned beside it.
const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const WED = '2026-11-11';
const SETTINGS = { team_key: 'front_office', at: '07:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'], push: 'on' };

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = undefined;
  setClockForTests(null);
});

function rig(now: Date, workflow?: { status: 'on' | 'off'; banner?: string | null; seeded?: boolean }) {
  setClockForTests(() => now.getTime());
  made = makeDeps({ env: testEnv() });
  const { deps } = made;
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  if (workflow) {
    insertWorkflow(
      deps.db,
      { key: 'morning_huddle', name: 'Morning huddle', description: '', pattern: 'report', kind: null, status: workflow.status, seeded: workflow.seeded ?? false, banner: workflow.banner ?? null },
      SETTINGS as never,
      { kind: 'system' },
    );
  }
  return deps;
}
const prepared = (deps: TestDeps, day: string, time: string): void =>
  saveRun(deps.db, { key: 'morning_huddle', day, prepared_at: phx(day, time).toISOString(), ms: 20, body: {}, sources: [], demo_night: false });

const huddleLine = (deps: TestDeps, now: Date): EngineLine => {
  const { cards } = enginesFor(deps, now);
  const line = cards.flatMap((c) => c.lines).find((l) => l.key === 'morning_huddle');
  expect(line, 'engine line morning_huddle').toBeDefined();
  return line as EngineLine;
};

describe('the huddle line in 03 AI Automation', () => {
  it('the huddle line: Live with Prepared or Next, Setting up when off, Available when none, after Exceptions', () => {
    // No huddle workflow: Available.
    const none = phx(WED, '07:05');
    const bare = rig(none);
    expect(huddleLine(bare, none)).toMatchObject({ label: 'Morning huddle and reports', state: 'available', detail: null });
    // It sits in card 03, after Exceptions.
    const keys = enginesFor(bare, none).cards.find((c) => c.key === 'automation')?.lines.map((l) => l.key) ?? [];
    expect(keys.indexOf('morning_huddle')).toBeGreaterThan(keys.indexOf('exceptions'));
    expect(keys.indexOf('exceptions')).toBeGreaterThanOrEqual(0);
    made?.tmp.cleanup();

    // On and prepared at 07:00: Live with the time it was prepared.
    const done = phx(WED, '07:05');
    const on = rig(done, { status: 'on' });
    prepared(on, WED, '07:00');
    expect(huddleLine(on, done)).toMatchObject({ state: 'live', detail: 'Prepared 7:00 AM', href: '/workflows/morning_huddle' });
    // The line counts among the Live lines.
    const total = enginesFor(on, done);
    expect(total.live_total).toBe(total.cards.flatMap((c) => c.lines).filter((l) => l.state === 'live').length);
    expect(total.cards.flatMap((c) => c.lines).filter((l) => l.state === 'live').map((l) => l.key)).toContain('morning_huddle');
    made?.tmp.cleanup();

    // On, before its time: Next 7:00 AM.
    const early = phx(WED, '06:30');
    const before = rig(early, { status: 'on' });
    expect(huddleLine(before, early)).toMatchObject({ state: 'live', detail: 'Next 7:00 AM' });
    made?.tmp.cleanup();

    // On, its time has passed and nothing is prepared: due now, not a time already gone.
    const late = phx(WED, '09:10');
    const missed = rig(late, { status: 'on' });
    expect(huddleLine(missed, late)).toMatchObject({ state: 'live', detail: 'Due now' });
    made?.tmp.cleanup();

    // On, on a closed day: the next open day's time.
    const sat = phx('2026-11-14', '10:00');
    const weekend = rig(sat, { status: 'on' });
    expect(huddleLine(weekend, sat)).toMatchObject({ state: 'live', detail: 'Next 7:00 AM' });
    made?.tmp.cleanup();

    // Off, seeded off with a banner: Setting up with it. A report prepared earlier does not make it Live.
    const offNow = phx(WED, '07:05');
    const off = rig(offNow, { status: 'off', seeded: true, banner: 'Switch on to prepare the huddle each morning' });
    prepared(off, WED, '07:00');
    expect(huddleLine(off, offNow)).toMatchObject({ state: 'setting_up', detail: 'Switch on to prepare the huddle each morning', href: '/workflows/morning_huddle' });
  });
});
