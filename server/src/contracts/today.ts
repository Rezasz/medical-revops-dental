// Today (spec §6.11, plan FD-35): the page every staff member lands on. What the assistant handled since the office
// closed, what needs a person, what the assistant booked, today's open chair time and today's callbacks. Any
// signed-in user reads it; everyone gets the same answer apart from the greeting's name.

import type { ConnectorErrorCode } from '../connectors/client.js';
import type { BlockKind } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime } from '../lib/time.js';
import type { CallbackView } from './callbacks.js';
import type { IsoTime } from './common.js';
import type { Channel, Priority } from './conversations.js';

export interface TodayNeed {
  conversation_id: number;
  title: string;
  channel: Channel | null;
  team: { key: string; name: string } | null;
  priority: Priority;
  /** the latest hand-off's label since the conversation was created or reopened, else "Draft to approve", else null */
  reason: string | null;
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
   * The waitlist fill on offer for this gap. Its state is FD-31's FillState, spelled out here so nothing in FD-35
   * imports FD-31; FD-111 names it so and sets the fill from FD-31's listOpenFills. Always null until then.
   */
  fill: { id: number; state: 'offering' | 'filled' | 'unfilled'; offers_out: number } | null;
}

export interface TodayOpenTime {
  minutes: number;
  providers: { provider_id: string; name: string; minutes: number; gaps: TodayGap[] }[];
}

export interface TodayResponse {
  now: IsoTime;
  date: LocalDate;
  /** the window runs from the last closing to now */
  since: IsoTime;
  /** null for the owner */
  viewer_first_name: string | null;
  office: { state: 'before_open' | 'open' | 'closed'; opens_at: IsoTime | null; closes_at: IsoTime | null };
  handled: { conversations: number; by_assistant: number };
  needs: { items: TodayNeed[]; total: number; at_risk: number };
  booked: { items: TodayBooking[]; total: number; from_waitlist: number; moved: number };
  open_time: { ok: true; value: TodayOpenTime } | { ok: false; code: 'no_pms' | ConnectorErrorCode };
  callbacks: TodayCallback[];
}

export interface TodayApi {
  'GET /api/today': { res: TodayResponse };
}

export const TODAY_ROUTES = ['GET /api/today'] as const satisfies readonly (keyof TodayApi)[];
