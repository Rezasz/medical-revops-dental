// A web request (FD-69, D6): the person asked us, on our own page a moment ago, to text them. Its row lets exactly
// one send within 10 minutes count as a reply at the gate (gate.ts reads it; the client_ref `web:<id>` names it).
// This is the only code that writes one, and only booking, forms, FD-73's ads and FD-102's demo history (a past
// day's form, answered in the same transaction) call it (webRequests.test.ts scans both).

import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';

export type WebRequestKind = 'booking' | 'form' | 'ad_lead';

/** Opens a request on the conversation, written on the practice clock as the gate reads it; its id goes in `web:<id>`. */
export function openWebRequest(db: Db, kind: WebRequestKind, conversationId: number): number {
  return Number(
    db.prepare("INSERT INTO web_requests (kind, conversation_id, state, created_at) VALUES (?, ?, 'open', ?)").run(kind, conversationId, nowIso()).lastInsertRowid,
  );
}

/** The client_ref a send answering the request carries. */
export const webClientRef = (requestId: number): string => `web:${requestId}`;
