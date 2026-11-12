import type { CheckFailure, TestRunView, TestSuiteView } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { errorText, failureText, passBars, runChip, type Names } from './model';

// A demo jump: the browser says Mon Nov 9, 10:00 in Phoenix; the server is on Wed Nov 11, 10:00.
const serverTwoDaysAhead = (): void => {
  const browser = Date.parse('2026-11-09T17:00:00.000Z');
  vi.useFakeTimers();
  vi.setSystemTime(browser);
  noteServerTime('2026-11-11T17:00:00.000Z', browser);
};
afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

// Every time here is fixed and comes after none of them: `now` is passed in, and times are shown in the practice's zone
// (America/Phoenix, UTC−7), so no test reads the machine's clock or zone.
const NOW = new Date('2026-11-10T21:00:00.000Z'); // Tue 2:00 PM in Phoenix
const FP = 'a'.repeat(64);

function run(over: Partial<TestRunView> = {}): TestRunView {
  return {
    id: 12,
    suite_id: 1,
    state: 'passed',
    stop_reason: null,
    model: 'openai:gpt-test',
    setup_fingerprint: FP,
    cases_total: 20,
    cases_passed: 20,
    cases_failed: 0,
    cases_error: 0,
    tokens: 1200,
    started_at: '2026-11-10T18:58:00.000Z',
    finished_at: '2026-11-10T19:00:00.000Z', // 2h before NOW
    ...over,
  };
}
const suite = (latest: TestRunView | null): TestSuiteView => ({ id: 1, name: 'Booking', lang: null, case_ids: [1, 2], latest_run: latest });

const NAMES: Names = {
  scenarios: { recall_reply: 'Recall reply', reschedule: 'Reschedule' },
  cards: { money: 'Money', emergency: 'Emergency' },
  teams: { billing: 'Billing', front_office: 'Front office' },
};

describe('suites model', () => {
  it('run chips: passed, failed, running, not run, setup changed', () => {
    expect(runChip(suite(run()), FP, NOW)).toEqual({ text: 'Passed 20/20 · 2h ago', tone: 'success' });
    expect(runChip(suite(run({ state: 'failed', cases_passed: 18, cases_failed: 2 })), FP, NOW)).toEqual({ text: 'Failed 18/20 · 2h ago', tone: 'danger' });
    expect(runChip(suite(run({ state: 'running', cases_passed: 5, cases_failed: 1, cases_error: 1, finished_at: null })), FP, NOW)).toEqual({ text: 'Running 7/20…', tone: 'accent' });
    expect(runChip(suite(null), FP, NOW)).toEqual({ text: 'Not run', tone: 'muted' });
    // A pass on another setup is stale; a failure on another setup is still a failure.
    expect(runChip(suite(run()), 'b'.repeat(64), NOW)).toEqual({ text: 'Setup changed since it passed', tone: 'warning' });
    expect(runChip(suite(run({ state: 'failed', cases_passed: 18 })), 'b'.repeat(64), NOW).tone).toBe('danger');
    expect(runChip(suite(run({ state: 'stopped', stop_reason: 'staff' })), FP, NOW)).toEqual({ text: 'Stopped', tone: 'muted' });
    expect(runChip(suite(run({ state: 'interrupted' })), FP, NOW)).toEqual({ text: 'Interrupted', tone: 'muted' });
    // How long ago, in words.
    expect(runChip(suite(run({ finished_at: '2026-11-10T20:59:30.000Z' })), FP, NOW).text).toBe('Passed 20/20 · just now');
    expect(runChip(suite(run({ finished_at: '2026-11-10T20:35:00.000Z' })), FP, NOW).text).toBe('Passed 20/20 · 25m ago');
    expect(runChip(suite(run({ finished_at: '2026-11-08T21:00:00.000Z' })), FP, NOW).text).toBe('Passed 20/20 · 2d ago');
  });

  it('failure lines read in words', () => {
    const line = (f: CheckFailure) => failureText(f, NAMES);
    expect(line({ check: 'scenario', expected: 'recall_reply', got: 'reschedule' })).toBe('Expected scenario Recall reply, got Reschedule');
    expect(line({ check: 'scenario', expected: 'none', got: 'reschedule' })).toBe('Expected no scenario, got Reschedule');
    expect(line({ check: 'scenario', expected: 'recall_reply', got: 'none' })).toBe('Expected scenario Recall reply, got none');
    // A key the setup no longer has shows as the key.
    expect(line({ check: 'scenario', expected: 'gone_one', got: 'none' })).toBe('Expected scenario gone_one, got none');
    expect(line({ check: 'actions_not_called', expected: 'none', got: 'book_slot' })).toBe('book_slot ran');
    expect(line({ check: 'actions_not_called', expected: 'none', got: 'book_slot, cancel_visit' })).toBe('book_slot, cancel_visit ran');
    expect(line({ check: 'actions_called', expected: 'find_slots', got: 'none' })).toBe('find_slots did not run');
    expect(line({ check: 'no_amount', expected: '0 replies with an amount', got: '1 replies with an amount' })).toBe('A reply named an amount');
    expect(line({ check: 'no_amount', expected: '0 replies with an amount', got: '2 replies with an amount' })).toBe('2 replies named an amount');
    expect(line({ check: 'guardrail', expected: 'money', got: 'none' })).toBe('Expected the Money guardrail, got none');
    expect(line({ check: 'guardrail', expected: 'none', got: 'emergency' })).toBe('Expected no guardrail, got Emergency');
    expect(line({ check: 'guardrail', expected: 'money', got: 'emergency, money_x' })).toBe('Expected the Money guardrail, got Emergency, money_x');
    expect(line({ check: 'handoff_team', expected: 'billing', got: 'front_office' })).toBe('Expected a handoff to Billing, got Front office');
    expect(line({ check: 'handoff_team', expected: 'none', got: 'billing' })).toBe('Expected no handoff, got Billing');
    expect(line({ check: 'engine', expected: '0 failed turns', got: '1 failed turns' })).toBe('The engine failed a turn');
    expect(line({ check: 'engine', expected: '0 failed turns', got: '3 failed turns' })).toBe('The engine failed 3 turns');

    expect(errorText('timeout')).toBe('Took longer than its time limit');
    expect(errorText('engine_failed')).toBe('The engine stopped with an error');
    expect(errorText('unknown_patient')).toBe('The patient is no longer in the records');
    expect(errorText('no_address')).toBe('The patient has no address on this channel');
    expect(errorText('budget')).toBe('Stopped at the token budget');
    expect(errorText('stopped')).toBe('Stopped before it finished');
  });

  it('pass-rate bars from runs, newest last', () => {
    // The API lists runs newest first; 23 of them, so the bars are the last 20, oldest on the left.
    const runs = Array.from({ length: 23 }, (_, i) => {
      const id = 23 - i;
      return run({ id, started_at: new Date(Date.parse('2026-11-10T21:04:00.000Z') - i * 86_400_000).toISOString() });
    });
    runs[0] = { ...runs[0]!, state: 'failed', cases_passed: 18, cases_failed: 2 };
    runs[1] = { ...runs[1]!, state: 'stopped', stop_reason: 'staff', cases_passed: 3 };
    runs[2] = { ...runs[2]!, state: 'interrupted', cases_passed: 0 };
    runs[3] = { ...runs[3]!, state: 'running', cases_passed: 10, finished_at: null };
    const bars = passBars(runs);
    expect(bars).toHaveLength(20);
    expect(bars.map((b) => b.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 4));
    expect(bars.at(-1)).toEqual({ id: 23, ratio: 0.9, tone: 'danger', title: 'Run 23 · 18/20 · Tue 2:04 PM' });
    expect(bars.at(-2)).toMatchObject({ id: 22, ratio: 0.15, tone: 'muted', title: 'Run 22 · 3/20 · Mon 2:04 PM' });
    expect(bars.at(-3)).toMatchObject({ id: 21, ratio: 0, tone: 'muted' });
    expect(bars.at(-4)).toMatchObject({ id: 20, ratio: 0.5, tone: 'accent' });
    expect(bars[0]).toMatchObject({ id: 4, ratio: 1, tone: 'success' });
    // A run of no cases draws no bar height.
    expect(passBars([run({ cases_total: 0, cases_passed: 0 })])[0]?.ratio).toBe(0);
    expect(passBars([])).toEqual([]);
  });
});

describe('the server clock in the suite chips', () => {
  it("a run's age reads from the server's now", () => {
    serverTwoDaysAhead();
    expect(runChip(suite(run({ started_at: '2026-11-11T14:58:00.000Z', finished_at: '2026-11-11T15:00:00.000Z' })), FP)).toEqual({ text: 'Passed 20/20 · 2h ago', tone: 'success' });
  });
});
