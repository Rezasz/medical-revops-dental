// The inbox API (spec G1, §6.4, §6.13): the list, one thread's timeline, and every staff action on a conversation.
// The two reads need a signed-in user: staff of either role, or the owner as break-glass, whose list reads and openings
// are audited. Every write needs a staff member. Errors carry a code and, for a refused field, its name: never an id, a
// name, an address or message text.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit/index.js';
import { CONVERSATION_STATUSES, PRIORITIES, type SessionUser } from '../contracts.js';
import { addressOk } from '../conversations/core.js';
import { getCrmPatient } from '../crm/read.js';
import { listStaff } from '../db/agents.js';
import type { AppDeps } from '../deps.js';
import { conversationFor } from '../gate/gate.js';
import { intParam, requireStaffMember, requireUser, sendError } from '../http.js';
import {
  addStaffNote,
  approveDraft,
  assignConversation,
  changeLabels,
  discardDraft,
  InboxError,
  linkPatient,
  recordListRead,
  recordView,
  sendReply,
  setAssistant,
  setPriority,
  setStatus,
  setTeam,
  type InboxActor,
} from '../inbox/actions.js';
import { getInboxDetail, INBOX_LIMIT, InvalidCursorError, listInbox } from '../inbox/queries.js';
import { InvalidBeforeError, listTimeline, TIMELINE_LIMIT } from '../inbox/timeline.js';
import { normalisePhone } from '../lib/phone.js';

const CLIENT_REF = /^[A-Za-z0-9_.:-]{1,128}$/;
const ref = z.string().max(64);

// Query strings: unknown keys are ignored; a refused value is never echoed back.
const listQuery = z.object({
  view: z.enum(['mine', 'unassigned', 'all']).optional(),
  status: z.enum(CONVERSATION_STATUSES).optional(),
  kind: z.enum(['patient', 'operations']).optional(),
  team: ref.optional(),
  label: ref.optional(),
  q: z.string().max(100).optional(),
  cursor: z.string().min(1).max(600).optional(),
  limit: z.coerce.number().int().min(INBOX_LIMIT.min).max(INBOX_LIMIT.max).optional(),
});
const threadQuery = z.object({
  before: z.string().min(1).max(40).optional(),
  limit: z.coerce.number().int().min(TIMELINE_LIMIT.min).max(TIMELINE_LIMIT.max).optional(),
});

// The per-channel length of a reply is the action's to check (it needs the conversation's channel); these are the outer bounds.
const replyBody = z.strictObject({ body: z.string().min(1).max(20_000), subject: z.string().max(300).nullable().optional(), client_ref: z.string().regex(CLIENT_REF) });
const noteBody = z.strictObject({ body: z.string().min(1).max(4000) });
const approveBody = z.strictObject({ body: z.string().min(1).max(20_000).optional(), client_ref: z.string().regex(CLIENT_REF) });
const assignBody = z.strictObject({ staff_id: z.number().int().positive().nullable() });
const teamBody = z.strictObject({ team_key: ref.min(1).nullable() });
const labelsBody = z.strictObject({ add: z.array(ref.min(1)).max(20).optional(), remove: z.array(ref.min(1)).max(20).optional() });
const priorityBody = z.strictObject({ priority: z.enum(PRIORITIES) });
const statusBody = z.strictObject({ status: z.enum(CONVERSATION_STATUSES), snoozed_until: z.string().max(40).optional() });
const assistantBody = z.strictObject({ mode: z.enum(['on', 'paused', 'off']), minutes: z.number().finite().optional() });
const patientBody = z.strictObject({ patient_id: ref.min(1).nullable() });
const startBody = z.strictObject({ patient_id: ref.min(1), channel: z.enum(['sms', 'whatsapp', 'email']) });

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

const STATUS: Record<InboxError['code'], number> = {
  not_found: 404,
  unknown_patient: 404,
  unknown_staff: 400,
  unknown_team: 400,
  unknown_label: 400,
  invalid_input: 400,
  invalid_snooze: 400,
  draft_settled: 409,
  pending_draft: 409,
};

/** The reply for an action's refusal; anything else is rethrown. */
function refused(reply: FastifyReply, err: unknown): FastifyReply {
  if (!(err instanceof InboxError)) throw err;
  if (err.code === 'invalid_input') return sendError(reply, 400, 'invalid_request', `invalid: ${err.field ?? 'body'}`);
  return sendError(reply, STATUS[err.code], err.code);
}

/**
 * Whether WhatsApp is offered, decided as the channel registry's `whatsappReady` decides it: an enabled channel
 * integration holds the role and the business session is linked. Read here rather than by asking the registry for a
 * provider, which only the gate does.
 */
function whatsappOffered(deps: AppDeps): boolean {
  const enabled = deps.db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = 'whatsapp' AND enabled = 1").get() !== undefined;
  return enabled && deps.waSessions.status('business').status === 'linked';
}

/** The patient's address on the channel, in the form the conversation core takes; null when there is none it would take. */
function addressFor(channel: 'sms' | 'whatsapp' | 'email', patient: { phone: string | null; email: string | null }): string | null {
  const address = channel === 'email' ? (patient.email?.trim().toLowerCase() ?? '') : (normalisePhone(patient.phone) ?? '');
  return address !== '' && addressOk(channel, address) ? address : null;
}

/** The owner is break-glass; staff carry their id. */
function actorOf(user: SessionUser | null): InboxActor {
  return user?.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass' };
}

export async function inboxRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const guarded = { preHandler: requireUser };
  // Every write: the break-glass owner reads the inbox and never writes to it or sends to a patient.
  const staffOnly = { preHandler: requireStaffMember };

  app.get('/api/inbox', guarded, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const staffId = req.user?.kind === 'staff' ? req.user.staff_id : null;
    let page: ReturnType<typeof listInbox>;
    try {
      page = listInbox(db, staffId, q.data);
    } catch (err) {
      if (err instanceof InvalidCursorError) return sendError(reply, 400, 'invalid_request', 'invalid: cursor');
      throw err;
    }
    recordListRead(db, actorOf(req.user));
    return page;
  });

  // Who "Assign to…" offers: the active staff, by name, with nothing about how to reach them or their role.
  app.get('/api/inbox/assignees', guarded, async () => ({
    staff: listStaff(db)
      .filter((s) => s.active)
      .map((s) => ({ id: s.id, name: `${s.first_name} ${s.last_name}`, title: s.title })),
  }));

  app.get<{ Params: { id: string } }>('/api/inbox/:id', guarded, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const q = threadQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const conversation = getInboxDetail(db, id);
    if (!conversation) return sendError(reply, 404, 'not_found');
    let page: ReturnType<typeof listTimeline>;
    try {
      page = listTimeline(db, id, { ...(q.data.before !== undefined ? { before: q.data.before } : {}), ...(q.data.limit !== undefined ? { limit: q.data.limit } : {}) });
    } catch (err) {
      if (err instanceof InvalidBeforeError) return sendError(reply, 400, 'invalid_request', 'invalid: before');
      throw err;
    }
    // Opening the thread is audited; reading an older page of it is not another opening.
    if (q.data.before === undefined) recordView(db, id, actorOf(req.user));
    return { conversation, timeline: page.timeline, next_before: page.next_before };
  });

  // ───────────── reply, notes, drafts ─────────────

  app.post<{ Params: { id: string } }>('/api/inbox/:id/reply', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = replyBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return await sendReply(deps, id, actorOf(req.user), body.data);
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/notes', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = noteBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { entry: addStaffNote(db, id, actorOf(req.user), body.data.body) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string; messageId: string } }>('/api/inbox/:id/drafts/:messageId/approve', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    const messageId = intParam(req.params.messageId);
    if (id === null || messageId === null) return sendError(reply, 404, 'not_found');
    const body = approveBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return await approveDraft(deps, id, messageId, actorOf(req.user), body.data);
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string; messageId: string } }>('/api/inbox/:id/drafts/:messageId/discard', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    const messageId = intParam(req.params.messageId);
    if (id === null || messageId === null) return sendError(reply, 404, 'not_found');
    try {
      discardDraft(db, id, messageId, actorOf(req.user));
      return { ok: true as const };
    } catch (err) {
      return refused(reply, err);
    }
  });

  // ───────────── changes ─────────────

  app.post<{ Params: { id: string } }>('/api/inbox/:id/assign', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = assignBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: assignConversation(db, id, actorOf(req.user), body.data.staff_id) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/team', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = teamBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: setTeam(db, id, actorOf(req.user), body.data.team_key) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/labels', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = labelsBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: changeLabels(db, id, actorOf(req.user), { ...(body.data.add ? { add: body.data.add } : {}), ...(body.data.remove ? { remove: body.data.remove } : {}) }) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/priority', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = priorityBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: setPriority(db, id, actorOf(req.user), body.data.priority) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/status', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = statusBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: setStatus(db, id, actorOf(req.user), { status: body.data.status, ...(body.data.snoozed_until !== undefined ? { snoozed_until: body.data.snoozed_until } : {}) }) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/assistant', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = assistantBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: setAssistant(db, id, actorOf(req.user), { mode: body.data.mode, ...(body.data.minutes !== undefined ? { minutes: body.data.minutes } : {}) }) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/inbox/:id/patient', staffOnly, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = patientBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    try {
      return { item: linkPatient(db, id, actorOf(req.user), body.data.patient_id) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  // ───────────── starting a conversation ─────────────

  // The patient's thread on the channel, opened when there is none, and linked to them at the tier FD-100's rule gives
  // (a household's shared number links unverified). The first message is staff's to write, through the gate.
  app.post('/api/inbox/start', staffOnly, async (req, reply) => {
    const body = startBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { patient_id: patientId, channel } = body.data;
    const patient = getCrmPatient(db, patientId);
    if (!patient) return sendError(reply, 404, 'unknown_patient');
    // Everything is checked before anything is written.
    if (channel === 'whatsapp' && !whatsappOffered(deps)) return sendError(reply, 409, 'channel_unavailable');
    const address = addressFor(channel, patient);
    if (address === null) return sendError(reply, 409, 'no_address');
    const actor = actorOf(req.user);
    const { conversation, created } = conversationFor(deps, { channel, address }, actor);
    try {
      linkPatient(db, conversation.id, actor, patientId);
    } catch (err) {
      return refused(reply, err);
    }
    recordAudit(db, {
      actor: actor.kind === 'staff' ? { kind: 'staff', id: actor.id } : { kind: 'break_glass', id: null },
      action: 'conversation.start',
      target: { kind: 'patient', id: patientId },
      detail: { channel },
    });
    return { conversation_id: conversation.id, created };
  });
}
