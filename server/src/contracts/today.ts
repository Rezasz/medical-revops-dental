// Today (spec §6.11, plan FD-35): the page every staff member lands on. What the assistant handled since the office
// closed, what needs a person, what the assistant booked, today's open chair time and today's callbacks. Any
// signed-in user reads it; everyone gets the same answer apart from the greeting's name.

import type { ConnectorErrorCode } from '../connectors/client.js';
import type { BlockKind } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';
import type { CallbackView } from './callbacks.js';
import type { IsoTime } from './common.js';
import type { Channel, Priority } from './conversations.js';
import type { DailyReport, HuddleBody } from './dailyReports.js';
import type { DemoNotice } from './demo.js';
import type { ExceptionSummary } from './exceptions.js';
import type { FillState } from './waitlist.js';

export interface TodayNeed {
  conversation_id: number;
  title: string;
  channel: Channel | null;
  team: { key: string; name: string } | null;
  priority: Priority;
  /** the latest hand-off's label since the conversation was created or reopened, else "Draft to approve", else null */
  reason: string | null;
  /** the patient's newest message, one line of at most 140 characters; the inbox's preview when it has no text */
  preview: string;
  promise: {
    kind: 'first_reply' | 'next_reply' | 'approval';
    due_at: IsoTime;
    state: 'on_track' | 'at_risk' | 'breached';
    business_minutes_left: number | null;
  };
}

export interface TodayBooking {
  conversation_id: number;
  at: IsoTime;
  patient_name: string | null;
  channel: Channel | null;
  /** null while the mirror does not have the appointment */
  visit: { appointment_id: string; label: string; type_label: string } | null;
  rescheduled: boolean;
  /** the `via` label (viaLabel), or null */
  via: string | null;
}

export interface TodayCallback extends CallbackView {
  patient_name: string | null;
  team_name: string;
}

export interface TodayGap {
  start: LocalTime;
  end: LocalTime;
  minutes: number;
  block_kind: BlockKind;
  /**
   * The waitlist fill on offer for this gap (FD-111), null when none is. `state` is FD-31's FillState. The server sends
   * only `offering` in v1: listOpenFills answers the fills still offering, a filled time is booked so no gap holds it,
   * and an unfilled time is free again. The page still draws all three. `offers_out` counts the offers sent and not yet
   * answered.
   */
  fill: { id: number; state: FillState; offers_out: number } | null;
}

export interface TodayOpenTime {
  minutes: number;
  providers: { provider_id: string; name: string; minutes: number; gaps: TodayGap[] }[];
}

// ───────────── FD-58: what is new since the office closed, exceptions, tasks, engines, pause and demo time ─────────────

/** One item the viewer has to handle that began after the last closing: a hand-off waiting on staff, or an exception. */
export interface TodayItemRef {
  conversation_id: number;
  kind: 'needs_person' | 'exception';
  /** what it is, without a patient's name: the hand-off's reason, or the exception's title */
  title: string;
  /** where it sits: the team's name for a hand-off, the check's name for an exception */
  label: string;
  at: IsoTime;
}

export interface TodayGreeting {
  /** oldest first, the first 6 */
  new_items: TodayItemRef[];
  new_total: number;
  /** every new hand-off's conversation id, oldest first: `new_items` stops at 6, and a seventh new need still has its dot */
  new_need_ids: number[];
  /** the viewer's open items that began before the last closing */
  older_open: number;
  /** "Good morning, Benita — 3 items need you"; "Good morning, Benita." when nothing is new */
  headline: string;
  /** "Your assistant handled 41 conversations overnight. 2 need a person and 3 exceptions are waiting." */
  subline: string;
}

export interface TodayException extends ExceptionSummary {
  /** open, began after the last closing and the viewer's to handle (the greeting's rule) */
  is_new: boolean;
}

export type EngineState = 'live' | 'setting_up' | 'available';
export interface EngineLine {
  key: string;
  label: string;
  state: EngineState;
  detail: string | null;
  href: string | null;
}
export interface TodayEngine {
  key: 'gtm' | 'growth' | 'automation';
  number: '01' | '02' | '03';
  name: string;
  lines: EngineLine[];
}

/** FD-58's parts of the page, and FD-122's: the morning huddle and the other reports prepared this morning. */
export interface TodayExtras {
  greeting: TodayGreeting;
  /** open items of the practice-system checks, soonest promise first, the first 8 */
  exceptions: { items: TodayException[]; total: number; new_total: number };
  /** open workflow task items by team */
  workflow_tasks: { team_key: string; team_name: string; count: number }[];
  engines: { cards: TodayEngine[]; live_total: number };
  outreach: { paused: boolean; can_change: boolean };
  demo: { fictional: boolean; offset_ms: number; can_control: boolean; night_running: boolean };
  /** the morning huddle prepared on today's practice date, else null (yesterday's is not this morning's) */
  huddle: DailyReport<HuddleBody> | null;
  /** the huddle's scheduled time ("07:00") while its workflow is on and the viewer may read it; null: no card */
  huddle_at: LocalTime | null;
  /** today's prepared reports of the other `on` report workflows the viewer may read, by `prepared_at`, then key */
  reports: { key: string; name: string; prepared_at: IsoTime; line: string }[];
}

export interface TodayResponse extends TodayExtras {
  now: IsoTime;
  date: LocalDate;
  /** the window runs from the last closing to now */
  since: IsoTime;
  /** null for the owner */
  viewer_first_name: string | null;
  office: { state: 'before_open' | 'open' | 'closed'; opens_at: IsoTime | null; closes_at: IsoTime | null };
  handled: { conversations: number; by_assistant: number };
  needs: { items: TodayNeed[]; total: number; at_risk: number };
  /** `from_recall` counts the bookings made through the recall workflow (via `wf:recall`); `by_phone` those on a call (a voice thread): a subset of `total` */
  booked: { items: TodayBooking[]; total: number; from_waitlist: number; from_recall: number; by_phone: number; moved: number };
  open_time: { ok: true; value: TodayOpenTime } | { ok: false; code: 'no_pms' | ConnectorErrorCode };
  callbacks: TodayCallback[];
  /** FD-78: what "Includes demo history" counts in the window since closing; null when nothing in it is demo (`demo` above is the demo clock) */
  history_notice: DemoNotice | null;
}

export interface TodayApi {
  'GET /api/today': { res: TodayResponse };
}

export const TODAY_ROUTES = ['GET /api/today'] as const satisfies readonly (keyof TodayApi)[];
