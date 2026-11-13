// The calls API (FD-64, spec §6.10). The list, one call and its transcript: any signed-in user, the same people who read
// the voice thread in the inbox. Opening a call writes `call.view` at most once per reader and call every 10 minutes; a
// list for one patient writes FD-19's `patient.view` (section `calls`); list polling is not audited. The voice agent's
// settings: any user reads them, an admin changes them, audited by key and only when they change. Error bodies carry
// codes and field names only.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { CALL_FILTERS } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { nowMs, realNowMs } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getVoiceSettings, greetingProblem, saveVoiceSettings, VOICE_SETTINGS_KEY, voiceReadiness, voiceSettingsSchema } from './coverage.js';
import { callDetail, callStats, listCalls, practiceDay } from './read.js';

/** One `call.view` per reader and call in this much real time. */
export const CALL_VIEW_AUDIT_WINDOW_MS = 10 * 60_000;

const listQuery = z.strictObject({
  filter: z.enum(CALL_FILTERS).optional(),
  day: z.iso.date().optional(),
  patient_id: z.string().min(1).max(64).optional(),
  before: z.string().regex(/^[1-9]\d{0,15}$/).optional(),
  limit: z.string().regex(/^\d{1,3}$/).optional(),
});

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

export async function callRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  /** At most one `call.view` per reader and call every CALL_VIEW_AUDIT_WINDOW_MS, on real time. */
  function auditCallView(req: FastifyRequest, id: number): void {
    const actor = auditActorOf(req.user);
    db.transaction(() => {
      const since = new Date(realNowMs() - CALL_VIEW_AUDIT_WINDOW_MS).toISOString();
      const seen = db
        .prepare(
          `SELECT 1 FROM audit_log WHERE action = 'call.view' AND actor_kind = ? AND actor_id IS ? AND target_kind = 'call' AND target_id = ? AND at > ? LIMIT 1`,
        )
        .get(actor.kind, actor.id ?? null, String(id), since);
      if (!seen) recordAudit(db, { actor, action: 'call.view', target: { kind: 'call', id } });
    }).immediate();
  }

  app.get('/api/calls', { preHandler: requireUser }, async (req, reply) => {
    const q = listQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const limit = q.data.limit === undefined ? 50 : Number(q.data.limit);
    if (limit < 1 || limit > 100) return sendError(reply, 400, 'invalid_request', 'invalid: limit');
    const day = q.data.day ?? practiceDay(new Date(nowMs()));
    const page = listCalls(db, {
      filter: q.data.filter ?? 'all',
      day: q.data.day ?? null,
      patient_id: q.data.patient_id ?? null,
      before: q.data.before === undefined ? null : Number(q.data.before),
      limit,
    });
    if (q.data.patient_id !== undefined) {
      recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.view', target: { kind: 'patient', id: q.data.patient_id }, detail: { section: 'calls' } });
    }
    return { ...page, stats: callStats(db, { from: day, to: day }, getPracticeProfile(db, deps.log)) };
  });

  app.get<{ Params: { id: string } }>('/api/calls/:id', { preHandler: requireUser }, async (req, reply) => {
    const id = intParam(req.params.id);
    const call = id === null ? null : callDetail(db, id);
    if (id === null || call === null) return sendError(reply, 404, 'not_found');
    auditCallView(req, id);
    return { call };
  });

  app.get('/api/voice/settings', { preHandler: requireUser }, async () => ({ settings: getVoiceSettings(db), ready: voiceReadiness(deps) }));

  app.put('/api/voice/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const body = voiceSettingsSchema.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const problem = greetingProblem(body.data.greeting, humanFirstName(getAssistantSettings(db)));
    if (problem !== null) return sendError(reply, 400, problem);
    db.transaction(() => {
      const before = getVoiceSettings(db);
      if (before.coverage === body.data.coverage && before.greeting === body.data.greeting) return;
      saveVoiceSettings(db, body.data);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: VOICE_SETTINGS_KEY } });
    }).immediate();
    return { settings: getVoiceSettings(db), ready: voiceReadiness(deps) };
  });
}
