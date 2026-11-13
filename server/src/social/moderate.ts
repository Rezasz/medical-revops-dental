// Hide a public comment (FD-77, spec §6.9): a named staff member hides a comment thread's top-level comment on its
// network through the `social` connector's hide_comment, the one module that names that tool. It is audited, the
// thread is marked, and a note reads "Hidden on {network}". It cannot be undone from the app. One hide per thread runs
// at a time in this process; a second is already_hidden and calls nothing. Logs carry ids and codes only.

import { recordAudit, type AuditInput } from '../audit/index.js';
import { addNote } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { networkLabel, SocialError } from './accounts.js';

const inFlight = new Set<number>();

const auditActorOf = (a: Actor): AuditInput['actor'] =>
  a.kind === 'staff' ? { kind: 'staff', id: a.id } : a.kind === 'break_glass' ? { kind: 'break_glass', id: null } : { kind: 'system', id: null };

/**
 * Throws SocialError not_found (no such conversation), not_a_comment (not a comment thread), already_hidden (hidden,
 * or a hide in flight), not_connected, no_connector or connector_error; on any of them nothing is marked.
 */
export async function hideComment(deps: Pick<AppDeps, 'db' | 'connectors' | 'log'>, conversationId: number, actor: Actor, signal: AbortSignal): Promise<void> {
  const { db } = deps;
  if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(conversationId)) throw new SocialError('not_found', 404);
  const thread = db
    .prepare('SELECT t.account_id, t.kind, t.external_ref, t.hidden, a.network, a.connected FROM social_threads t LEFT JOIN social_accounts a ON a.id = t.account_id WHERE t.conversation_id = ?')
    .get(conversationId) as { account_id: string; kind: string; external_ref: string; hidden: number; network: string | null; connected: number | null } | undefined;
  if (!thread || thread.kind !== 'comment') throw new SocialError('not_a_comment', 409);
  if (thread.hidden === 1 || inFlight.has(conversationId)) throw new SocialError('already_hidden', 409);
  if (thread.connected !== 1 || thread.network === null) throw new SocialError('not_connected', 409);
  const client = deps.connectors.forRole('social');
  if (!client) throw new SocialError('no_connector', 503);
  inFlight.add(conversationId);
  try {
    const res = await client.call('hide_comment', { account_id: thread.account_id, comment_id: thread.external_ref }, signal);
    if (!res.ok) {
      deps.log.warn({ conversation_id: conversationId, account_id: thread.account_id, code: res.code }, 'social hide failed');
      throw new SocialError('connector_error', 502);
    }
    const network = thread.network;
    db.transaction(() => {
      db.prepare('UPDATE social_threads SET hidden = 1 WHERE conversation_id = ?').run(conversationId);
      recordAudit(db, { actor: auditActorOf(actor), action: 'social.comment_hide', target: { kind: 'conversation', id: conversationId }, detail: { conversation: conversationId } });
      addNote(db, conversationId, `Hidden on ${networkLabel(network)}`, actor);
    })();
    deps.log.info({ conversation_id: conversationId, account_id: thread.account_id }, 'social comment hidden');
  } finally {
    inFlight.delete(conversationId);
  }
}
