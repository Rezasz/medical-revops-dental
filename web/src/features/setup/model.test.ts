import type { ChecklistStepView, SetupChecklist } from '@contracts';
import { describe, expect, it } from 'vitest';
import { eyebrow, progressText, shouldRefresh, stepState } from './model';

// Invented fixtures: a step's own numbers are written here, never read back from the module under test.
const step = (n: number, done: number, total: number): ChecklistStepView => ({
  id: 'channels',
  n,
  title: `Step ${n}`,
  blurb: 'A blurb.',
  items: [],
  done,
  total,
});
const checklist = (done: number, total: number): SetupChecklist => ({ steps: [], done, total, next: null });

describe('the setup checklist page model', () => {
  it('progressText writes done and total as 16/20', () => {
    expect(progressText({ done: 16, total: 20 })).toBe('16/20');
    expect(progressText({ done: 0, total: 20 })).toBe('0/20');
    expect(progressText({ done: 20, total: 20 })).toBe('20/20');
  });

  it('eyebrow writes SETUP · 16 OF 20 DONE', () => {
    expect(eyebrow(checklist(16, 20))).toBe('SETUP · 16 OF 20 DONE');
    expect(eyebrow(checklist(0, 20))).toBe('SETUP · 0 OF 20 DONE');
  });

  it('stepState: the first step not done is current, later ones are todo, finished ones are done', () => {
    const steps = [step(1, 5, 5), step(2, 3, 5), step(3, 0, 4), step(4, 4, 4)];
    expect(steps.map((s) => stepState(s, steps))).toEqual(['done', 'current', 'todo', 'done']);
    // Alone, an unfinished step is the first one not done.
    expect(stepState(step(2, 3, 5))).toBe('current');
    expect(stepState(step(2, 5, 5))).toBe('done');
    // A step whose counted items are all done, or that counts none, is done.
    expect(stepState(step(5, 0, 0))).toBe('done');
  });

  it('stepState: when every step is done none is current', () => {
    const steps = [step(1, 5, 5), step(2, 4, 4)];
    expect(steps.map((s) => stepState(s, steps))).toEqual(['done', 'done']);
  });

  it('shouldRefresh waits for 30 000 ms: 29 999 is too soon, 30 000 is due', () => {
    expect(shouldRefresh(1_000, 1_000 + 29_999)).toBe(false);
    expect(shouldRefresh(1_000, 1_000 + 30_000)).toBe(true);
    expect(shouldRefresh(1_000, 1_000 + 30_001)).toBe(true);
  });
});
