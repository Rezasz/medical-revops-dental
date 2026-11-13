// The two reads of Today that other modules share (FD-35, moved here by FD-52): the words for a `via`, and how many
// conversations the assistant handled alone. A leaf: it imports nothing that reaches `workflows/store.ts`, so a report kind
// can use it without a static import cycle (`today/queries.ts` re-exports both and still reaches the workflow store).

import { getScenario } from '../assistant/scenarios.js';
import { GUARDRAIL_CARDS } from '../assistant/guardrails/cards.js';
import type { Db } from '../db/core.js';

// ───────────── via labels ─────────────

/** The reasons the engine writes by name rather than by a scenario or a card (FD-30). */
const FIXED_VIA: Readonly<Record<string, string>> = {
  language: 'Language not supported',
  blocked_reply: 'Reply held by a guardrail',
  reply_cap: 'Reply limit reached',
  failed: 'Assistant error',
  // FD-64's call end: nobody answered, or the caller left a voicemail.
  missed_call: 'Missed call',
  voicemail: 'Voicemail',
};
const CARD_PREFIX = 'card:';
const WORKFLOW_PREFIX = 'wf:';

/**
 * A hand-off's or a booking's `via` in words: a guardrail card's title for `card:<id>`, a workflow's name for
 * `wf:<key>` (FD-44's hint), a fixed reason, or a scenario's title for its key. Anything else (a waitlist fill, a key
 * that names nothing, no via) is null.
 */
export function viaLabel(db: Db, via: string | null): string | null {
  if (via === null || via === '') return null;
  if (via.startsWith(CARD_PREFIX)) {
    const id = via.slice(CARD_PREFIX.length);
    return GUARDRAIL_CARDS.find((c) => c.id === id)?.title ?? null;
  }
  if (via.startsWith(WORKFLOW_PREFIX)) return (db.prepare('SELECT name FROM workflows WHERE key = ?').pluck().get(via.slice(WORKFLOW_PREFIX.length)) as string | undefined) ?? null;
  if (Object.hasOwn(FIXED_VIA, via)) return FIXED_VIA[via] ?? null;
  return getScenario(db, via)?.title ?? null;
}

// ───────────── handled ─────────────

// A staff reply in any of its three forms takes a conversation out of the assistant's count (as in FD-23's facts).
export const STAFF_AUTHORS = "('staff', 'break_glass', 'business_phone')";

/**
 * Patient conversations with an inbound message in [from, to), and those of them the assistant handled alone there: an
 * assistant reply that was not blocked or failed, and neither a hand-off nor a staff reply in the same span. FD-52's
 * weekly summary and FD-80 call it too.
 */
export function handledBetween(db: Db, from: Date, to: Date): { conversations: number; by_assistant: number } {
  const row = db
    .prepare(
      `WITH spoke AS (
         SELECT DISTINCT c.id FROM conversations c JOIN conversation_messages m ON m.conversation_id = c.id
         WHERE c.kind = 'patient' AND m.direction = 'in' AND m.created_at >= @from AND m.created_at < @to
       )
       SELECT COUNT(*) AS conversations,
         COALESCE(SUM(
           EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = s.id AND m.direction = 'out'
                     AND m.kind IN ('message', 'call_turn') AND m.author_kind = 'assistant'
                     AND (m.delivery IS NULL OR m.delivery NOT IN ('blocked', 'failed'))
                     AND m.created_at >= @from AND m.created_at < @to)
           AND NOT EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = s.id AND e.type = 'handoff'
                     AND e.at >= @from AND e.at < @to)
           AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id = s.id AND m.direction = 'out'
                     AND m.kind IN ('message', 'call_turn') AND m.author_kind IN ${STAFF_AUTHORS}
                     AND m.created_at >= @from AND m.created_at < @to)
         ), 0) AS by_assistant
       FROM spoke s`,
    )
    .get({ from: from.toISOString(), to: to.toISOString() }) as { conversations: number; by_assistant: number };
  return { conversations: row.conversations, by_assistant: row.by_assistant };
}
