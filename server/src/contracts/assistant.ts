// The assistant (spec §6.6): scenarios, its settings, and one turn's outcome and trace. FD-30's engine produces them;
// FD-34's playground and FD-42's suites read a turn's result, FD-37/FD-40 edit scenarios and settings. No routes of
// its own yet.

import type { GuardrailId } from '../assistant/guardrails/cards.js';
import type { Lang } from '../assistant/guardrails/detect.js';
import type { MessageKey } from '../assistant/guardrails/messages.js';
import type { Db } from '../db/core.js';
import type { Channel, ConversationRow, Priority } from './conversations.js';

export type Policy = 'auto' | 'draft' | 'human';

/** The write a scenario is finished by: completion is checked in code after each round (rule 6). */
export type CompletingAction = 'book_slot' | 'reschedule_visit' | 'cancel_visit' | 'confirm_visit' | 'add_to_waitlist' | 'create_records_request';

export interface Scenario {
  key: string;
  title: string;
  when_applies: string;
  steps: string;
  policy: Policy;
  team_key: string | null;
  priority: Priority;
  /** the fixed message a human-policy hand-off sends; null: person_handoff */
  holding: MessageKey | null;
  completes_with: CompletingAction | null;
  /** empty: every channel */
  channels: Channel[];
  openers: string[];
  enabled: boolean;
}

export interface AssistantSettings {
  name: string;
  job: string;
  guidelines: string[];
  /** the practice's human contact: their first name fills {human_name} and is the person-request word */
  human_name: string;
  languages: Lang[];
  greetings: { text: string; chat: string; after_hours: string };
  /**
   * The text greeting and the after-hours line a Spanish texter reads first (FD-164), when the practice wrote them.
   * Absent: the engine's own Spanish default (assistant/texts.ts). Used only while 'es' is among `languages`.
   */
  greetings_es?: { text: string; after_hours: string };
}

export type TurnOutcome = 'replied' | 'drafted' | 'handed_off' | 'blocked' | 'skipped' | 'failed' | 'opted_out';

export interface TurnStep {
  /** milliseconds since the turn started */
  at_ms: number;
  kind: 'identified' | 'guard_in' | 'responder' | 'classified' | 'policy' | 'action' | 'completion' | 'reply' | 'guard_out' | 'gate' | 'handoff' | 'error';
  detail: unknown;
}

export interface TurnResult {
  /** the assistant_turns row; 0 for a dry run, which saves none */
  turn_id: number;
  outcome: TurnOutcome;
  /** what the patient gets (or, dry, would get) as the turn's last message; null when nothing */
  reply: string | null;
  steps: TurnStep[];
  /** the sum of the turn's model calls' usage; null when none reported */
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
}

/** deps.replyResponders: FD-31's, FD-32's, later FD-69's. The first that handles the input ends the turn. */
export interface ReplyResponder {
  key: string;
  respond(
    c: ConversationRow,
    texts: string[],
    o: { dryRun: boolean; signal: AbortSignal },
  ): Promise<{ handled: false } | { handled: true; reply: string | null; detail: unknown }>;
}

/** deps.handoffOffers: FD-32's callback offer for the money card. Text replaces the card's fixed message; null keeps it. */
export interface HandoffOffer {
  card: GuardrailId;
  offer(c: ConversationRow, o: { lang: 'en' | 'es'; dryRun: boolean; signal: AbortSignal }): Promise<string | null>;
}

/** deps.turnHints: FD-44's workflowHint. Names a scenario when the classifier could not place a reply. */
export interface TurnHint {
  key: string;
  hint(db: Db, c: ConversationRow, now: Date): { scenario_key: string; via: string } | null;
}

export interface AssistantApi {}

export const ASSISTANT_ROUTES = [] as const satisfies readonly (keyof AssistantApi)[];
