import type { CadenceKind, Channel, ConversationActor, EventDetail, IsoTime, Policy, PracticeProfile, Priority, TurnOutcome } from '../../contracts.js';
import type { AppointmentType } from '../../integrations/contracts/pms.js';
import type { Random } from '../../lib/random.js';
import type { LocalDate, LocalTime } from '../../lib/time.js';

// Demo history's shared shapes (FD-78). A part plans one practice day as a list of actions, purely: it reads the
// context and draws from its own seeded generator, never the clock, the database or Math.random. The writer
// (execute.ts) turns the actions into rows, oldest first.

/** A booking the assistant or the online page made in the window, read from mock Dentrix. */
export interface HistoryBooking {
  appointment_id: string;
  patient_id: string;
  booked_by: 'assistant' | 'online';
  /** when the booking was made, practice time written as an instant */
  created_at: IsoTime;
  /** the visit's own day and start */
  date: LocalDate;
  start: LocalTime;
  type: AppointmentType;
  /** the visit's own end, provider and room, so a cancellation fill offers a real slot */
  end: LocalTime;
  provider_id: string;
  operatory_id: string;
}

export interface HistoryContext {
  seed: number;
  /** the clock's now at the first start: the window ends before the day it falls on */
  anchor: Date;
  /** the window's first and last practice day, both included */
  from: LocalDate;
  to: LocalDate;
  profile: PracticeProfile;
  patients: {
    id: string;
    first_name: string;
    phone: string | null;
    email: string | null;
    lang: 'en' | 'es';
    /**
     * Whether a message may go out on the channel, as the live app decides it: the patient's contact flag is on, the
     * address is valid, and `channel_opt_outs` has no row for it. `phone` and `email` keep their own meaning (a call
     * still uses the phone).
     */
    contact: { sms: boolean; email: boolean };
  }[];
  bookings: HistoryBooking[];
  /** invented numbers that no patient, staff member, thread or the practice holds, in ascending order */
  freeNumbers: string[];
  /** `channel:address` of every patient thread that already exists */
  takenAddresses: ReadonlySet<string>;
  teams: { key: string; staff_ids: number[] }[];
  scenarios: { key: string; policy: Policy; team_key: string | null }[];
  workflows: { id: number; key: string; kind: CadenceKind | null; version: number }[];
}

/** The tables a part may insert into directly, in their real column shapes. FD-102 widens it. */
export const HISTORY_TABLES = [
  'calls',
  'assistant_turns',
  'workflow_runs',
  'workflow_run_steps',
  'waitlist_fills',
  'waitlist_offers',
  'callbacks',
] as const;
export type HistoryTable = (typeof HISTORY_TABLES)[number];

/**
 * One thing that happens on a practice day. A part plans a list of these, and the writer (execute.ts) runs them oldest
 * first. What the planners of Part 2 rely on the writer to do, beyond the plan's interface:
 * - `episode` names one conversation's story, and a whole episode falls on one practice day. The writer keeps a map from
 *   episode to the conversation it opened or found, for the day's transaction.
 * - `open` opens the patient's thread without a message (`openPatientConversation`): an episode that begins with a
 *   workflow's text, a hold or a call writes it first. An `inbound` finds or opens the thread by itself.
 * - `outbound`, `draft`, `event`, `resolve`, `turn` and `row` act on the episode's conversation. A staff `outbound` after a
 *   `draft` is that draft's approval: the writer settles the draft as sent by `approve_by`, then records the message.
 * - `event` `handoff`: the writer makes the same calls as FD-29's `hand_off`, `priority` included (the event's own detail
 *   is `{ team, via }` only). `visit_booked` is written as `book_slot` writes it. `call_started` and `call_ended` take their
 *   `call_id` from the episode's `calls` row.
 * - `row` values name real columns. The writer adds `demo = 1`, the stamps (`created_at`, `updated_at` unless the values give
 *   one) from `at`, and the foreign keys a planner cannot know: `conversation_id` (the episode's, when the key is absent;
 *   an explicit `null` stays null), `run_id` (the episode's `workflow_runs` row), `fill_id` (its `waitlist_fills` row),
 *   `item_id` (a `callbacks` row's operations item, opened resolved and flagged), and a run step's `message_id` (the
 *   episode's latest outbound message). A `calls` row's floors are the thread's highest ids when the row is written, and
 *   its `message_ceiling` the highest message id when the episode's `call_ended` is written.
 * - Times in `values` are ISO strings; JSON columns (`facts`, `actions`, `slot`) are already strings.
 */
export type HistoryAction = { at: Date; episode: string } & (
  | { kind: 'open'; channel: Channel; address: string; patient_id: string | null }
  | { kind: 'inbound'; channel: Channel; address: string; patient_id: string | null; text: string; call_turn?: true }
  | { kind: 'outbound'; author: ConversationActor; text: string; call_turn?: true }
  | { kind: 'draft'; text: string; approve_by: number }
  | {
      kind: 'event';
      type: 'handoff' | 'visit_booked' | 'team' | 'assignee' | 'call_started' | 'call_ended';
      detail: EventDetail;
      actor: ConversationActor;
      /** a hand-off's priority: the writer sets it on the conversation as `hand_off` does, and keeps it out of the event */
      priority?: Priority;
    }
  | { kind: 'resolve'; actor: ConversationActor }
  | { kind: 'turn'; scenario_key: string | null; outcome: TurnOutcome; latency_ms: number }
  | { kind: 'row'; table: HistoryTable; values: Record<string, unknown> }
  | { kind: 'sweep' }
);

export interface HistoryPart {
  key: string;
  /** Pure: the same context, day and generator give the same actions. */
  plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[];
}
