// The checklist page's and the sidebar card's pure parts (plan FD-81).

import type { ChecklistStepView, SetupChecklist } from '@contracts';

/** "16/20": counted items done over counted items. */
export function progressText(c: Pick<SetupChecklist, 'done' | 'total'>): string {
  return `${c.done}/${c.total}`;
}

/** The page's eyebrow, "SETUP · 16 OF 20 DONE". */
export function eyebrow(c: SetupChecklist): string {
  return `SETUP · ${c.done} OF ${c.total} DONE`;
}

/**
 * done: every counted item of the step is done (a step that counts none is done too); current: the first step not
 * done among `steps`; todo: any later one. Given no `steps`, an unfinished step is the first one not done.
 */
export function stepState(s: ChecklistStepView, steps: readonly ChecklistStepView[] = [s]): 'done' | 'current' | 'todo' {
  if (s.done >= s.total) return 'done';
  return steps.find((x) => x.done < x.total) === s ? 'current' : 'todo';
}

/** How often the sidebar card asks again on a route change. */
const REFRESH_MS = 30_000;

/** True once 30 000 ms have passed since the last fetch. */
export function shouldRefresh(lastMs: number, nowMs: number): boolean {
  return nowMs - lastMs >= REFRESH_MS;
}
