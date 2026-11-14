import type { CadenceKind, Channel, ConversationActor, EventDetail, IsoTime, Policy, PracticeProfile, Priority, TurnOutcome } from '../../contracts.js';
import type { AdLead, AdPlatform, AdType } from '../../integrations/contracts/ads.js';
import type { AppointmentType } from '../../integrations/contracts/pms.js';
import type { ReviewPlatform } from '../../integrations/contracts/reviews.js';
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

/** A published site page, with how much of the site's traffic it draws (a relative weight, never a count). */
export interface HistoryPage {
  id: number;
  path: string;
  weight: number;
}

/** An enabled lead form, as its team and first text set it up. */
export interface HistoryForm {
  id: number;
  key: string;
  reply: 'assistant' | 'team';
  team_key: string;
  first_text: string;
}

/** An ad campaign: the platform's fields and our own code, with the utm values and landing path its final URL carries. */
export interface HistoryCampaign {
  id: string;
  platform: AdPlatform;
  type: AdType;
  /** our code: the `utm_campaign` of its final URL, the value an attribution holds */
  code: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  /** the landing page's path on the site */
  path: string;
}

/** The ad account as the `ads` connector reports it over the window. */
export interface HistoryAds {
  /** the enabled `ads` connector's integration id: the one an ad lead is stored under */
  connector_id: number;
  campaigns: HistoryCampaign[];
  /** each practice day of the window to each campaign's spend that day, in cents; a campaign with no row that day spent nothing */
  spend: Record<LocalDate, Record<string, number>>;
}

/** A review rated 3 stars or lower, posted in the window, with the patient FD-70's "who might this be" names first, if any. */
export interface HistoryReview {
  id: number;
  platform: ReviewPlatform;
  rating: number;
  posted_at: IsoTime;
  patient_id: string | null;
}

export interface HistoryAccount {
  id: string;
  network: string;
  handle: string;
  connected: boolean;
  route_inbox: boolean;
}

/** A content automation that has something to work from: `sources` counts them (5-star reviews, holidays, weeks, patients, campaigns). */
export interface HistoryAutomation {
  key: string;
  sources: number;
}

/**
 * What the Growth parts (FD-102) plan from, read once from our own tables, the `ads` connector and FD-70's review
 * mirror. A part that finds nothing it needs (no page, no form, no ads, no account) writes nothing.
 */
export interface HistoryGrowth {
  /** published, not archived, in nav order */
  pages: HistoryPage[];
  /** enabled, in id order */
  forms: HistoryForm[];
  /** null when there is no ads connector or its read failed or was refused */
  ads: HistoryAds | null;
  /** newest first */
  low_reviews: HistoryReview[];
  social_accounts: HistoryAccount[];
  /** the automations with a source, in FD-76's order */
  automations: HistoryAutomation[];
  /** the history's own bookings (`bookings`) that mirror Dentrix holds scheduled, confirmed or completed: the ones `bookedByCampaign` counts */
  standing: ReadonlySet<string>;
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
  /**
   * The Growth reads (FD-102). `buildHistoryContext` always sets it; it is optional only so a context built by hand for
   * a test of FD-78's own planners need not carry it. The Growth parts read it as `ctx.growth?.…` and plan nothing without it.
   */
  growth?: HistoryGrowth;
}

/**
 * The tables a part may insert into directly, in their real column shapes. `social_threads` carries no flag of its own: it
 * hangs by its key on the episode's flagged conversation.
 */
export const HISTORY_TABLES = [
  'calls',
  'assistant_turns',
  'workflow_runs',
  'workflow_run_steps',
  'waitlist_fills',
  'waitlist_offers',
  'callbacks',
  'site_daily',
  'attributions',
  'booking_holds',
  'web_requests',
  'form_submissions',
  'ad_leads',
  'content_items',
  'social_posts',
  'content_automation_runs',
  'social_threads',
  'survey_requests',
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
 *
 * What FD-102's Growth parts add:
 * - `row` for the growth tables adds `demo = 1` where the table has the column (`social_threads` has none), and fills what a
 *   planner cannot know when the key is absent (an explicit `null` stays null): `conversation_id` (the episode's) on every
 *   growth table that has one; `web_request_id` (the episode's latest web request) on a `form_submissions` or `ad_leads`
 *   row; an `attributions` row's `ref` (the id of the episode's `booking_holds` row for source `booking`, its form
 *   submission for `form`, its ad lead for `ad_lead`; none for `chat`); `item_id` (the episode's `content_items` row) on a
 *   `social_posts` or `content_automation_runs` row. A `site_daily` row that already exists (`day`, `page_id`) is left alone
 *   and counted as kept, not written.
 * - `ad_lead` runs FD-73's `receiveAdLead` on the episode's thread, under the context's ads connector: the lead's row, the
 *   private note, the `lead_received` event, the attribution and the web request, all as live. It sends nothing. The thread
 *   must exist (an `open` first, on the address the lead's phone is): the writer throws `no_conversation` otherwise.
 * - `form` makes `takeSubmission`'s writes on the episode's thread, all but the site's count and the IP mark: the note, the
 *   `lead_received` event, the team (and the assistant off for a team form), the web request, the submission with its
 *   `status` as planned, and the attribution when `utm` is not null. The thread must exist, as for `ad_lead`.
 * - `answered` is what the gate does for a sent text: the episode's web request becomes `answered` at `at`. With
 *   `lead_texted`, the episode's ad lead is also `texted` at `at`, with one attempt, as `sendSpeedToLead` leaves it.
 * - `note` and `triage` are the writes of FD-77's comment handler (`public_comment`) on a social thread: `note` adds an internal note as
 *   the actor, and `triage` makes one `updateConversation` with the fields it names (the assistant off, the team by key, the priority).
 *   The handler makes its changes in separate calls, so a plan gives separate actions.
 * - `operations` opens an operations item (the item's own conversation, flagged) with a note and a patient, as FD-70's
 *   follow-up does. The item stays open until a `resolve` with `item: true`, which resolves it instead of the thread.
 */
export type HistoryAction = { at: Date; episode: string } & (
  | { kind: 'open'; channel: Channel; address: string; patient_id: string | null }
  | { kind: 'inbound'; channel: Channel; address: string; patient_id: string | null; text: string; call_turn?: true }
  | { kind: 'outbound'; author: ConversationActor; text: string; call_turn?: true }
  | { kind: 'draft'; text: string; approve_by: number }
  | {
      kind: 'event';
      type: 'handoff' | 'visit_booked' | 'call_started' | 'call_ended';
      detail: EventDetail;
      actor: ConversationActor;
      /** a hand-off's priority: the writer sets it on the conversation as `hand_off` does, and keeps it out of the event */
      priority?: Priority;
    }
  | {
      /** `item: true` resolves the episode's operations item, which an earlier `operations` opened, instead of its thread */
      kind: 'resolve';
      actor: ConversationActor;
      item?: true;
    }
  | { kind: 'turn'; scenario_key: string | null; outcome: TurnOutcome; latency_ms: number }
  | { kind: 'row'; table: HistoryTable; values: Record<string, unknown> }
  | { kind: 'sweep' }
  | { kind: 'ad_lead'; lead: AdLead }
  | {
      kind: 'form';
      form_id: number;
      /** the listing's name for the sender: "Maria G." (FD-69's displayName) */
      name: string;
      page_id: number | null;
      /** the visitor's utm values, or null for a visitor who arrived with none (no attribution row) */
      utm: { utm_source: string; utm_medium: string; utm_campaign: string } | null;
      status: 'texted' | 'with_team';
    }
  | { kind: 'answered'; lead_texted?: true }
  | { kind: 'note'; text: string; actor: ConversationActor }
  | { kind: 'triage'; assistant?: 'off'; team_key?: string; priority?: Priority; actor: ConversationActor }
  | {
      kind: 'operations';
      ops_type: string;
      ops_ref: string;
      title: string;
      payload: Record<string, unknown>;
      priority: Priority;
      team_key: string;
      note: string;
      patient_id: string | null;
      /** who opens it and writes its note: the staff member who later resolves it */
      actor: ConversationActor;
    }
);

export interface HistoryPart {
  key: string;
  /** Pure: the same context, day and generator give the same actions. */
  plan(ctx: HistoryContext, day: LocalDate, rng: Random): HistoryAction[];
}
