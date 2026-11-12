import type { RunRow, RunState } from '@contracts';
import { describe, expect, it } from 'vitest';
import { endedLine, exitWords, filtersFromSearch, outcomeLine, RUN_FILTERS, runActions, runDate, runsQuery, searchFromFilters, stopConfirm, withRow } from './runs';

const row = (over: Partial<RunRow> = {}): RunRow => ({
  id: 7,
  patient_id: 'p7',
  conversation_id: null,
  name: 'Riley Chen',
  step_id: 's2',
  step_label: null,
  state: 'active',
  next_due_at: '2026-11-12T17:00:00.000Z',
  next_action: 'Send a message',
  exit_reason: null,
  goal: null,
  goal_at: null,
  started_at: '2026-11-01T17:00:00.000Z',
  ended_at: null,
  ...over,
});

describe('run filters', () => {
  it('filters become the runs query', () => {
    expect(RUN_FILTERS.map((f) => [f.id, f.label])).toEqual([['active', 'Active'], ['paused', 'Paused'], ['exited', 'Exited'], ['completed', 'Completed']]);
    expect(runsQuery({ state: 'active' })).toEqual({ state: 'active' });
    expect(runsQuery({ state: 'paused', step: 's3' })).toEqual({ state: 'paused', step: 's3' });
    // The exit reason is a filter of Exited only.
    expect(runsQuery({ state: 'exited', step: 's1', exit: 'opted_out' })).toEqual({ state: 'exited', step: 's1', exit: 'opted_out' });
    expect(runsQuery({ state: 'active', exit: 'opted_out' })).toEqual({ state: 'active' });
    expect(runsQuery({ state: 'completed', exit: 'booked' })).toEqual({ state: 'completed' });
    // Nothing undefined is left in the query.
    expect(Object.keys(runsQuery({ state: 'active' }))).toEqual(['state']);
  });

  it('the filters live in the URL: read with a default and checked, written without the defaults', () => {
    const read = (q: string) => filtersFromSearch(new URLSearchParams(q));
    expect(read('tab=runs')).toEqual({ state: 'active' });
    expect(read('tab=runs&state=exited&step=s2&exit=opted_out')).toEqual({ state: 'exited', step: 's2', exit: 'opted_out' });
    // A value the server would refuse never reaches it.
    expect(read('state=bogus&step=zz&exit=nope')).toEqual({ state: 'active' });
    expect(read('state=paused&exit=opted_out')).toEqual({ state: 'paused' });
    expect(read('state=exited&exit=bogus')).toEqual({ state: 'exited' });
    expect(searchFromFilters({ state: 'active' })).toBe('tab=runs');
    expect(searchFromFilters({ state: 'paused' })).toBe('tab=runs&state=paused');
    expect(searchFromFilters({ state: 'exited', step: 's2', exit: 'opted_out' })).toBe('tab=runs&state=exited&step=s2&exit=opted_out');
    for (const f of RUN_FILTERS) for (const step of [undefined, 's9']) {
      const filters = { state: f.id as RunState, ...(step ? { step } : {}) };
      expect(filtersFromSearch(new URLSearchParams(searchFromFilters(filters)))).toEqual(filters);
    }
  });
});

describe('exit words', () => {
  it('exit words, with the goal when there is one', () => {
    expect(exitWords('opted_out', null)).toBe('Opted out');
    expect(exitWords('not_eligible', null)).toBe('No longer due');
    expect(exitWords('exhausted', null)).toBe('Ran out of steps');
    expect(exitWords('stopped', null)).toBe('Stopped');
    expect(exitWords('replied', null)).toBe('Replied');
    expect(exitWords('booked', null)).toBe('Booked');
    expect(exitWords('booked', 'booked')).toBe('Booked');
    expect(exitWords('paid', 'paid')).toBe('Paid');
    expect(exitWords('treatment_scheduled', 'treatment_scheduled')).toBe('Treatment scheduled');
    // A run that reached its goal reads by the goal, whatever else is recorded as its end.
    expect(exitWords('replied', 'booked')).toBe('Booked');
    expect(exitWords('exhausted', 'paid')).toBe('Paid');
  });

  it('the outcome column: the word, with the goal date when there is one; nothing for a run still going', () => {
    expect(outcomeLine(row({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_at: '2026-11-09T18:00:00.000Z', ended_at: '2026-11-09T18:00:00.000Z' }))).toBe('Booked · Nov 9');
    expect(outcomeLine(row({ state: 'exited', exit_reason: 'opted_out', ended_at: '2026-11-09T18:00:00.000Z' }))).toBe('Opted out');
    expect(outcomeLine(row({ state: 'completed', exit_reason: 'exhausted', ended_at: '2026-11-09T18:00:00.000Z' }))).toBe('Ran out of steps');
    expect(outcomeLine(row({ state: 'exited', exit_reason: null }))).toBe('Exited');
    expect(outcomeLine(row({ state: 'completed', exit_reason: null }))).toBe('Finished');
    expect(outcomeLine(row())).toBeNull();
    expect(outcomeLine(row({ state: 'paused', next_action: 'Paused' }))).toBeNull();
  });

  it('dates are Phoenix days: "Nov 9", and Ended on the exited and completed rows only', () => {
    // 02:00 UTC on the 10th is still the 9th in Phoenix (UTC-7).
    expect(runDate('2026-11-10T02:00:00.000Z')).toBe('Nov 9');
    expect(runDate('2026-11-10T08:00:00.000Z')).toBe('Nov 10');
    expect(endedLine(row({ state: 'exited', ended_at: '2026-11-10T02:00:00.000Z' }))).toBe('Ended Nov 9');
    expect(endedLine(row({ state: 'completed', ended_at: '2026-11-10T08:00:00.000Z' }))).toBe('Ended Nov 10');
    expect(endedLine(row({ state: 'active' }))).toBeNull();
    expect(endedLine(row({ state: 'paused', ended_at: '2026-11-10T08:00:00.000Z' }))).toBeNull();
    expect(endedLine(row({ state: 'exited', ended_at: null }))).toBeNull();
  });
});

describe('run actions', () => {
  it('staff may pause and stop, only admins resume, and each action only from its state', () => {
    const states: RunState[] = ['active', 'paused', 'exited', 'completed'];
    const by = (admin: boolean) => Object.fromEntries(states.map((s) => [s, runActions(row({ state: s }), admin)]));
    expect(by(false)).toEqual({ active: ['pause', 'stop'], paused: ['stop'], exited: [], completed: [] });
    expect(by(true)).toEqual({ active: ['pause', 'stop'], paused: ['resume', 'stop'], exited: [], completed: [] });
    // No state offers a staff member Resume, and a finished run offers nothing to anyone.
    for (const s of states) expect(runActions(row({ state: s }), false)).not.toContain('resume');
    for (const admin of [false, true]) for (const s of ['exited', 'completed'] as const) expect(runActions(row({ state: s }), admin)).toEqual([]);
  });
});

describe('words and rows', () => {
  it('Stop names the workflow and the first name the row already holds', () => {
    expect(stopConfirm('Recall', 'Riley Chen')).toBe("Stop Recall for Riley? They won't get more messages from it.");
    expect(stopConfirm('Recall', 'Cher')).toBe("Stop Recall for Cher? They won't get more messages from it.");
    expect(stopConfirm('Recall', null)).toBe("Stop Recall for this patient? They won't get more messages from it.");
    expect(stopConfirm('Recall', '  ')).toBe("Stop Recall for this patient? They won't get more messages from it.");
  });

  it('an action\'s answer replaces its row in place, keeping the order; a row that is not there is left out', () => {
    const rows = [row({ id: 9 }), row({ id: 8 }), row({ id: 7 })];
    const after = withRow(rows, row({ id: 8, state: 'paused', next_action: 'Paused' }));
    expect(after.map((r) => [r.id, r.state])).toEqual([[9, 'active'], [8, 'paused'], [7, 'active']]);
    expect(rows[1]?.state).toBe('active');
    expect(withRow(rows, row({ id: 99 })).map((r) => r.id)).toEqual([9, 8, 7]);
  });
});
