import {
  AI_PAUSE_FOREVER,
  CLOSED_STATUSES,
  type Actor,
  type Category,
  type Lead,
  type LeadEventType,
  type LeadSource,
  type LeadStatus,
} from '../contracts.js';
import { nowIso, parseJson, type Db } from './core.js';

export interface LeadRow {
  id: number;
  source: LeadSource;
  external_id: string;
  name: string | null;
  phone: string;
  email: string | null;
  category: Category | null;
  status: LeadStatus;
  attention_reason: string | null;
  collected: string;
  summary: string | null;
  listing_ref: string | null;
  portal_agent_ref: string | null;
  agent_id: number | null;
  bitrix_lead_id: string | null;
  bitrix_sync_error: string | null;
  opening_sent_at: string | null;
  ai_paused_until: string | null;
  demo: number;
  raw_payload: string | null;
  created_at: string;
  updated_at: string;
}

/** Column list for SELECTs that leave out raw_payload. */
export const LEAD_COLUMNS = `id, source, external_id, name, phone, email, category, status, attention_reason,
  collected, summary, listing_ref, portal_agent_ref, agent_id, bitrix_lead_id, bitrix_sync_error,
  opening_sent_at, ai_paused_until, demo, created_at, updated_at`;

export function rowToLead(row: Omit<LeadRow, 'raw_payload'> & { raw_payload?: string | null }): Lead {
  const { raw_payload: _raw, collected, demo, ...rest } = row;
  return { ...rest, demo: demo === 1, collected: parseJson<Record<string, string>>(collected, {}) };
}

export function getLead(db: Db, id: number): Lead | null {
  const row = db.prepare(`SELECT ${LEAD_COLUMNS} FROM leads WHERE id = ?`).get(id) as LeadRow | undefined;
  return row ? rowToLead(row) : null;
}

export function insertLeadEvent(
  db: Db,
  e: {
    lead_id: number;
    type: LeadEventType;
    actor: Actor;
    from_status?: LeadStatus | null;
    to_status?: LeadStatus | null;
    agent_id?: number | null;
    created_at?: string;
  },
): void {
  db.prepare(
    `INSERT INTO lead_events (lead_id, type, from_status, to_status, agent_id, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(e.lead_id, e.type, e.from_status ?? null, e.to_status ?? null, e.agent_id ?? null, e.actor, e.created_at ?? nowIso());
}

export interface NewLead {
  source: LeadSource;
  external_id: string;
  phone: string;
  name?: string | null;
  email?: string | null;
  category?: Category | null;
  status?: LeadStatus;
  listing_ref?: string | null;
  portal_agent_ref?: string | null;
  raw_payload?: unknown;
  demo?: boolean;
  created_at?: string;
}

/**
 * Inserts a lead and its 'created' event. Returns null when (source, external_id) already exists,
 * so a repeated portal delivery is a no-op.
 */
export function insertLead(db: Db, l: NewLead, actor: Actor = 'system'): Lead | null {
  const created = l.created_at ?? nowIso();
  const status = l.status ?? 'new';
  return db.transaction(() => {
    const res = db
      .prepare(
        `INSERT INTO leads (source, external_id, name, phone, email, category, status, listing_ref,
           portal_agent_ref, raw_payload, demo, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, external_id) DO NOTHING`,
      )
      .run(
        l.source,
        l.external_id,
        l.name ?? null,
        l.phone,
        l.email ?? null,
        l.category ?? null,
        status,
        l.listing_ref ?? null,
        l.portal_agent_ref ?? null,
        l.raw_payload === undefined ? null : JSON.stringify(l.raw_payload),
        l.demo ? 1 : 0,
        created,
        created,
      );
    if (res.changes === 0) return null;
    const id = Number(res.lastInsertRowid);
    insertLeadEvent(db, { lead_id: id, type: 'created', actor, to_status: status, created_at: created });
    return getLead(db, id);
  })();
}

export interface StatusChange {
  from: LeadStatus;
  to: LeadStatus;
  changed: boolean;
}

/**
 * The only way any code changes a lead's status or assignment. Call it inside the caller's
 * transaction (pass the same db handle); it writes lead_events in that transaction.
 * - status changes write a 'status' event (from → to);
 * - a different agentId writes an 'assigned' event and sets leads.agent_id.
 */
export function changeLeadStatus(
  tx: Db,
  leadId: number,
  toStatus: LeadStatus,
  actor: Actor,
  agentId?: number | null,
): StatusChange {
  return tx.transaction(() => {
    const cur = tx.prepare('SELECT status, agent_id FROM leads WHERE id = ?').get(leadId) as
      | { status: LeadStatus; agent_id: number | null }
      | undefined;
    if (!cur) throw new Error(`lead ${leadId} not found`);
    const now = nowIso();
    const assigning = agentId !== undefined && agentId !== cur.agent_id;
    const statusChanged = cur.status !== toStatus;
    if (!statusChanged && !assigning) return { from: cur.status, to: toStatus, changed: false };

    tx.prepare('UPDATE leads SET status = ?, agent_id = ?, updated_at = ? WHERE id = ?').run(
      toStatus,
      assigning ? agentId : cur.agent_id,
      now,
      leadId,
    );
    if (assigning) {
      insertLeadEvent(tx, { lead_id: leadId, type: 'assigned', actor, agent_id: agentId, created_at: now });
    }
    if (statusChanged) {
      insertLeadEvent(tx, {
        lead_id: leadId,
        type: 'status',
        actor,
        from_status: cur.status,
        to_status: toStatus,
        agent_id: assigning ? agentId : cur.agent_id,
        created_at: now,
      });
    }
    return { from: cur.status, to: toStatus, changed: true };
  })();
}

/** Pauses the AI until `until` (ISO) and records an ai_paused event. */
export function pauseAi(db: Db, leadId: number, until: string, actor: Actor): void {
  db.transaction(() => {
    const now = nowIso();
    db.prepare('UPDATE leads SET ai_paused_until = ?, updated_at = ? WHERE id = ?').run(until, now, leadId);
    insertLeadEvent(db, { lead_id: leadId, type: 'ai_paused', actor, created_at: now });
  })();
}

export function pauseAiForHours(db: Db, leadId: number, hours: number, actor: Actor): void {
  pauseAi(db, leadId, new Date(Date.now() + hours * 3_600_000).toISOString(), actor);
}

export function resumeAi(db: Db, leadId: number, actor: Actor): void {
  db.transaction(() => {
    const now = nowIso();
    db.prepare('UPDATE leads SET ai_paused_until = NULL, updated_at = ? WHERE id = ?').run(now, leadId);
    insertLeadEvent(db, { lead_id: leadId, type: 'ai_resumed', actor, created_at: now });
  })();
}

export function isAiPaused(lead: Pick<Lead, 'ai_paused_until'>, now: Date = new Date()): boolean {
  return lead.ai_paused_until !== null && lead.ai_paused_until > now.toISOString();
}

/** The single rule for whether the AI may answer a lead (spec §6, §8, §9). */
export function aiMayReply(lead: Pick<Lead, 'status' | 'ai_paused_until'>, now: Date = new Date()): boolean {
  if ((CLOSED_STATUSES as readonly string[]).includes(lead.status)) return false;
  return !isAiPaused(lead, now);
}

export { AI_PAUSE_FOREVER };

/** Sets the "Needs you" flag; reason must start with an AttentionKind, e.g. "ai_error: timeout". */
export function setAttention(db: Db, leadId: number, reason: string): void {
  db.prepare('UPDATE leads SET attention_reason = ?, updated_at = ? WHERE id = ?').run(reason, nowIso(), leadId);
}

export function clearAttention(db: Db, leadId: number): void {
  db.prepare('UPDATE leads SET attention_reason = NULL, updated_at = ? WHERE id = ?').run(nowIso(), leadId);
}

/** Merges fields into leads.collected. */
export function saveCollected(db: Db, leadId: number, fields: Record<string, string>): Lead {
  return db.transaction(() => {
    const lead = getLead(db, leadId);
    if (!lead) throw new Error(`lead ${leadId} not found`);
    const merged = { ...lead.collected, ...fields };
    db.prepare('UPDATE leads SET collected = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(merged), nowIso(), leadId);
    return { ...lead, collected: merged };
  })();
}

/** Updates plain lead columns. Never status or agent_id — use changeLeadStatus for those. */
export function updateLeadFields(
  db: Db,
  leadId: number,
  fields: Partial<
    Pick<
      Lead,
      | 'name'
      | 'email'
      | 'category'
      | 'summary'
      | 'bitrix_lead_id'
      | 'bitrix_sync_error'
      | 'opening_sent_at'
      | 'listing_ref'
      | 'portal_agent_ref'
    >
  >,
): void {
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  if (keys.length === 0) return;
  const allowed = new Set([
    'name',
    'email',
    'category',
    'summary',
    'bitrix_lead_id',
    'bitrix_sync_error',
    'opening_sent_at',
    'listing_ref',
    'portal_agent_ref',
  ]);
  for (const k of keys) if (!allowed.has(k)) throw new Error(`updateLeadFields: ${k} not allowed`);
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE leads SET ${sets}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), nowIso(), leadId);
}

export type InboundMatch =
  | { kind: 'open'; lead: Lead }
  | { kind: 'personal'; lead: Lead }
  | { kind: 'none' };

/**
 * Matching an incoming business-number message to a lead (spec §6):
 * - newest lead with that phone is personal → { personal } (store on it, never wake the AI);
 * - else the newest lead whose status is not won/lost/personal → { open };
 * - else none → caller creates a new whatsapp lead with status new.
 */
export function findLeadForInbound(db: Db, phone: string): InboundMatch {
  const newest = db
    // Demo leads carry made-up numbers; a real person who happens to have one starts a real lead.
    .prepare(`SELECT ${LEAD_COLUMNS} FROM leads WHERE phone = ? AND demo = 0 ORDER BY created_at DESC, id DESC LIMIT 1`)
    .get(phone) as LeadRow | undefined;
  if (!newest) return { kind: 'none' };
  if (newest.status === 'personal') return { kind: 'personal', lead: rowToLead(newest) };
  const open = db
    .prepare(
      `SELECT ${LEAD_COLUMNS} FROM leads
       WHERE phone = ? AND demo = 0 AND status NOT IN ('won', 'lost', 'personal')
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(phone) as LeadRow | undefined;
  return open ? { kind: 'open', lead: rowToLead(open) } : { kind: 'none' };
}
