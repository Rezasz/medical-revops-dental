import type { Message, MessageAuthor, MessageDirection } from '../contracts.js';
import { nowIso, type Db } from './core.js';

export interface NewMessage {
  lead_id: number;
  direction: MessageDirection;
  author: MessageAuthor;
  text: string;
  wa_message_id?: string | null;
  agent_id?: number | null;
  created_at?: string;
}

/** Inserts a message. Returns null when wa_message_id was already stored (duplicate delivery). */
export function insertMessage(db: Db, m: NewMessage): Message | null {
  const created = m.created_at ?? nowIso();
  const res = db
    .prepare(
      `INSERT INTO messages (lead_id, direction, author, agent_id, text, wa_message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (wa_message_id) DO NOTHING`,
    )
    .run(m.lead_id, m.direction, m.author, m.agent_id ?? null, m.text, m.wa_message_id ?? null, created);
  if (res.changes === 0) return null;
  db.prepare('UPDATE leads SET updated_at = ? WHERE id = ?').run(created, m.lead_id);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(res.lastInsertRowid)) as Message;
}

export function messageExists(db: Db, waMessageId: string): boolean {
  return db.prepare('SELECT 1 FROM messages WHERE wa_message_id = ?').get(waMessageId) !== undefined;
}

/** All messages of a lead, oldest first. */
export function listMessages(db: Db, leadId: number): Message[] {
  return db.prepare('SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at, id').all(leadId) as Message[];
}

/**
 * The last `limit` messages of the AI conversation (excludes agent-chat messages, which have
 * agent_id set), oldest first.
 */
export function recentConversation(db: Db, leadId: number, limit = 30): Message[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE lead_id = ? AND agent_id IS NULL
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .all(leadId, limit) as Message[];
  return rows.reverse();
}

/** Messages the AI itself sent to the lead (the portal opening included). */
export function countAiReplies(db: Db, leadId: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE lead_id = ? AND author = 'ai'`).get(leadId) as { n: number }).n;
}

/** Replaces a stored message's text: a voice note's tag becomes tag + transcript once it is heard (LD-20). */
export function setMessageText(db: Db, id: number, text: string): void {
  db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(text, id);
}
