// The only module that reads the wall clock. Shared with the mocks, so it imports nothing from the app.
//
// Practice time is real time plus a demo offset (spec §6.14): a demo jumps the practice forward to show
// reminders, closing hours and recalls. Security timers (sessions, lockouts, rate limits, signatures,
// latency measurements) must not move with it, so they read realNowMs().

let realSource: () => number = () => Date.now();
let offsetMs = 0;
// Set only inside atPracticeTime: while pinned, practice time stands still at one instant.
let pinnedMs: number | null = null;

/** Practice time: real time plus the demo offset. */
export function now(): Date {
  return new Date(nowMs());
}

export function nowMs(): number {
  return pinnedMs ?? realSource() + offsetMs;
}

/** e.g. 2026-11-10T14:00:00.000Z */
export function nowIso(): string {
  return now().toISOString();
}

/** Real time, for sessions, lockouts, rate limits, signatures and latency. Never moved by the demo offset. */
export function realNowMs(): number {
  return realSource();
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return v !== null && (typeof v === 'object' || typeof v === 'function') && typeof (v as { then?: unknown }).then === 'function';
}

/**
 * Runs `fn` with practice time (now, nowMs, nowIso) pinned to `at`, then restores it, also when `fn` throws. Demo
 * history uses it to write a past day's rows with the timestamps they would have had. Synchronous only: a pin that
 * outlived an await would stamp unrelated work, so it throws on nesting and on a promise. realNowMs() is not moved.
 */
export function atPracticeTime<T>(at: Date, fn: () => T): T {
  const ms = at.getTime();
  if (Number.isNaN(ms)) throw new RangeError('atPracticeTime needs a valid date');
  if (pinnedMs !== null) throw new Error('atPracticeTime cannot nest');
  pinnedMs = ms;
  try {
    const out = fn();
    if (isThenable(out)) {
      // Keep a rejected promise from also surfacing as an unhandled rejection.
      out.then(undefined, () => undefined);
      throw new TypeError('atPracticeTime is synchronous: fn returned a promise');
    }
    return out;
  } finally {
    pinnedMs = null;
  }
}

/** An outside system's real timestamp (a message's own time), expressed in practice time. */
export function fromRealMs(ms: number): Date {
  return new Date(ms + offsetMs);
}

export function setDemoOffsetMs(ms: number): void {
  offsetMs = ms;
}

export function demoOffsetMs(): number {
  return offsetMs;
}

/** Tests only: replaces the real clock, or restores it (and zeroes the demo offset) with null. */
export function setClockForTests(realMs: (() => number) | null): void {
  if (realMs === null) {
    realSource = () => Date.now();
    offsetMs = 0;
  } else {
    realSource = realMs;
  }
}
