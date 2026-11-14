import type { ResetStep } from '../contracts.js';
import type { Db } from '../db/core.js';

// The step of the demo reset this process is running, per database (FD-87). It is a leaf: night.ts and history/run.ts
// read it to refuse a start during a reset, and reset.ts writes it, so none of them imports another and no cycle forms.
// A stored `running` that is not in here was a process that ended.

const steps = new WeakMap<Db, ResetStep>();

/** The step a reset is at on this database, or undefined when none runs. */
export function resetStepOf(db: Db): ResetStep | undefined {
  return steps.get(db);
}

export function setResetStep(db: Db, step: ResetStep): void {
  steps.set(db, step);
}

export function clearResetStep(db: Db): void {
  steps.delete(db);
}
