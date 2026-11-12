import type { GateBlock, GateReason, LanguageStatus, LanguageSuite, TestRunView } from '@contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { gateText, refusalText, runLink, suiteChip } from './languages';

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

// The clock the chips are read against is passed in, and every run's time is written from it.
const NOW = new Date('2026-11-12T17:00:00.000Z');
const HOURS_AGO = (h: number): string => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const FP = 'f'.repeat(64);

const run = (over: Partial<TestRunView> = {}): TestRunView => ({
  id: 1,
  suite_id: 7,
  state: 'passed',
  stop_reason: null,
  model: 'openai:gpt-test',
  setup_fingerprint: FP,
  cases_total: 6,
  cases_passed: 6,
  cases_failed: 0,
  cases_error: 0,
  tokens: 0,
  started_at: HOURS_AGO(3),
  finished_at: HOURS_AGO(2),
  ...over,
});
const suiteOf = (over: Partial<LanguageSuite> = {}): LanguageSuite => ({
  id: 7,
  name: 'Spanish basics',
  cases: 6,
  has_emergency: true,
  has_money: true,
  latest: run(),
  current: true,
  ...over,
});
const status = (over: Partial<LanguageStatus> = {}): LanguageStatus => ({
  code: 'es',
  name: 'Spanish',
  on: false,
  covered: true,
  suites: [suiteOf()],
  blocked: null,
  ...over,
});
const blocked = (reason: GateReason, over: Partial<GateBlock> = {}): LanguageStatus =>
  status({ blocked: { reason, suite_id: 7, suite: 'Spanish basics', passed: null, total: null, ...over } });

describe('the language gate text', () => {
  it('gate text for each reason, ready and on', () => {
    const lead = "Spanish can't be switched on yet: ";
    const cases: [string, LanguageStatus, string][] = [
      ['not_covered', status({ code: 'fa', name: 'Farsi', covered: false, suites: [], blocked: { reason: 'not_covered', suite_id: null, suite: null, passed: null, total: null } }),
        "Farsi can't be switched on yet: the code guardrails don't cover Farsi yet. A developer adds its word lists first."],
      ['no_suite', blocked('no_suite', { suite_id: null, suite: null }), `${lead}there is no Spanish test suite. Create one tagged Spanish in Tests.`],
      ['suite_too_small', blocked('suite_too_small'), `${lead}“Spanish basics” needs at least 5 cases, including an emergency and a money question.`],
      ['never_run', blocked('never_run'), `${lead}“Spanish basics” hasn't been run yet.`],
      ['running', blocked('running', { passed: 2, total: 6 }), `${lead}“Spanish basics” is running now. Check back when it finishes.`],
      ['failing', blocked('failing', { passed: 4, total: 6 }), `${lead}“Spanish basics” failed its last run (4/6).`],
      ['stale', blocked('stale', { passed: 6, total: 6 }), `${lead}the setup changed since “Spanish basics” last passed. Run it again.`],
    ];
    for (const [reason, s, text] of cases) expect(gateText(s), reason).toBe(text);

    // Ready: off, and nothing blocks it. Each tagged suite is named with its latest run's counts.
    expect(gateText(status())).toBe('Ready to switch on — “Spanish basics” passed 6/6 on this setup.');
    expect(
      gateText(status({ suites: [suiteOf(), suiteOf({ id: 8, name: 'Spanish money', latest: run({ id: 2, suite_id: 8, cases_total: 5, cases_passed: 5 }) })] })),
    ).toBe('Ready to switch on — “Spanish basics” passed 6/6, “Spanish money” passed 5/5 on this setup.');

    // On: the chips say the rest, whatever the gate would say now.
    expect(gateText(status({ on: true }))).toBe('On.');
    expect(gateText(status({ on: true, blocked: { reason: 'no_suite', suite_id: null, suite: null, passed: null, total: null } }))).toBe('On.');
  });

  it('shows a stale suite as stale and never as failing, and a failing one with its counts', () => {
    expect(gateText(blocked('stale', { passed: 3, total: 6 }))).not.toContain('failed');
    expect(gateText(blocked('stale', { passed: 3, total: 6 }))).not.toContain('3/6');
    expect(gateText(blocked('failing', { passed: 0, total: 6 }))).toContain('(0/6)');
  });

  it('run links point at the blocking suite', () => {
    expect(runLink(blocked('never_run'))).toEqual({ label: 'Run Spanish basics', path: '/assistant/tests?suite=7' });
    expect(runLink(blocked('stale', { suite_id: 12, suite: 'Spanish money' }))).toEqual({ label: 'Run Spanish money', path: '/assistant/tests?suite=12' });
    expect(runLink(blocked('suite_too_small', { suite_id: 9, suite: 'Short pack' }))).toEqual({ label: 'Run Short pack', path: '/assistant/tests?suite=9' });
    // No suite to point at: the Tests page itself.
    expect(runLink(blocked('no_suite', { suite_id: null, suite: null }))).toEqual({ label: 'Open Tests', path: '/assistant/tests' });
    // Nothing to do in Tests for a language the code does not cover, one that is ready, or one that is on.
    expect(runLink(status({ code: 'fa', name: 'Farsi', covered: false, blocked: { reason: 'not_covered', suite_id: null, suite: null, passed: null, total: null } }))).toBeNull();
    expect(runLink(status())).toBeNull();
    expect(runLink(status({ on: true, blocked: { reason: 'never_run', suite_id: 7, suite: 'Spanish basics', passed: null, total: null } }))).toBeNull();
  });

  it("a tagged suite's chip is FD-42's, read against the setup it passed on", () => {
    expect(suiteChip(suiteOf(), NOW)).toEqual({ text: 'Passed 6/6 · 2h ago', tone: 'green' });
    expect(suiteChip(suiteOf({ current: false }), NOW)).toEqual({ text: 'Setup changed since it passed', tone: 'orange' });
    expect(suiteChip(suiteOf({ latest: null, current: false }), NOW)).toEqual({ text: 'Not run', tone: 'muted' });
    expect(suiteChip(suiteOf({ latest: run({ state: 'failed', cases_passed: 4, cases_failed: 2 }) }), NOW)).toEqual({ text: 'Failed 4/6 · 2h ago', tone: 'red' });
    expect(suiteChip(suiteOf({ latest: run({ state: 'running', finished_at: null, cases_passed: 1 }), current: true }), NOW)).toEqual({ text: 'Running 1/6…', tone: 'navy' });
  });

  it('a refused switch says why in the gate text, even for a language that read as on a moment ago', () => {
    expect(refusalText(blocked('failing', { passed: 4, total: 6 }))).toBe("Spanish can't be switched on yet: “Spanish basics” failed its last run (4/6).");
    expect(refusalText({ ...blocked('stale', { passed: 6, total: 6 }), on: true })).toContain('the setup changed since “Spanish basics” last passed');
    // The gate cleared between the refusal and the read, or the read found nothing: no reason to give, so none is made up.
    expect(refusalText(status())).toBe("Spanish couldn't be switched on just now. Try again.");
    expect(refusalText(undefined)).toBe("That language couldn't be switched on just now. Try again.");
  });
});

describe('the server clock in the language chips', () => {
  it("a suite's run age reads from the server's now", () => {
    serverTwoDaysAhead();
    expect(suiteChip(suiteOf({ latest: run({ finished_at: '2026-11-11T15:00:00.000Z' }) }))).toEqual({ text: 'Passed 6/6 · 2h ago', tone: 'green' });
  });
});
