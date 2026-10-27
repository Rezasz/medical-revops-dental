import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AGENT_SETTABLE_STATUSES,
  CATEGORY_KEY_PATTERN,
  LEAD_STATUSES,
  SOURCES,
  type Lead,
  type LeadDetail,
  type LeadListItem,
  type LeadStatus,
  type Message,
  type PlaybookField,
} from '../contracts.js';
import {
  LEAD_COLUMNS,
  changeLeadStatus,
  clearAttention,
  getPlaybook,
  isAiPaused,
  pauseAiForHours,
  resumeAi,
  rowToLead,
  tx,
  type LeadRow,
} from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const LIST_LIMIT = 500;

const listQuery = z.object({
  category: z.string().regex(new RegExp(CATEGORY_KEY_PATTERN)).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.enum(SOURCES).optional(),
  needs_agent: z.literal('1').optional(),
  attention: z.literal('1').optional(),
  q: z.string().trim().max(100).optional(),
});
const assignBody = z.object({ agent_id: z.number().int().positive() });
const messageBody = z.object({ text: z.string().trim().min(1).max(4000) });
const statusBody = z.object({ status: z.enum(AGENT_SETTABLE_STATUSES) });

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Statuses at which the Bitrix lead exists from the qualification step on: retry runs onQualified. */
const BEFORE_QUALIFIED: readonly LeadStatus[] = ['new', 'chatting', 'personal'];

/** Handover.assign errors the admin can act on, with the HTTP status they map to. */
const ASSIGN_ERRORS: Record<string, number> = {
  lead_not_found: 404,
  agent_not_found: 404,
  agent_inactive: 409,
  agent_demo: 409,
  lead_closed: 409,
  whatsapp_not_linked: 409,
};

export async function leadRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };
  const anyUser = { preHandler: requireUser };

  /** The agent a request is limited to, or null for the admin. Only call behind requireUser. */
  const scopeOf = (req: FastifyRequest): number | null => (req.user?.role === 'agent' ? req.user.agent_id : null);

  /**
   * Messages an agent may read: the AI conversation plus their own WhatsApp chat with the lead,
   * never another agent's.
   */
  function messagesFor(leadId: number, agentId: number | null): Message[] {
    return agentId === null
      ? (db.prepare('SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at, id').all(leadId) as Message[])
      : (db
          .prepare(
            `SELECT * FROM messages WHERE lead_id = ? AND (agent_id IS NULL OR agent_id = ?)
             ORDER BY created_at, id`,
          )
          .all(leadId, agentId) as Message[]);
  }

  /** One lead as the caller may see it; null when it does not exist or belongs to another agent. */
  function detailFor(leadId: number, agentId: number | null): LeadDetail | null {
    const row = (
      agentId === null
        ? db.prepare(`SELECT ${LEAD_COLUMNS} FROM leads WHERE id = ?`).get(leadId)
        : db.prepare(`SELECT ${LEAD_COLUMNS} FROM leads WHERE id = ? AND agent_id = ?`).get(leadId, agentId)
    ) as Omit<LeadRow, 'raw_payload'> | undefined;
    if (!row) return null;
    const lead: Lead = rowToLead(row);
    const fields: PlaybookField[] = lead.category ? (getPlaybook(db, lead.category)?.fields ?? []) : [];
    const agent =
      lead.agent_id === null
        ? null
        : ((db.prepare('SELECT id, first_name, last_name, whatsapp FROM agents WHERE id = ?').get(lead.agent_id) as LeadDetail['agent']) ?? null);
    return { lead, messages: messagesFor(leadId, agentId), fields, agent, ai_paused: isAiPaused(lead) };
  }

  /** Demo leads are for looking at: every action on one is refused before it can send, sync or change anything. */
  const demoRefused = (reply: FastifyReply): FastifyReply =>
    sendError(reply, 409, 'demo_lead', 'This is a demo lead: it cannot be messaged, assigned or changed.');

  /** Reads the :id param and returns the admin's detail view, or sends the 404 (or the demo 409). */
  function adminLead(req: FastifyRequest, reply: FastifyReply): { id: number } | FastifyReply {
    const id = intParam((req.params as { id?: string }).id);
    const detail = id === null ? null : detailFor(id, null);
    if (id === null || !detail) return sendError(reply, 404, 'not_found');
    if (detail.lead.demo) return demoRefused(reply);
    return { id };
  }

  app.get('/api/leads', anyUser, async (req, reply): Promise<LeadListItem[] | FastifyReply> => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) return invalid(reply, query.error);
    const f = query.data;
    if (f.category && !getPlaybook(deps.db, f.category)) return sendError(reply, 400, 'invalid_query', 'category: unknown lead type');
    const agentId = scopeOf(req);

    const where: string[] = [];
    const params: (string | number)[] = [];
    if (agentId !== null) {
      where.push('agent_id = ?');
      params.push(agentId);
    }
    if (f.category) (where.push('category = ?'), params.push(f.category));
    if (f.status) (where.push('status = ?'), params.push(f.status));
    if (f.source) (where.push('source = ?'), params.push(f.source));
    if (f.needs_agent) where.push(`status = 'needs_agent'`);
    if (f.attention) where.push('attention_reason IS NOT NULL');
    if (f.q) {
      // Phones are stored as E.164, so match what was typed with separators dropped, its normalised
      // form, and the local form without a leading 0 (050 123 → 50123).
      const typed = f.q.replace(/[\s().-]/g, '');
      const phones = new Set<string>([typed]);
      const normalised = normalisePhone(f.q);
      if (normalised) phones.add(normalised);
      if (typed.startsWith('0') && typed.length > 1) phones.add(typed.slice(1));
      const phoneLikes = [...phones].map(() => `phone LIKE ? ESCAPE '\\'`).join(' OR ');
      where.push(`(name LIKE ? ESCAPE '\\' OR ${phoneLikes})`);
      params.push(`%${escapeLike(f.q)}%`, ...[...phones].map((p) => `%${escapeLike(p)}%`));
    }

    // An agent's last message never comes from another agent's WhatsApp chat.
    const visible = agentId === null ? '' : 'AND (m.agent_id IS NULL OR m.agent_id = ?)';
    const visibleParams = agentId === null ? [] : [agentId];
    const sql = `SELECT ${LEAD_COLUMNS},
        (SELECT a.first_name || ' ' || a.last_name FROM agents a WHERE a.id = leads.agent_id) AS agent_name,
        (SELECT m.text FROM messages m WHERE m.lead_id = leads.id ${visible} ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_text,
        (SELECT m.created_at FROM messages m WHERE m.lead_id = leads.id ${visible} ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
      FROM leads ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY updated_at DESC, id DESC LIMIT ${LIST_LIMIT}`;
    const rows = db.prepare(sql).all(...visibleParams, ...visibleParams, ...params) as (Omit<LeadRow, 'raw_payload'> & {
      agent_name: string | null;
      last_message_text: string | null;
      last_message_at: string | null;
    })[];
    return rows.map(({ agent_name, last_message_text, last_message_at, ...row }) => {
      const lead = rowToLead(row);
      return { ...lead, agent_name, last_message_text, last_message_at, ai_paused: isAiPaused(lead) };
    });
  });

  app.get('/api/leads/:id', anyUser, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    // Another agent's lead looks exactly like a missing one.
    const detail = id === null ? null : detailFor(id, scopeOf(req));
    return detail ?? sendError(reply, 404, 'not_found');
  });

  app.post('/api/leads/:id/pause-ai', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    pauseAiForHours(db, found.id, deps.env.AI_PAUSE_HOURS, 'admin');
    return detailFor(found.id, null)!;
  });

  app.post('/api/leads/:id/resume-ai', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    tx(db, (t) => {
      resumeAi(t, found.id, 'admin');
      // A personal lead is one the AI wrote off as not an enquiry: resuming means it should talk again.
      if (detailFor(found.id, null)!.lead.status === 'personal') changeLeadStatus(t, found.id, 'chatting', 'admin');
    });
    return detailFor(found.id, null)!;
  });

  app.post('/api/leads/:id/assign', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    const body = assignBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const res = await deps.handover.assign(found.id, body.data.agent_id, 'admin');
    if (!res.ok) return sendError(reply, ASSIGN_ERRORS[res.error] ?? 502, res.error);
    return detailFor(found.id, null)!;
  });

  app.post('/api/leads/:id/messages', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    const body = messageBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // sendToLead stores the outgoing message itself.
    const sent = await deps.waSender.sendToLead(found.id, body.data.text, 'admin');
    if (!sent.ok) return sendError(reply, 409, sent.error);
    // Once the admin speaks the AI must not talk over them.
    pauseAiForHours(db, found.id, deps.env.AI_PAUSE_HOURS, 'admin');
    return detailFor(found.id, null)!;
  });

  app.post('/api/leads/:id/personal', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    tx(db, (t) => {
      changeLeadStatus(t, found.id, 'personal', 'admin');
      clearAttention(t, found.id);
    });
    return detailFor(found.id, null)!;
  });

  app.post('/api/leads/:id/bitrix-retry', admin, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const found = adminLead(req, reply);
    if (!('id' in found)) return found;
    const { status } = detailFor(found.id, null)!.lead;
    if (BEFORE_QUALIFIED.includes(status)) await deps.bitrix.ensureLead(found.id);
    else await deps.bitrix.onQualified(found.id);
    return detailFor(found.id, null)!;
  });

  // Agents on their own leads; the admin may also use it on any lead (they can change everything, spec §5).
  app.post('/api/leads/:id/status', anyUser, async (req, reply): Promise<LeadDetail | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const scope = scopeOf(req);
    const detail = id === null ? null : detailFor(id, scope);
    if (id === null || !detail) return sendError(reply, 404, 'not_found');
    if (detail.lead.demo) return demoRefused(reply);
    const body = statusBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const status = body.data.status;

    // Passing the agent's own id leaves the assignment unchanged (no 'assigned' event).
    const change = changeLeadStatus(db, id, status, scope === null ? 'admin' : 'agent', scope ?? undefined);
    if (change.changed) {
      const who = scope === null ? 'admin' : 'agent';
      // Not awaited: Bitrix being slow or down must not hold up the agent's button.
      deps.bitrix.addComment(id, `Status changed to ${status} by ${who}`).catch((err: unknown) => {
        deps.log.warn({ leadId: id, err: err instanceof Error ? err.message : 'unknown' }, 'bitrix status comment failed');
      });
    }
    return detailFor(id, scope)!;
  });
}
