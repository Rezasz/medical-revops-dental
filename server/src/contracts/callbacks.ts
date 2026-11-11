// Staff callbacks (spec §11.1 "Staff callbacks"): each team's callback hours, the day's booked callbacks and their
// outcomes. Reads need a signed-in user; the hours are an admin's to change, and an outcome is a staff member's.

import type { LocalDate, LocalTime, Weekday } from '../lib/time.js';
import type { IsoTime } from './common.js';

export type { Weekday };

/** A team's callback hours: `[from, to)` ranges in practice time, on the quarter hour, and how many calls one slot holds. */
export interface TeamCallbackHours {
  days: Partial<Record<Weekday, [LocalTime, LocalTime][]>>;
  /** 1–5 */
  per_slot: number;
}

/** Settings key `callback_hours`; default `{ teams: {}, lead_minutes: 30 }`. */
export interface CallbackHours {
  teams: Record<string, TeamCallbackHours>;
  /** 15–240: how far ahead of now the first offered slot starts */
  lead_minutes: number;
}

export const CALLBACK_OUTCOMES = ['reached', 'no_answer', 'voicemail', 'wrong_number', 'cancelled'] as const;
export type CallbackOutcome = (typeof CALLBACK_OUTCOMES)[number];

export interface CallbackView {
  id: number;
  at: IsoTime;
  team_key: string;
  patient_id: string | null;
  /** the patient's conversation */
  conversation_id: number;
  /** the team's operations item */
  item_id: number;
  state: 'booked' | 'done';
  outcome: CallbackOutcome | null;
  note_state: 'none' | 'pending' | 'written';
  source: 'offer' | 'staff';
}

export interface CallbacksApi {
  'GET /api/callbacks/hours': { res: CallbackHours };
  /** admin; audited `settings.change` { key: 'callback_hours' } */
  'PUT /api/callbacks/hours': { body: CallbackHours; res: CallbackHours };
  'GET /api/callbacks': { query: { date: LocalDate }; res: { callbacks: CallbackView[] } };
  'POST /api/callbacks/:id/outcome': { params: { id: string }; body: { outcome: CallbackOutcome }; res: { callback: CallbackView } };
}

export const CALLBACKS_ROUTES = [
  'GET /api/callbacks/hours',
  'PUT /api/callbacks/hours',
  'GET /api/callbacks',
  'POST /api/callbacks/:id/outcome',
] as const satisfies readonly (keyof CallbacksApi)[];
