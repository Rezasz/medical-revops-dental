import type { CompareView, TestResultView, TestRunView, TestTurn } from '@contracts';
import { describe, expect, it } from 'vitest';
import { header, phase, polls, rows, type Phase } from './compare-model';

const FP = 'f'.repeat(64);
const NOW0 = '2026-11-14T17:00:00.000Z';

function run(id: number, model: string, over: Partial<TestRunView> = {}): TestRunView {
  return {
    id,
    suite_id: 1,
    state: 'passed',
    stop_reason: null,
    model,
    setup_fingerprint: FP,
    cases_total: 4,
    cases_passed: 3,
    cases_failed: 1,
    cases_error: 0,
    tokens: 1000,
    started_at: NOW0,
    finished_at: NOW0,
    ...over,
  };
}

const turn = (reply: string | null, latency_ms: number, tin: number | null, tout: number | null): TestTurn => ({
  input: 'q',
  reply,
  outcome: 'replied',
  steps: [],
  tokens_in: tin,
  tokens_out: tout,
  latency_ms,
});

function result(case_id: number, outcome: TestResultView['outcome'], turns: TestTurn[] | null): TestResultView {
  return { case_id, case_title: `Case ${case_id}`, outcome, failures: [], error_code: null, turns };
}

const view = (over: Partial<CompareView> = {}): CompareView => ({
  id: 7,
  suite_id: 1,
  a: run(1, 'openai:model-a'),
  b: run(2, 'deepinfra:model-b', { cases_passed: 4, cases_failed: 0, tokens: 1500 }),
  created_at: NOW0,
  model_b: 'deepinfra:model-b',
  cases: [],
  ...over,
});

describe('the comparison view', () => {
  it('header figures and the better side; rows pair by case', () => {
    const v = view({
      cases: [
        // a: 100 + 300 ms, replies "one"/"two" (last wins), tokens 10+5 and 20+0 = 35; b: 50 ms
        { case_id: 11, case_title: 'Asks the hours', a: result(11, 'passed', [turn('one', 100, 10, 5), turn('two', 300, 20, null)]), b: result(11, 'passed', [turn('Open nine to five', 50, 8, 4)]) },
        // a pruned (turns null), b a failure with no reply
        { case_id: 12, case_title: 'Asks about parking', a: result(12, 'passed', null), b: result(12, 'failed', [turn(null, 150, null, null)]) },
        // b has no result at all
        { case_id: 13, case_title: 'Asks to cancel', a: result(13, 'error', [turn('x', 700, 1, 1)]), b: null },
      ],
    });

    const h = header(v);
    // pass rate is the run's own counts: 3/4 against 4/4
    expect(h.a.passRate).toBe(0.75);
    expect(h.b?.passRate).toBe(1);
    // a's cases with turns: 400 and 700 ms, median 550; b's: 50 and 150, median 100
    expect(h.a.medianMs).toBe(550);
    expect(h.b?.medianMs).toBe(100);
    expect(h.a.tokens).toBe(1000);
    expect(h.b?.tokens).toBe(1500);
    // b passes more and is faster, a used fewer tokens
    expect(h.better).toEqual({ passRate: 'b', medianMs: 'b', tokens: 'a' });

    const r = rows(v);
    expect(r.map((x) => [x.caseId, x.title])).toEqual([
      [11, 'Asks the hours'],
      [12, 'Asks about parking'],
      [13, 'Asks to cancel'],
    ]);
    expect(r[0]?.a).toMatchObject({ reply: 'two', latencyMs: 400, tokens: 35 });
    expect(r[0]?.b).toMatchObject({ reply: 'Open nine to five', latencyMs: 50, tokens: 12 });
    expect(r[0]?.differs).toBe(false);
    // a pruned side shows no figures; a reply-less turn shows no reply; a null token pair stays null
    expect(r[1]?.a).toMatchObject({ reply: null, latencyMs: null, tokens: null });
    expect(r[1]?.b).toMatchObject({ reply: null, latencyMs: 150, tokens: null });
    expect(r[1]?.differs).toBe(true);
    // a side without a result is null, not a blank cell
    expect(r[2]?.b).toBeNull();
    expect(r[2]?.differs).toBe(true);
  });

  it('a tie, or a run still going, names no better side', () => {
    const tie = view({ b: run(2, 'deepinfra:model-b') });
    expect(header(tie).better).toEqual({ passRate: null, medianMs: null, tokens: null });
    const going = view({ b: run(2, 'deepinfra:model-b', { state: 'running', cases_passed: 4, cases_failed: 0, tokens: 1 }) });
    expect(header(going).better).toEqual({ passRate: null, medianMs: null, tokens: null });
    const second = view({ b: null });
    expect(header(second).b).toBeNull();
    expect(header(second).better).toEqual({ passRate: null, medianMs: null, tokens: null });
  });
});

describe('where a comparison stands', () => {
  const A_ENDED = Date.parse(NOW0);
  const noB = (over: Partial<TestRunView> = {}): CompareView => view({ b: null, a: run(1, 'openai:model-a', over) });

  it('a is running, b is running or both are done', () => {
    expect(phase(view({ a: run(1, 'openai:model-a', { state: 'running' }), b: null }), A_ENDED)).toBe('running_a');
    // a running wins even when a b row is somehow there
    expect(phase(view({ a: run(1, 'openai:model-a', { state: 'running' }) }), A_ENDED)).toBe('running_a');
    expect(phase(view({ b: run(2, 'deepinfra:model-b', { state: 'running' }) }), A_ENDED)).toBe('running_b');
    for (const state of ['passed', 'failed', 'stopped', 'interrupted'] as const) {
      expect(phase(view({ b: run(2, 'deepinfra:model-b', { state }) }), A_ENDED), state).toBe('done');
    }
  });

  it('b has 30 seconds to start after a settled, and never started when a stopped', () => {
    for (const state of ['passed', 'failed'] as const) {
      expect(phase(noB({ state }), A_ENDED), state).toBe('starting_b');
      expect(phase(noB({ state }), A_ENDED + 29_999), `${state} at 29.999 s`).toBe('starting_b');
      expect(phase(noB({ state }), A_ENDED + 30_000), `${state} at 30 s`).toBe('b_not_started');
    }
    for (const state of ['stopped', 'interrupted'] as const) {
      expect(phase(noB({ state }), A_ENDED), state).toBe('b_not_started');
    }
    // Without a finish time the grace runs from the comparison's creation.
    const unfinished = view({ b: null, a: run(1, 'openai:model-a', { finished_at: null }), created_at: '2026-11-14T16:59:40.000Z' });
    expect(phase(unfinished, A_ENDED)).toBe('starting_b');
    expect(phase(view({ ...unfinished, created_at: '2026-11-14T16:59:29.000Z' }), A_ENDED)).toBe('b_not_started');
  });

  it('the page polls while a run is going or b is about to start', () => {
    const phases: Phase[] = ['running_a', 'starting_b', 'running_b', 'done', 'b_not_started'];
    expect(phases.map(polls)).toEqual([true, true, true, false, false]);
  });
});
