// When a cadence's steps are due (spec §6.5 "Timing"). Pure: the caller passes now, the last send and inbound, and the
// steps already done. A day step is due at anchor + day at its time (default 10:00) on the practice's wall clock; an
// hours step that many hours after the instant. A step waits a quiet gap after the last send and the last inbound.

import { PRACTICE_TIME_ZONE, type CadenceStep, type PracticeProfile } from '../contracts.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DEFAULT_AT = '10:00';
/** Catch-up and resume never send a step first due more than this long ago. */
export const CATCH_UP_MS = 7 * DAY;

export interface PlanFacts {
  now: Date;
  lastSentAt: Date | null;
  lastInboundAt: Date | null;
  profile: PracticeProfile;
  /** step ids this run already passed: a run never gets the same step id twice */
  done?: readonly string[];
}

export const isDateAnchor = (anchor: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(anchor);

/** The quiet gap after a send or an inbound: 3 days for date anchors, 24 hours for instant anchors. */
export const gapMs = (anchor: string): number => (isDateAnchor(anchor) ? 3 * DAY : 24 * HOUR);

const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** A step's offset from the anchor in minutes: the order steps run in, and a run's `last_offset`. */
export function offsetOf(step: CadenceStep): number {
  const t = step.timing;
  return 'hours' in t ? t.hours * 60 : t.day * 1440 + minutesOf(t.at ?? DEFAULT_AT);
}

export function stepDueAt(step: CadenceStep, anchor: string, _profile: PracticeProfile): Date {
  const t = step.timing;
  const date = isDateAnchor(anchor) ? anchor : localParts(new Date(anchor), PRACTICE_TIME_ZONE).date;
  if ('hours' in t) {
    const base = isDateAnchor(anchor) ? zonedInstant(date, '00:00', PRACTICE_TIME_ZONE) : new Date(anchor);
    return new Date(base.getTime() + t.hours * HOUR);
  }
  return zonedInstant(addDays(date, t.day), t.at ?? DEFAULT_AT, PRACTICE_TIME_ZONE);
}

/** max(due, last send + gap, last inbound + gap) */
function dueWithGaps(step: CadenceStep, anchor: string, p: PlanFacts): Date {
  const gap = gapMs(anchor);
  let due = stepDueAt(step, anchor, p.profile).getTime();
  if (p.lastSentAt) due = Math.max(due, p.lastSentAt.getTime() + gap);
  if (p.lastInboundAt) due = Math.max(due, p.lastInboundAt.getTime() + gap);
  return new Date(due);
}

/** The steps after `lastOffset` not yet done, in offset order. */
function ahead(steps: CadenceStep[], lastOffset: number | null, done: readonly string[] = []): CadenceStep[] {
  return [...steps]
    .sort((a, b) => offsetOf(a) - offsetOf(b))
    .filter((s) => (lastOffset === null || offsetOf(s) > lastOffset) && !done.includes(s.id));
}

/** The step after `lastOffset` (an edit re-plans by it), with its due time; null when none is left. */
export function nextStep(steps: CadenceStep[], lastOffset: number | null, anchor: string, p: PlanFacts): { step_id: string; due_at: Date } | null {
  const step = ahead(steps, lastOffset, p.done)[0];
  return step ? { step_id: step.id, due_at: dueWithGaps(step, anchor, p) } : null;
}

/**
 * Where a run starts (or resumes): the first step ahead due no earlier than 7 days ago; if every one is older, the last
 * message step ahead, never a task; null when there is none. `passed_offset` is the offset of the step before it.
 */
export function catchUp(
  steps: CadenceStep[],
  lastOffset: number | null,
  anchor: string,
  p: PlanFacts,
): { step_id: string; due_at: Date; passed_offset: number | null } | null {
  const left = ahead(steps, lastOffset, p.done);
  const floor = p.now.getTime() - CATCH_UP_MS;
  let at = left.findIndex((s) => stepDueAt(s, anchor, p.profile).getTime() >= floor);
  if (at === -1) {
    at = left.map((s) => s.kind !== 'task').lastIndexOf(true);
    if (at === -1) return null;
  }
  const step = left[at] as CadenceStep;
  const before = at > 0 ? offsetOf(left[at - 1] as CadenceStep) : lastOffset;
  return { step_id: step.id, due_at: dueWithGaps(step, anchor, p), passed_offset: before };
}
