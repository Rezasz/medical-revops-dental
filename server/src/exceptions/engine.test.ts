import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, captureLogger, makeDeps, tmpDb, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import type { TickBudget, WorkflowRecord } from '../workflows/types.js';
import { contentApprovalCheck, reviewReplyApprovalCheck } from './approvals.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { createExceptionEngine, runCheckNow, settingsOf } from './engine.js';
import { recordsCheck } from './records.js';
import { referralCheck } from './referrals.js';
import { raiseException, upsertCheck } from './store.js';
import type { CheckSchedule, ExceptionCheck, RunCounts } from './types.js';

const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
/** Tuesday 2026-11-10 10:00 practice time, then moved by each test. */
const move = (date: string, time: string): Date => {
  const d = at(date, time);
  setClockForTests(() => d.getTime());
  return d;
};

let tmp: TmpDb;
let made: { deps: TestDeps; tmp: TmpDb };
let cap: CapturedLog;
beforeEach(() => {
  move('2026-11-10', '10:00');
  cap = captureLogger();
  tmp = tmpDb();
  made = makeDeps({ log: cap.log }, tmp);
  createTeam(tmp.db, { key: 'billing', name: 'Billing' });
});
afterEach(async () => {
  await made.deps.connectors.close();
  tmp.cleanup();
  setClockForTests(null);
});

type Fake = ExceptionCheck & { calls: { job: string; at: string }[] };
/** A check with scripted behaviour: its jobs, and what each run answers. */
function fake(key: string, jobs: CheckSchedule[], answer: (n: number, job: string) => RunCounts | Error = () => ({ checked: 1, failed: 0, cleared: 0, more: false })): Fake {
  const calls: Fake['calls'] = [];
  return {
    calls,
    key,
    ops_type: `exc_${key}`,
    label: key,
    roles: [],
    settings: z.strictObject({ team_key: z.string().min(1) }),
    params: () => [],
    schedule: () => jobs,
    lines: [],
    async run(_deps, _wf, job, now) {
      calls.push({ job, at: now.toISOString() });
      const r = answer(calls.length, job);
      if (r instanceof Error) throw r;
      return r;
    },
    async view() {
      return { checklist: [], facts: [], state_label: '' };
    },
  };
}

const wf = (key: string, over: Partial<WorkflowRecord<{ team_key: string }>> = {}): WorkflowRecord<{ team_key: string }> => ({
  id: 1,
  key,
  pattern: 'exception',
  kind: null,
  name: key,
  status: 'on',
  version: 1,
  settings: { team_key: 'billing' },
  ...over,
});
const budget = (): TickBudget => ({ sends: 0, perWorkflow: 0, deadlineMs: realNowMs() + 25_000 });
const run = (key: string): { run_done: number; run_day: string | null; last_error_class: string | null; last_counts: string | null; last_run_at: string | null } | undefined =>
  tmp.db.prepare('SELECT run_done, run_day, last_error_class, last_counts, last_run_at FROM exception_runs WHERE check_key = ?').get(key) as never;

async function tick(check: ExceptionCheck, w: WorkflowRecord<{ team_key: string }>, b: TickBudget = budget()): Promise<void> {
  await createExceptionEngine([check]).tick(made.deps, w, new Date(realNowMs()), b, new AbortController().signal);
}

describe('the exception engine', () => {
  it('a nightly run claimed at its time continues over ticks until done, once after a 3-day jump', async () => {
    // The first two runs are cut by the budget (more), the third finishes.
    const check = fake('nightly_fake', [{ job: 'scan', kind: 'nightly', at: '07:00' }], (n) => ({ checked: 5, failed: 1, cleared: 0, more: n <= 2 }));
    const w = wf('nightly_fake');
    await tick(check, w);
    expect(check.calls).toHaveLength(1);
    expect(run('nightly_fake')?.run_done).toBe(0); // cut by the budget: not done
    await tick(check, w);
    expect(check.calls).toHaveLength(2);
    expect(run('nightly_fake')?.run_done).toBe(0);
    await tick(check, w);
    expect(check.calls).toHaveLength(3);
    expect(run('nightly_fake')).toMatchObject({ run_done: 1, run_day: '2026-11-10', last_error_class: null });
    expect(JSON.parse(run('nightly_fake')?.last_counts ?? '{}')).toEqual({ checked: 5, failed: 1, cleared: 0 });
    await tick(check, w); // the same day: nothing more
    expect(check.calls).toHaveLength(3);

    // Friday: three days later. One run, not three, and it starts a new day.
    move('2026-11-13', '10:00');
    await tick(check, w);
    expect(check.calls).toHaveLength(4);
    expect(run('nightly_fake')?.run_day).toBe('2026-11-13');
    await tick(check, w);
    expect(check.calls).toHaveLength(4);
    // Before its time on the next day: nothing.
    move('2026-11-14', '06:00');
    await tick(check, w);
    expect(check.calls).toHaveLength(4);
  });

  it('a budget already spent starts nothing and leaves a cut run where it was', async () => {
    const check = fake('nightly_fake', [{ job: 'scan', kind: 'nightly', at: '07:00' }]);
    await tick(check, wf('nightly_fake'), { sends: 0, perWorkflow: 0, deadlineMs: realNowMs() - 1 });
    expect(check.calls).toHaveLength(0);
    expect(run('nightly_fake')).toBeUndefined();
    // The claim was not taken either, so the next tick with time left runs it.
    await tick(check, wf('nightly_fake'));
    expect(check.calls).toHaveLength(1);
  });

  it('open-hours checks wait for opening', async () => {
    const check = fake('hours_fake', [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }]);
    const w = wf('hours_fake');
    move('2026-11-13', '16:45'); // Friday after closing (16:30)
    await tick(check, w);
    move('2026-11-14', '11:00'); // Saturday
    await tick(check, w);
    expect(check.calls).toHaveLength(0);
    move('2026-11-16', '07:30'); // Monday at opening
    await tick(check, w);
    expect(check.calls).toHaveLength(1);
    move('2026-11-16', '07:44'); // inside the interval
    await tick(check, w);
    expect(check.calls).toHaveLength(1);
    move('2026-11-16', '07:45');
    await tick(check, w);
    expect(check.calls).toHaveLength(2);
    // An error does not make the next tick try again at once: the interval holds from the failed attempt.
  });

  it('an every job runs day or night, at most each interval, and a check with no jobs does nothing', async () => {
    const check = fake('every_fake', [{ job: 'poll', kind: 'every', every_minutes: 60 }]);
    const none = fake('none_fake', []);
    move('2026-11-14', '23:00'); // Saturday night
    await tick(check, wf('every_fake'));
    await tick(none, wf('none_fake'));
    expect(check.calls).toHaveLength(1);
    move('2026-11-14', '23:30');
    await tick(check, wf('every_fake'));
    expect(check.calls).toHaveLength(1);
    move('2026-11-15', '00:00');
    await tick(check, wf('every_fake'));
    expect(check.calls).toHaveLength(2);
    expect(none.calls).toHaveLength(0);
  });

  it('an off workflow does nothing', async () => {
    const check = fake('hours_fake', [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }]);
    await tick(check, wf('hours_fake', { status: 'off' }));
    expect(check.calls).toHaveLength(0);
    expect(run('hours_fake')).toBeUndefined();
    await tick(check, wf('hours_fake'));
    expect(check.calls).toHaveLength(1);
  });

  it('a workflow with no such check, bad settings or an unknown team records its error class and runs nothing', async () => {
    const check = fake('hours_fake', [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }]);
    const engine = createExceptionEngine([check]);
    const go = (w: WorkflowRecord<{ team_key: string }>) => engine.tick(made.deps, w, new Date(realNowMs()), budget(), new AbortController().signal);
    await go(wf('no_such_check'));
    expect(run('no_such_check')?.last_error_class).toBe('unknown_check');
    await go(wf('hours_fake', { settings: { team_key: 'billing', extra: 1 } as never }));
    expect(run('hours_fake')?.last_error_class).toBe('invalid_settings');
    await go(wf('hours_fake', { settings: { team_key: 'no_such_team' } }));
    expect(run('hours_fake')?.last_error_class).toBe('unknown_team');
    expect(check.calls).toHaveLength(0);
    // The settings the scheduler validates with: the only check's own schema.
    expect(engine.settings.safeParse({ team_key: 'billing' }).success).toBe(true);
    expect(engine.settings.safeParse({ team_key: 'billing', extra: 1 }).success).toBe(false);
    expect(settingsOf([check, fake('second', [])]).safeParse({ team_key: 'x' }).success).toBe(true);
  });

  it('a thrown error is recorded by class and logged without its message', async () => {
    class BoomError extends Error {
      override name = 'BoomError';
    }
    const check = fake('hours_fake', [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }], () => new BoomError('Nadia Orvel, Delta Dental'));
    await tick(check, wf('hours_fake'));
    expect(run('hours_fake')).toMatchObject({ last_error_class: 'BoomError', run_done: 1 });
    expect(cap.lines().filter((l) => l.workflow === 'hours_fake')).toEqual([expect.objectContaining({ workflow: 'hours_fake', job: 'scan', err_class: 'BoomError' })]);
    expect(cap.text()).not.toContain('Orvel');
    // It does not try again at once: the interval counts from the failed attempt.
    await tick(check, wf('hours_fake'));
    expect(check.calls).toHaveLength(1);
  });

  it('a run logs one line of counts per job', async () => {
    const check = fake('hours_fake', [{ job: 'scan', kind: 'open_hours', every_minutes: 15 }], () => ({ checked: 7, failed: 2, cleared: 1, more: false }));
    await tick(check, wf('hours_fake'));
    const lines = cap.lines().filter((l) => l.workflow === 'hours_fake');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ workflow: 'hours_fake', job: 'scan', checked: 7, failed: 2, cleared: 1 });
    expect(typeof lines[0]?.ms).toBe('number');
  });

  it('check now runs every job once whatever its schedule, and nothing for an off workflow', async () => {
    const check = fake('mixed_fake', [
      { job: 'scan', kind: 'nightly', at: '19:00' },
      { job: 'poll', kind: 'open_hours', every_minutes: 15 },
    ]);
    move('2026-11-14', '11:00'); // Saturday: closed, and before the nightly time's day claim
    const engineChecks = [check];
    expect(await runCheckNow(made.deps, wf('mixed_fake'), new Date(realNowMs()), new AbortController().signal, engineChecks)).toEqual({ ran: 2 });
    expect(check.calls.map((c) => c.job)).toEqual(['scan', 'poll']);
    expect(await runCheckNow(made.deps, wf('mixed_fake', { status: 'off' }), new Date(realNowMs()), new AbortController().signal, engineChecks)).toEqual({ ran: 0 });
    expect(check.calls).toHaveLength(2);
  });

  it("a request check's figure reads opened this week; a scan check's reads failed", () => {
    addCrmPatient(tmp.db, { id: 'p_x1' });
    const now = move('2026-11-10', '10:00');
    const engine = createExceptionEngine(EXCEPTION_CHECKS);
    // Every check has one item raised today.
    for (const check of EXCEPTION_CHECKS) {
      const row = upsertCheck(tmp.db, { check_key: check.key, ref: 'ref:1', patient_id: 'p_x1', state: 'failed', reason: 'unreachable', checked_at: now.toISOString() });
      raiseException(tmp.db, check, row, { title: 'Item', team_key: 'billing', visitStart: new Date(now.getTime() + 2 * 86_400_000) }, { kind: 'workflow', key: check.key }, now);
    }
    const third = (key: string) => engine.figures?.(tmp.db, wf(key), now)?.[2];
    // The items of these are requests someone made, so each counts as opened, never as failed.
    const requests = [recordsCheck.key, referralCheck.key, contentApprovalCheck.key, reviewReplyApprovalCheck.key];
    for (const key of requests) expect(third(key), key).toEqual({ value: '1', label: 'opened this week' });
    // The rest are scans: the figure is the failures out of what was checked. A check that counts its own table (`live`) is left out.
    for (const check of EXCEPTION_CHECKS.filter((c) => !requests.includes(c.key) && !c.live)) expect(third(check.key), check.key).toEqual({ value: '1 of 1', label: 'failed' });
    expect(EXCEPTION_CHECKS.length - requests.length).toBeGreaterThan(0);
  });
});
