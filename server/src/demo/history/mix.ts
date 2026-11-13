import type { CadenceKind } from '../../contracts.js';

// Demo history's mix (FD-78, the plan's "Mix"): every number the planners and the writer share, written once. The
// planners' tests pin the bounds as literals of their own, so changing a number here fails them.

/** The window, in practice days. 91 so the reports have their 30-, 60- and 90-day windows (M7a C2). */
export const MIN_DAYS = 28;
export const MAX_DAYS = 91;
export const DEFAULT_DAYS = 91;

/** Patient conversations opened on a practice day, by weekday. */
export const EPISODES_PER_DAY = { weekday: 22, saturday: 8, sunday: 4 } as const;
/** Of the episodes, the share that arrives after hours, when only the assistant answers. */
export const AFTER_HOURS_SHARE = 0.35;

/** How an episode ends. The three shares add up to 1. */
export const RESOLUTION = {
  /** resolved by the assistant alone */
  assistant: 0.62,
  /** handed off to the scenario's team, or the card's: money to Billing, an emergency to Clinical at high */
  handoff: 0.28,
  /** the assistant drafts and staff approve */
  draft: 0.1,
} as const;
/** Staff answer inside the promise this often; the rest breach, through FD-23's sweep. */
export const STAFF_INSIDE_PROMISE = 0.85;

/** Phone calls on a practice day. The agent answers after hours and on overflow. */
export const CALLS_PER_DAY = { weekday: 14, weekend: 3 } as const;
export const CALL_AGENT_SHARE = 0.35;
/** Unknown callers use free numbers; with fewer than this many, those episodes use web chat. */
export const MIN_FREE_NUMBERS = 10;

/**
 * Workflow sends per weekday, by cadence kind. Recall's 12 is a cap, not a target: its sends follow the supply of
 * recall-routed bookings (`RECALL_BOOKING_SHARE`), spread over the weekdays, so on a small mirror a weekday has fewer.
 */
export const WORKFLOW_SENDS_PER_WEEKDAY = {
  recall: 12,
  treatment: 4,
  balance: 5,
  reactivation: 3,
  no_show: 1,
  review: 6,
} as const satisfies Partial<Record<CadenceKind, number>>;
export const WORKFLOW_REPLY_SHARE = 0.25;
/** Of the recall sends, the share that book. */
export const RECALL_BOOKING_SHARE = 0.18;

/** Cancellation fills: a count a week, and the share filled through offers. */
export const FILLS_PER_WEEK = 2;
export const FILL_FILLED_SHARE = 0.6;

/** Threads left waiting on the patient with no promise: assistant threads of the last days only, at most this many. */
export const WAITING_THREADS_MAX = 12;
export const WAITING_THREADS_DAYS = 2;
/** One episode per thread at a time, at least this many days apart. */
export const MIN_DAYS_BETWEEN_EPISODES = 2;
