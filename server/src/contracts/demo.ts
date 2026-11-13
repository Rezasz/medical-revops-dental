// Play the night (spec section 11, Demo 2; plan FD-48): one admin button runs demo time from closing to 07:00 on the
// next open day with the real scheduler, scripted patients in the mocks and the real assistant. The view carries kinds,
// counts and times only: never a name, a number or text.

import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';

/** Why the night cannot start, checked in this order. */
export type NightBlock = 'no_llm' | 'no_mocks' | 'running' | 'history_running' | 'demo_time_limit' | 'outreach_paused';

export type NightPipKind = 'sent' | 'reply' | 'booked' | 'handoff' | 'opt_out' | 'job';

export interface NightView {
  id: string;
  state: 'running' | 'done' | 'failed' | 'interrupted';
  from: IsoTime;
  to: IsoTime;
  /** the demo time the night has reached */
  at: IsoTime;
  /** real time */
  started_at: IsoTime;
  /** real time; null while running */
  finished_at: IsoTime | null;
  /** an error class, when the night failed */
  error: string | null;
  counts: Record<NightPipKind, number>;
  /** what each step added, at most 200 */
  pips: { at: IsoTime; kind: NightPipKind; n: number }[];
}

/** FD-58: a jump of demo time, forward only. */
export type DemoJump = { to: 'next_0700' } | { days: number /* 1 to 7 */ };

/** Why a jump is refused, in the order they are checked. */
export type DemoTimeRefusal = 'not_fictional' | 'night_running' | 'too_far' | 'invalid_request';

export interface DemoTimeView {
  /** practice time */
  now: IsoTime;
  /** demo time minus real time */
  offset_ms: number;
  fictional: boolean;
  night_running: boolean;
  /** where "Jump to 7:00" would land: 07:00 on the next open day */
  next_0700: IsoTime;
}

// ───────────── demo history (FD-78) ─────────────

/** Why the history cannot start, checked in this order. */
export type HistoryBlock = 'not_fictional' | 'disabled' | 'no_pms' | 'mirror_empty' | 'generated' | 'running' | 'night_running' | 'reset_running';

/** The history run's state, as the setting `demo_history` keeps it: counts and dates only, never a name, a number or text. */
export interface DemoHistoryView {
  state: 'none' | 'running' | 'done' | 'interrupted' | 'failed';
  seed: number | null;
  days: number | null;
  from: LocalDate | null;
  to: LocalDate | null;
  done_through: LocalDate | null;
  counts: Record<string, number>;
  generated_at: IsoTime | null;
  error_class: string | null;
}

/** What "Includes demo history" counts in a range: flagged conversations by created_at, flagged calls by started_at. */
export interface DemoNotice {
  from: LocalDate;
  to: LocalDate;
  conversations: number;
  calls: number;
}

export interface DemoApi {
  'GET /api/demo/night': { res: { night: NightView | null; available: { ok: true; from: IsoTime; to: IsoTime } | { ok: false; reason: NightBlock } } };
  /** 202; 409 { error: NightBlock } */
  'POST /api/demo/night': { res: { night: NightView } };
  'GET /api/demo/time': { res: DemoTimeView };
  /**
   * Admin, fictional data only. 403 { error: 'not_fictional' }; 409 { error: 'night_running' | 'too_far' } (the new
   * offset would pass 30 days); 400 { error: 'invalid_request' }. `mocks` says whether the mocks' clock followed.
   */
  'POST /api/demo/time': { body: DemoJump; res: DemoTimeView & { mocks: 'synced' | 'not_synced' | 'none'; ticked: boolean } };
  /** Any signed-in user: the run's state, and whether it may start (the first block that holds). */
  'GET /api/demo/history': { res: { history: DemoHistoryView; available: { ok: true } | { ok: false; reason: HistoryBlock } } };
  /**
   * A staff admin, fictional data only: 202 with the run as it stands, the history running in the background. The owner has no
   * staff row (403 forbidden) and staff are not admins (403 admin_only); 409 { error: HistoryBlock }; 400 { error: 'invalid_request' }
   * for a body that is not `{}` or `{ days }` with days 28 to 91. `days` defaults to 91, the seed is DEMO_HISTORY_SEED. A start
   * that finds a run stopped part-way resumes it with the seed and window it already holds, whatever the body says.
   */
  'POST /api/demo/history': { body: { days?: number }; res: { history: DemoHistoryView } };
  /** Any signed-in user. `from` and `to` are ISO instants, `from` before `to`; 400 { error: 'invalid_request' } otherwise. Null when nothing is flagged in [from, to). */
  'GET /api/demo/notice': { query: { from: string; to: string }; res: { notice: DemoNotice | null } };
}

export const DEMO_ROUTES = [
  'GET /api/demo/night',
  'POST /api/demo/night',
  'GET /api/demo/time',
  'POST /api/demo/time',
  'GET /api/demo/history',
  'POST /api/demo/history',
  'GET /api/demo/notice',
] as const satisfies readonly (keyof DemoApi)[];
