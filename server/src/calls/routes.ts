// The calls API (FD-64, spec §6.10). The list, one call and its transcript: any signed-in user, the same people who read
// the voice thread in the inbox. Opening a call writes `call.view` at most once per reader and call every 10 minutes; a
// list for one patient writes FD-19's `patient.view` (section `calls`); list polling is not audited. The voice agent's
// settings: any user reads them, an admin changes them, audited by key and only when they change. Error bodies carry
// codes and field names only.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { CallbackError } from '../callbacks/book.js';
import { CALL_FILTERS, type VoiceAgentSettings, type VoiceReadiness } from '../contracts.js';
import { getCrmPatient } from '../crm/read.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireStaffMember, requireUser, sendError } from '../http.js';
import { now as clockNow, nowMs, realNowMs } from '../lib/clock.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { agentAnswers, getVoiceSettings, greetingProblem, saveVoiceSettings, VOICE_SETTINGS_KEY, voiceReadiness, voiceSettingsSchema } from './coverage.js';
import { callbackSlots, staffCallback, StaffCallbackError } from './callback.js';
import { logManualCall, ManualCallError, manualCallSchema } from './manual.js';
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

const slotsQuery = z.strictObject({ team_key: z.string().min(1).max(64) });
const callbackBody = z.strictObject({
  call_id: z.number().int().positive().optional(),
  patient_id: z.string().min(1).max(64).optional(),
  team_key: z.string().min(1).max(64),
  at: z.union([z.literal('asap'), z.iso.datetime({ offset: true })]),
});

/** Names the fields only: nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

export async function callRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  /** The settings page's answer: the settings, what is ready, and whether the agent would pick up a call now. */
  function voiceState(): { settings: VoiceAgentSettings; ready: VoiceReadiness; answering_now: boolean } {
    const settings = getVoiceSettings(db);
    const ready = voiceReadiness(deps);
    // The desk's busy state arrives with a call, so it is 'free' here: the overflow modes read false while the practice is open.
    const answering_now = ready.channel && ready.llm && agentAnswers(settings.coverage, { open: isOpenAt(clockNow(), getPracticeProfile(db, deps.log)), desk: 'free' });
    return { settings, ready, answering_now };
  }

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
    // As every patient section: an unknown patient is 404, and nothing is audited for it.
    if (q.data.patient_id !== undefined && getCrmPatient(db, q.data.patient_id) === null) return sendError(reply, 404, 'not_found');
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

  // A static path, so it wins over /api/calls/:id.
  app.get('/api/calls/callback-slots', { preHandler: requireUser }, async (req, reply) => {
    const q = slotsQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const slots = callbackSlots(deps, q.data.team_key);
    return slots ?? sendError(reply, 400, 'unknown_team');
  });

  app.post('/api/calls/callback', { preHandler: requireUser }, async (req, reply) => {
    const body = callbackBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { call_id, patient_id, team_key, at } = body.data;
    try {
      // The owner has no staff row: break-glass, as in the inbox.
      const actor = req.user?.kind === 'staff' ? ({ kind: 'staff', id: req.user.staff_id } as const) : ({ kind: 'break_glass' } as const);
      const callback = await staffCallback(deps, { ...(call_id !== undefined ? { call_id } : {}), ...(patient_id !== undefined ? { patient_id } : {}), team_key, at }, actor);
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'call.callback',
        target: call_id !== undefined ? { kind: 'call', id: call_id } : { kind: 'patient', id: patient_id as string },
        detail: { callback_id: callback.id },
      });
      return { callback };
    } catch (err) {
      if (err instanceof StaffCallbackError) {
        if (err.code === 'invalid_request') return sendError(reply, 400, 'invalid_request', 'invalid: call_id, patient_id');
        return sendError(reply, err.code === 'not_found' ? 404 : 400, err.code);
      }
      if (err instanceof CallbackError && err.code === 'callback_exists') return sendError(reply, 409, 'callback_exists');
      throw err;
    }
  });

  // The owner has no staff row to log a call as, so 403 (as the inbox's writes). The note is never audited or logged.
  app.post('/api/calls/manual', { preHandler: requireStaffMember }, async (req, reply) => {
    const body = manualCallSchema.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // The guard above answered an owner already; this only narrows the type, and is never the check.
    if (req.user?.kind !== 'staff') throw new Error('requireStaffMember did not hold');
    try {
      const { call, created } = logManualCall(deps, body.data, { kind: 'staff', id: req.user.staff_id });
      // A retry answers the call as stored: it is not a second entry.
      if (created) recordAudit(db, { actor: auditActorOf(req.user), action: 'call.log', target: { kind: 'call', id: call.id }, detail: { call: call.id } });
      deps.log.info({ call_id: call.id, conversation_id: call.conversation_id, outcome: call.outcome, status: created ? 'created' : 'existing' }, 'call logged');
      return { call };
    } catch (err) {
      if (err instanceof ManualCallError) return sendError(reply, err.code === 'not_found' ? 404 : 400, err.code);
      throw err;
    }
  });

  app.get('/api/voice/settings', { preHandler: requireUser }, async () => voiceState());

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
    return voiceState();
  });
}
