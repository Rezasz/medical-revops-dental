import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import {
  CATEGORY_KEY_PATTERN,
  MAX_LEAD_TYPES,
  type Agent,
  type CreateAgentResponse,
  type PinIssueResult,
} from '../contracts.js';
import { getAgentRow, listAgents, listPlaybooks, nowIso, rowToAgent, tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const name = z.string().trim().min(1).max(80);
const agentFields = {
  first_name: name,
  last_name: name,
  email: z
    .union([z.literal(''), z.email().max(200)])
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  whatsapp: z.string().trim().min(1).max(40),
  categories: z.array(z.string().regex(new RegExp(CATEGORY_KEY_PATTERN))).max(MAX_LEAD_TYPES),
  active: z.boolean(),
};
const createBody = z.object(agentFields);
const patchBody = z.object(agentFields).partial();

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}

export async function agentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };
  const businessNumber = normalisePhone(deps.env.WA_BUSINESS_NUMBER) ?? deps.env.WA_BUSINESS_NUMBER;

  /** E.164 of a submitted number, or the error reply to send. */
  function checkNumber(reply: FastifyReply, raw: string, selfId?: number): string | FastifyReply {
    const phone = normalisePhone(raw);
    if (!phone) return sendError(reply, 400, 'invalid_number', 'Enter a valid WhatsApp number, e.g. +1 602 555 0123');
    // The business number sends the PINs and handovers; an agent on it would message themselves.
    if (phone === businessNumber) return sendError(reply, 400, 'business_number', 'That is the business number');
    const taken = db.prepare('SELECT id FROM agents WHERE whatsapp = ?').get(phone) as { id: number } | undefined;
    if (taken && taken.id !== selfId) return sendError(reply, 409, 'duplicate_whatsapp', 'Another agent uses that number');
    return phone;
  }

  // Demo agents (LD-28) are read-only: no edits or PINs, so none can be made reachable or routable.
  const demoRefused = (reply: FastifyReply) =>
    sendError(reply, 409, 'demo_agent', 'This is a demo agent: it cannot be changed or sent a PIN.');

  app.get('/api/agents', admin, async (): Promise<Agent[]> => listAgents(db));

  // A retired type may stay on an agent (it still owns that type's old leads); a type that never existed may not.
  const unknownType = (keys: string[]) => {
    const known = new Set(listPlaybooks(db).map((p) => p.category));
    return keys.some((k) => !known.has(k));
  };
  const unknownTypeError = (reply: FastifyReply) => sendError(reply, 400, 'invalid_request', 'categories: unknown lead type');

  app.post('/api/agents', admin, async (req, reply): Promise<CreateAgentResponse | FastifyReply> => {
    const body = createBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const phone = checkNumber(reply, body.data.whatsapp);
    if (typeof phone !== 'string') return phone;
    const a = body.data;
    if (unknownType(a.categories)) return unknownTypeError(reply);

    const actor = auditActorOf(req.user);
    let id: number;
    try {
      id = tx(db, (t) => {
        const created = Number(
          t
            .prepare(
              `INSERT INTO agents (first_name, last_name, email, whatsapp, categories, active, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(a.first_name, a.last_name, a.email, phone, JSON.stringify([...new Set(a.categories)]), a.active ? 1 : 0, nowIso())
            .lastInsertRowid,
        );
        recordAudit(t, { actor, action: 'staff.create', target: { kind: 'staff', id: created } });
        // Recorded before the send, so no PIN ever goes out unrecorded; a send that then fails leaves this entry.
        recordAudit(t, { actor, action: 'staff.pin_issue', target: { kind: 'staff', id: created } });
        return created;
      });
    } catch (err) {
      // Lost a race with a concurrent create of the same number.
      if (isUniqueViolation(err)) return sendError(reply, 409, 'duplicate_whatsapp', 'Another agent uses that number');
      throw err;
    }
    // The PIN goes out over WhatsApp and is never returned; a failure leaves the agent created and the admin can resend.
    const pin = await deps.pins.issuePin(id);
    return { agent: rowToAgent(getAgentRow(db, id)!), pin };
  });

  app.patch('/api/agents/:id', admin, async (req, reply): Promise<Agent | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const current = id === null ? null : getAgentRow(db, id);
    if (id === null || !current) return sendError(reply, 404, 'not_found');
    if (current.demo) return demoRefused(reply);
    const body = patchBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const patch = body.data;
    if (patch.categories && unknownType(patch.categories)) return unknownTypeError(reply);

    let phone = current.whatsapp;
    if (patch.whatsapp !== undefined) {
      const checked = checkNumber(reply, patch.whatsapp, id);
      if (typeof checked !== 'string') return checked;
      phone = checked;
    }
    const deactivated = patch.active === false;
    const categories = patch.categories ? JSON.stringify([...new Set(patch.categories)]) : current.categories;
    // Field names only: the old and new values never reach the audit log.
    const changed = [
      patch.first_name !== undefined && patch.first_name !== current.first_name && 'first_name',
      patch.last_name !== undefined && patch.last_name !== current.last_name && 'last_name',
      patch.email !== undefined && patch.email !== current.email && 'email',
      phone !== current.whatsapp && 'whatsapp',
      categories !== current.categories && 'categories',
    ].filter((f): f is string => typeof f === 'string');
    const active = patch.active === undefined ? current.active : patch.active ? 1 : 0;
    const actor = auditActorOf(req.user);
    const target = { kind: 'staff', id };

    try {
      tx(db, (t) => {
        t.prepare(
          `UPDATE agents SET first_name = ?, last_name = ?, email = ?, whatsapp = ?, categories = ?, active = ?
           WHERE id = ?`,
        ).run(
          patch.first_name ?? current.first_name,
          patch.last_name ?? current.last_name,
          patch.email !== undefined ? patch.email : current.email,
          phone,
          categories,
          active,
          id,
        );
        // Deactivating must cut access at once, and reactivating must not bring old sessions back.
        if (deactivated) t.prepare('DELETE FROM sessions WHERE agent_id = ?').run(id);
        if (changed.length) recordAudit(t, { actor, action: 'staff.update', target, detail: { fields: changed.join(',') } });
        if (active !== current.active) recordAudit(t, { actor, action: active ? 'staff.activate' : 'staff.deactivate', target });
      });
    } catch (err) {
      if (isUniqueViolation(err)) return sendError(reply, 409, 'duplicate_whatsapp', 'Another agent uses that number');
      throw err;
    }

    return rowToAgent(getAgentRow(db, id)!);
  });

  app.post('/api/agents/:id/pin', admin, async (req, reply): Promise<PinIssueResult | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const row = id === null ? null : getAgentRow(db, id);
    if (id === null || !row) return sendError(reply, 404, 'not_found');
    if (row.demo) return demoRefused(reply);
    // Recorded before the send: a refused entry stops the PIN (500), so none goes out unrecorded. A send that then
    // fails leaves the entry and is reported to the admin as before.
    recordAudit(db, { actor: auditActorOf(req.user), action: 'staff.pin_issue', target: { kind: 'staff', id } });
    return deps.pins.issuePin(id);
  });
}
