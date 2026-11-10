import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { generateTemporaryPassword, hashPassword } from '../auth/passwords.js';
import { staffIdOf } from '../auth/roles.js';
import {
  CATEGORY_KEY_PATTERN,
  MAX_LEAD_TYPES,
  type CreateStaffResponse,
  type PinIssueResult,
  type StaffMember,
  type TemporaryPasswordResponse,
} from '../contracts.js';
import { getAgentRow, listPlaybooks, listStaff, nowIso, rowToStaff, tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const name = z.string().trim().min(1).max(80);
const staffFields = {
  first_name: name,
  // May be empty: some staff go by one name (the Atlantic seed's office manager).
  last_name: z.string().trim().max(80),
  // Required: FD-90 signs staff in by email.
  email: z.email().max(200),
  whatsapp: z.string().trim().min(1).max(40),
  categories: z.array(z.string().regex(new RegExp(CATEGORY_KEY_PATTERN))).max(MAX_LEAD_TYPES),
  active: z.boolean(),
  role: z.enum(['admin', 'staff']),
  title: z
    .string()
    .trim()
    .max(80)
    .nullable()
    .transform((v) => (v === '' ? null : v)),
};
const createBody = z.object(staffFields);
const patchBody = z.object(staffFields).partial();

/** Thrown inside the write transaction when the change would leave no active staff admin; rolls the write back. */
class LastAdminError extends Error {
  override name = 'LastAdminError';
}

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/** A unique violation on the email index (008_staff.sql), as opposed to the WhatsApp number's. */
function isEmailViolation(err: unknown): boolean {
  return isUniqueViolation(err) && err instanceof Error && err.message.includes('agents_email_unique');
}

/** Active staff admins; demo members are never active, and the owner has no row. */
function countActiveAdmins(db: AppDeps['db']): number {
  return db.prepare(`SELECT COUNT(*) FROM agents WHERE role = 'admin' AND active = 1 AND demo = 0`).pluck().get() as number;
}

export async function staffRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };
  const businessNumber = normalisePhone(deps.env.WA_BUSINESS_NUMBER) ?? deps.env.WA_BUSINESS_NUMBER;
  const duplicateEmail = (reply: FastifyReply) => sendError(reply, 409, 'duplicate_email', 'Another team member uses that email');
  const duplicateNumber = (reply: FastifyReply) => sendError(reply, 409, 'duplicate_whatsapp', 'Another team member uses that number');

  /** E.164 of a submitted number, or the error reply to send. */
  function checkNumber(reply: FastifyReply, raw: string, selfId?: number): string | FastifyReply {
    const phone = normalisePhone(raw);
    if (!phone) return sendError(reply, 400, 'invalid_number', 'Enter a valid WhatsApp number, e.g. +1 602 555 0123');
    // The business number sends the PINs and handovers; an agent on it would message themselves.
    if (phone === businessNumber) return sendError(reply, 400, 'business_number', 'That is the business number');
    const taken = db.prepare('SELECT id FROM agents WHERE whatsapp = ?').get(phone) as { id: number } | undefined;
    if (taken && taken.id !== selfId) return duplicateNumber(reply);
    return phone;
  }

  /** The error reply when another member already has this email in any case, else null. */
  function emailTaken(reply: FastifyReply, email: string, selfId?: number): FastifyReply | null {
    const taken = db.prepare('SELECT id FROM agents WHERE lower(email) = lower(?)').get(email) as { id: number } | undefined;
    return taken && taken.id !== selfId ? duplicateEmail(reply) : null;
  }

  // Demo agents (LD-28) are read-only: no edits or PINs, so none can be made reachable or routable.
  const demoRefused = (reply: FastifyReply) =>
    sendError(reply, 409, 'demo_agent', 'This is a demo team member: it cannot be changed or sent a PIN.');

  app.get('/api/staff', admin, async (): Promise<StaffMember[]> => listStaff(db));

  // A retired type may stay on an agent (it still owns that type's old leads); a type that never existed may not.
  const unknownType = (keys: string[]) => {
    const known = new Set(listPlaybooks(db).map((p) => p.category));
    return keys.some((k) => !known.has(k));
  };
  const unknownTypeError = (reply: FastifyReply) => sendError(reply, 400, 'invalid_request', 'categories: unknown lead type');

  app.post('/api/staff', admin, async (req, reply): Promise<CreateStaffResponse | FastifyReply> => {
    const body = createBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const phone = checkNumber(reply, body.data.whatsapp);
    if (typeof phone !== 'string') return phone;
    const a = body.data;
    if (unknownType(a.categories)) return unknownTypeError(reply);
    const emailRefused = emailTaken(reply, a.email);
    if (emailRefused) return emailRefused;

    const actor = auditActorOf(req.user);
    let id: number;
    try {
      id = tx(db, (t) => {
        const created = Number(
          t
            .prepare(
              `INSERT INTO agents (first_name, last_name, email, whatsapp, categories, active, role, title, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              a.first_name,
              a.last_name,
              a.email,
              phone,
              JSON.stringify([...new Set(a.categories)]),
              a.active ? 1 : 0,
              a.role,
              a.title,
              nowIso(),
            )
            .lastInsertRowid,
        );
        recordAudit(t, { actor, action: 'staff.create', target: { kind: 'staff', id: created } });
        // Recorded before the send, so no PIN ever goes out unrecorded; a send that then fails leaves this entry.
        recordAudit(t, { actor, action: 'staff.pin_issue', target: { kind: 'staff', id: created } });
        return created;
      });
    } catch (err) {
      // Lost a race with a concurrent create of the same number or email.
      if (isEmailViolation(err)) return duplicateEmail(reply);
      if (isUniqueViolation(err)) return duplicateNumber(reply);
      throw err;
    }
    // The PIN goes out over WhatsApp and is never returned; a failure leaves the member created and the admin can resend.
    const pin = await deps.pins.issuePin(id);
    return { member: rowToStaff(getAgentRow(db, id)!), pin };
  });

  app.patch('/api/staff/:id', admin, async (req, reply): Promise<StaffMember | FastifyReply> => {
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
    if (patch.email !== undefined) {
      const emailRefused = emailTaken(reply, patch.email, id);
      if (emailRefused) return emailRefused;
    }
    const deactivated = patch.active === false;
    const role = patch.role ?? current.role;
    const title = patch.title !== undefined ? patch.title : current.title;
    const roleChanged = role !== current.role;
    const categories = patch.categories ? JSON.stringify([...new Set(patch.categories)]) : current.categories;
    // Field names only: the old and new values never reach the audit log.
    const changed = [
      patch.first_name !== undefined && patch.first_name !== current.first_name && 'first_name',
      patch.last_name !== undefined && patch.last_name !== current.last_name && 'last_name',
      patch.email !== undefined && patch.email !== current.email && 'email',
      phone !== current.whatsapp && 'whatsapp',
      categories !== current.categories && 'categories',
      roleChanged && 'role',
      title !== current.title && 'title',
    ].filter((f): f is string => typeof f === 'string');
    const active = patch.active === undefined ? current.active : patch.active ? 1 : 0;
    const actor = auditActorOf(req.user);
    const target = { kind: 'staff', id };
    // An active admin stops being one when demoted or deactivated.
    const losesAdmin = current.role === 'admin' && current.active === 1 && (role !== 'admin' || active !== 1);
    if (losesAdmin && staffIdOf(req.user) === id) {
      return sendError(reply, 409, 'self_change', 'You cannot remove your own admin role or deactivate yourself.');
    }

    try {
      tx(db, (t) => {
        t.prepare(
          `UPDATE agents SET first_name = ?, last_name = ?, email = ?, whatsapp = ?, categories = ?, active = ?, role = ?, title = ?
           WHERE id = ?`,
        ).run(
          patch.first_name ?? current.first_name,
          patch.last_name ?? current.last_name,
          patch.email !== undefined ? patch.email : current.email,
          phone,
          categories,
          active,
          role,
          title,
          id,
        );
        // Counted after the write, in the same transaction, so two demotions at once cannot both pass.
        if (losesAdmin && countActiveAdmins(t) === 0) throw new LastAdminError('no active admin would remain');
        // Deactivating must cut access at once, and reactivating must not bring old sessions back. A role change ends
        // the member's sessions too, so a session's lifetime always matches the role it was started with.
        if (deactivated || roleChanged) t.prepare('DELETE FROM sessions WHERE agent_id = ?').run(id);
        if (changed.length) recordAudit(t, { actor, action: 'staff.update', target, detail: { fields: changed.join(',') } });
        if (active !== current.active) recordAudit(t, { actor, action: active ? 'staff.activate' : 'staff.deactivate', target });
      });
    } catch (err) {
      if (err instanceof LastAdminError) return sendError(reply, 409, 'last_admin', 'The practice needs at least one active admin.');
      if (isEmailViolation(err)) return duplicateEmail(reply);
      if (isUniqueViolation(err)) return duplicateNumber(reply);
      throw err;
    }

    return rowToStaff(getAgentRow(db, id)!);
  });

  app.post('/api/staff/:id/pin', admin, async (req, reply): Promise<PinIssueResult | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const row = id === null ? null : getAgentRow(db, id);
    if (id === null || !row) return sendError(reply, 404, 'not_found');
    if (row.demo) return demoRefused(reply);
    // Recorded before the send: a refused entry stops the PIN (500), so none goes out unrecorded. A send that then
    // fails leaves the entry and is reported to the admin as before.
    recordAudit(db, { actor: auditActorOf(req.user), action: 'staff.pin_issue', target: { kind: 'staff', id } });
    return deps.pins.issuePin(id);
  });

  // The one place a password leaves the server: in this response, once. Only its hash is kept; the audit entry, the
  // logs and every later response carry none of it. There is no email reset: issuing again is how an admin resets.
  app.post('/api/staff/:id/temporary-password', admin, async (req, reply): Promise<TemporaryPasswordResponse | FastifyReply> => {
    const id = intParam((req.params as { id?: string }).id);
    const row = id === null ? null : getAgentRow(db, id);
    if (id === null || !row) return sendError(reply, 404, 'not_found');
    if (row.demo) return demoRefused(reply);
    // Issuing to yourself would end your own session before the password reached you.
    if (staffIdOf(req.user) === id) {
      return sendError(reply, 409, 'own_password', 'You cannot issue yourself a temporary password. Change your own password instead, or ask another admin.');
    }
    const password = generateTemporaryPassword();
    const hash = await hashPassword(password);
    tx(db, (t) => {
      // A fresh start: failures, lockouts and a void are cleared, and the member must replace it before anything else.
      t.prepare(
        `UPDATE agents SET password_hash = ?, password_must_change = 1, password_failed_count = 0, password_locked_until = NULL,
         password_lockouts = '[]' WHERE id = ?`,
      ).run(hash, id);
      // Also the admin's way to cut off a suspected compromise: the member is signed out everywhere.
      t.prepare('DELETE FROM sessions WHERE agent_id = ?').run(id);
      recordAudit(t, { actor: auditActorOf(req.user), action: 'staff.password_issue', target: { kind: 'staff', id } });
    });
    reply.header('cache-control', 'no-store');
    return { password };
  });
}
