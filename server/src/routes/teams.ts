// The admin API for teams, labels and the reply-time promise targets (spec §6.4, §11.1). Reads need a signed-in user,
// writes an admin; every write is audited with ids, keys and field names only.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { LABEL_COLORS, type ConversationActor, type LabelRow, type SessionUser, type TeamRow } from '../contracts.js';
import { updateConversation } from '../conversations/core.js';
import {
  getPromiseTargets,
  PROMISE_TARGET_NAMES,
  promiseTargetsSchema,
  setPromiseTargets,
} from '../conversations/promises.js';
import { createLabel, createTeam, listLabels, listTeams, setTeamMembers } from '../conversations/teams.js';
import { ConversationError } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';

const KEY = /^[a-z][a-z0-9_]{1,31}$/;
const key = z.string().regex(KEY, 'must be 2-32 characters: a lower-case letter, then letters, digits or _');
const teamName = z.string().trim().min(1).max(60);
const labelName = z.string().trim().min(1).max(40);
const color = z.enum(LABEL_COLORS);

const createTeamBody = z.strictObject({ key, name: teamName });
const patchTeamBody = z.strictObject({ name: teamName.optional() }).refine((b) => b.name !== undefined, 'nothing to change');
const membersBody = z.strictObject({
  members: z
    .array(z.strictObject({ staff_id: z.number().int().positive(), is_lead: z.boolean().optional() }))
    .max(500),
});
const createLabelBody = z.strictObject({ key, name: labelName, color });
const patchLabelBody = z
  .strictObject({ name: labelName.optional(), color: color.optional() })
  .refine((b) => b.name !== undefined || b.color !== undefined, 'nothing to change');
const targetsBody = z.strictObject({ targets: promiseTargetsSchema });

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The conversation actor for a signed-in admin: the owner is break-glass, staff carry their id. */
function conversationActorOf(user: SessionUser | null): ConversationActor {
  return user?.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass' };
}

/** One write transaction; IMMEDIATE takes the write lock first, so a check and its write cannot be split by another connection. */
function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

/**
 * Deletes a team. A team still set on a conversation that is not resolved is kept (`in_use`). Otherwise its resolved
 * conversations move to no team through updateConversation (one `team` event each) and the team is deleted, all in
 * one transaction: an assignment racing the delete either lands first, and the delete answers in_use, or finds the
 * team gone.
 */
export function deleteTeam(db: Db, teamId: number, actor: ConversationActor): 'deleted' | 'in_use' | 'not_found' {
  return write(db, () => {
    if (!db.prepare('SELECT 1 FROM teams WHERE id = ?').get(teamId)) return 'not_found';
    if (db.prepare("SELECT 1 FROM conversations WHERE team_id = ? AND status != 'resolved' LIMIT 1").get(teamId)) return 'in_use';
    const resolved = db.prepare('SELECT id FROM conversations WHERE team_id = ? ORDER BY id').pluck().all(teamId) as number[];
    for (const id of resolved) updateConversation(db, id, { team_id: null }, actor);
    db.prepare('DELETE FROM teams WHERE id = ?').run(teamId); // team_members go with it
    return 'deleted';
  });
}

export async function teamRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };

  const teamRow = (id: number) => db.prepare('SELECT id, key, name, created_at FROM teams WHERE id = ?').get(id) as TeamRow | undefined;
  const labelRow = (id: number) => db.prepare('SELECT id, key, name, color, created_at FROM labels WHERE id = ?').get(id) as LabelRow | undefined;

  // ───────────── teams ─────────────

  app.get('/api/teams', reader, async () => {
    const names = new Map(
      (db.prepare('SELECT id, first_name, last_name FROM agents').all() as { id: number; first_name: string; last_name: string }[]).map((a) => [
        a.id,
        `${a.first_name} ${a.last_name}`.trim(),
      ]),
    );
    return {
      teams: listTeams(db).map((t) => ({
        id: t.id,
        key: t.key,
        name: t.name,
        members: t.members.map((m) => ({ staff_id: m.staff_id, name: names.get(m.staff_id) ?? '', is_lead: m.is_lead })),
      })),
    };
  });

  app.post('/api/teams', admin, async (req, reply) => {
    const body = createTeamBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const team = write(db, () => {
      if (db.prepare('SELECT 1 FROM teams WHERE key = ?').get(body.data.key)) return null;
      const created = createTeam(db, body.data);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'team.create', target: { kind: 'team', id: created.id }, detail: { key: created.key } });
      return created;
    });
    return team ? { team } : sendError(reply, 409, 'key_taken');
  });

  app.patch<{ Params: { id: string } }>('/api/teams/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !teamRow(id)) return sendError(reply, 404, 'not_found');
    const body = patchTeamBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const team = write(db, () => {
      if (!teamRow(id)) return null;
      db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(body.data.name, id);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'team.update', target: { kind: 'team', id }, detail: { fields: 'name' } });
      return teamRow(id) ?? null;
    });
    return team ? { team } : sendError(reply, 404, 'not_found');
  });

  app.put<{ Params: { id: string } }>('/api/teams/:id/members', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !teamRow(id)) return sendError(reply, 404, 'not_found');
    const body = membersBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const result = write(db, (): 'ok' | 'unknown_staff' | 'not_found' => {
      if (!teamRow(id)) return 'not_found';
      // Members are active staff: a deactivated member, a missing id and the owner (who has no staff row) are refused,
      // and nothing is written unless every member passes.
      for (const m of body.data.members) {
        if (!db.prepare('SELECT 1 FROM agents WHERE id = ? AND active = 1').get(m.staff_id)) return 'unknown_staff';
      }
      try {
        setTeamMembers(db, id, body.data.members);
      } catch (err) {
        if (err instanceof ConversationError && err.code === 'unknown_team') return 'not_found';
        throw err;
      }
      recordAudit(db, { actor: auditActorOf(req.user), action: 'team.members', target: { kind: 'team', id }, detail: {} });
      return 'ok';
    });
    if (result === 'unknown_staff') return sendError(reply, 400, 'unknown_staff');
    return result === 'ok' ? { ok: true } : sendError(reply, 404, 'not_found');
  });

  app.delete<{ Params: { id: string } }>('/api/teams/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const result = write(db, () => {
      const r = deleteTeam(db, id, conversationActorOf(req.user));
      if (r === 'deleted') recordAudit(db, { actor: auditActorOf(req.user), action: 'team.delete', target: { kind: 'team', id }, detail: {} });
      return r;
    });
    if (result === 'in_use') return sendError(reply, 409, 'team_in_use');
    return result === 'deleted' ? { ok: true } : sendError(reply, 404, 'not_found');
  });

  // ───────────── labels ─────────────

  app.get('/api/labels', reader, async () => ({ labels: listLabels(db) }));

  app.post('/api/labels', admin, async (req, reply) => {
    const body = createLabelBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const label = write(db, () => {
      if (db.prepare('SELECT 1 FROM labels WHERE key = ?').get(body.data.key)) return null;
      const created = createLabel(db, body.data);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'label.create', target: { kind: 'label', id: created.id }, detail: { key: created.key } });
      return created;
    });
    return label ? { label } : sendError(reply, 409, 'key_taken');
  });

  app.patch<{ Params: { id: string } }>('/api/labels/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !labelRow(id)) return sendError(reply, 404, 'not_found');
    const body = patchLabelBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const label = write(db, () => {
      const cur = labelRow(id);
      if (!cur) return null;
      const next = { name: body.data.name ?? cur.name, color: body.data.color ?? cur.color };
      db.prepare('UPDATE labels SET name = ?, color = ? WHERE id = ?').run(next.name, next.color, id);
      const fields = [body.data.name !== undefined ? 'name' : null, body.data.color !== undefined ? 'color' : null].filter((f) => f !== null);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'label.update', target: { kind: 'label', id }, detail: { fields: fields.join(',') } });
      return labelRow(id) ?? null;
    });
    return label ? { label } : sendError(reply, 404, 'not_found');
  });

  app.delete<{ Params: { id: string } }>('/api/labels/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const removed = write(db, () => {
      // conversation_labels rows go with the label (ON DELETE CASCADE)
      const info = db.prepare('DELETE FROM labels WHERE id = ?').run(id);
      if (info.changes === 0) return false;
      recordAudit(db, { actor: auditActorOf(req.user), action: 'label.delete', target: { kind: 'label', id }, detail: {} });
      return true;
    });
    return removed ? { ok: true } : sendError(reply, 404, 'not_found');
  });

  // ───────────── promise targets ─────────────

  app.get('/api/settings/promises', reader, async () => ({ targets: getPromiseTargets(db) }));

  app.put('/api/settings/promises', admin, async (req, reply) => {
    const body = targetsBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // A promise that is already running keeps its due until the conversation next changes; new ones use these targets.
    write(db, () => {
      const current = getPromiseTargets(db);
      const changed = PROMISE_TARGET_NAMES.filter((name) => JSON.stringify(current[name]) !== JSON.stringify(body.data.targets[name]));
      setPromiseTargets(db, body.data.targets);
      if (changed.length > 0) {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'promise_targets.update', detail: { fields: changed.join(',') } });
      }
    });
    return { targets: getPromiseTargets(db) };
  });
}
