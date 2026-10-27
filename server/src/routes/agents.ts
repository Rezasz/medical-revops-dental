import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  CATEGORY_KEY_PATTERN,
  MAX_LEAD_TYPES,
  type Agent,
  type AgentWithWa,
  type CreateAgentResponse,
  type PinIssueResult,
  type WaSessionView,
} from '../contracts.js';
import { getAgentRow, listAgents, listPlaybooks, rowToAgent, tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const name = z.string().trim().min(1).max(80);
// Empty strings from the form mean "not set".
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v === '' ? null : v));

const agentFields = {
  first_name: name,
  last_name: name,
  email: z
    .union([z.literal(''), z.email().max(200)])
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  whatsapp: z.string().trim().min(1).max(40),
  categories: z.array(z.string().regex(new RegExp(CATEGORY_KEY_PATTERN))).max(MAX_LEAD_TYPES),
  bitrix_user_id: optional(40),
  bayut_agent_ref: optional(80),
  pf_agent_ref: optional(80),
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
    if (!phone) return sendError(reply, 400, 'invalid_number', 'Enter a valid WhatsApp number, e.g. +971 50 123 4567');
    // The business number sends the PINs and handovers; an agent on it would message themselves.
    if (phone === businessNumber) return sendError(reply, 400, 'business_number', 'That is the business number');
    const taken = db.prepare('SELECT id FROM agents WHERE whatsapp = ?').get(phone) as { id: number } | undefined;
    if (taken && taken.id !== selfId) return sendError(reply, 409, 'duplicate_whatsapp', 'Another agent uses that number');
    return phone;
  }

  // Demo agents (LD-28) are read-only: no edits, PINs or WhatsApp, so none can be made reachable or routable.
  const demoRefused = (reply: FastifyReply) =>
    sendError(reply, 409, 'demo_agent', 'This is a demo agent: it cannot be changed, sent a PIN or linked.');

  app.get('/api/agents', admin, async (): Promise<AgentWithWa[]> =>
    listAgents(db).map((a) => ({ ...a, wa: deps.waSessions.status(`agent:${a.id}`) })),
  );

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

    let id: number;
    try {
      id = Number(
        db
          .prepare(
            `INSERT INTO agents (first_name, last_name, email, whatsapp, categories, bitrix_user_id,
               bayut_agent_ref, pf_agent_ref, active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(a.first_name, a.last_name, a.email, phone, JSON.stringify([...new Set(a.categories)]), a.bitrix_user_id, a.bayut_agent_ref, a.pf_agent_ref, a.active ? 1 : 0)
          .lastInsertRowid,
      );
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
    const numberChanged = phone !== current.whatsapp;
    const deactivated = patch.active === false;

    try {
      tx(db, (t) => {
        t.prepare(
          `UPDATE agents SET first_name = ?, last_name = ?, email = ?, whatsapp = ?, categories = ?,
             bitrix_user_id = ?, bayut_agent_ref = ?, pf_agent_ref = ?, active = ?
           WHERE id = ?`,
        ).run(
          patch.first_name ?? current.first_name,
          patch.last_name ?? current.last_name,
          patch.email !== undefined ? patch.email : current.email,
          phone,
          patch.categories ? JSON.stringify([...new Set(patch.categories)]) : current.categories,
          patch.bitrix_user_id !== undefined ? patch.bitrix_user_id : current.bitrix_user_id,
          patch.bayut_agent_ref !== undefined ? patch.bayut_agent_ref : current.bayut_agent_ref,
          patch.pf_agent_ref !== undefined ? patch.pf_agent_ref : current.pf_agent_ref,
          patch.active === undefined ? current.active : patch.active ? 1 : 0,
          id,
        );
        // Deactivating must cut access at once, and reactivating must not bring old sessions back.
        if (deactivated) t.prepare('DELETE FROM sessions WHERE agent_id = ?').run(id);
      });
    } catch (err) {
      if (isUniqueViolation(err)) return sendError(reply, 409, 'duplicate_whatsapp', 'Another agent uses that number');
      throw err;
    }

    // The linked account would no longer match the agent's number, and a deactivated agent's chats must not be read.
    if (deactivated || numberChanged) await deps.waSessions.unlink(`agent:${id}`);
    return rowToAgent(getAgentRow(db, id)!);
  });

  app.post('/api/agents/:id/pin', admin, async (req, reply): Promise<PinIssueResult | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const row = id === null ? null : getAgentRow(db, id);
    if (id === null || !row) return sendError(reply, 404, 'not_found');
    if (row.demo) return demoRefused(reply);
    return deps.pins.issuePin(id);
  });

  app.post('/api/agents/:id/whatsapp/unlink', admin, async (req, reply): Promise<WaSessionView | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const row = id === null ? null : getAgentRow(db, id);
    if (id === null || !row) return sendError(reply, 404, 'not_found');
    if (row.demo) return demoRefused(reply);
    return deps.waSessions.unlink(`agent:${id}`);
  });
}
