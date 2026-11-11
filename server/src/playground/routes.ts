// The Playground API (spec §6.6, FD-34), for any signed-in staff member or the owner. Each turn runs through FD-30's
// dry run on a subject built here from the stored session (sessions.ts subjectFor): a request body is a strict schema
// and can never supply a conversation, an address, an identity or an assistant state. Nothing is sent and nothing is
// saved outside the three playground tables. Logs carry session and turn ids, the outcome and milliseconds only.

import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { getScenario } from '../assistant/scenarios.js';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { staffIdOf } from '../auth/roles.js';
import { PLAYGROUND_CHANNELS, type PlaygroundSession, type TurnResult } from '../contracts.js';
import { getCrmPatient } from '../crm/read.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { openersFor } from './openers.js';
import {
  addMessage,
  addTurn,
  createSession,
  deleteMessage,
  deleteSession,
  getSession,
  listSessionMessages,
  listSessions,
  listTurns,
  pausedBy,
  pauseSession,
  setMessageTurn,
  subjectFor,
  type StoredSession,
} from './sessions.js';

/** Each person may run this many turns in any minute. */
export const TURNS_PER_MINUTE = 20;
const MINUTE_MS = 60_000;
/** Where a new number's draw starts: one of the 10,000 four-digit endings. */
const SEED_SPACE = 10_000;

const key = z.string().min(1).max(64);
const sessionBody = z.strictObject({ channel: z.enum(PLAYGROUND_CHANNELS), patient_id: key.nullable(), scenario_key: key.nullable().optional() });
const messageBody = z.strictObject({ body: z.string().min(1).max(1600).refine((s) => s.trim() !== '') });
// Query strings: unknown keys are ignored.
const openersQuery = z.object({ scenario: key.optional() });

type IdParams = { Params: { id: string } };

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

function viewOf(db: Db, s: StoredSession): PlaygroundSession {
  const p = s.patient_id === null ? null : getCrmPatient(db, s.patient_id);
  return {
    id: s.id,
    channel: s.channel,
    patient: s.patient_id === null ? null : { id: s.patient_id, name: p ? `${p.first_name} ${p.last_name}` : s.patient_id },
    identity: s.patient_id === null ? 'unknown' : 'verified',
    assistant: s.assistant,
    scenario_key: s.scenario_key,
    created_at: s.created_at,
  };
}

/**
 * The two in-process limits, one set per app: one turn at a time per session, and a sliding minute of turns per
 * person (a staff id, or `owner`).
 */
function createTurnLimits() {
  const running = new Set<number>();
  const started = new Map<string, number[]>();
  return {
    running,
    /** Counts a turn for the person when they are under the limit; false when they are not. */
    take(person: string): boolean {
      const now = realNowMs();
      const recent = (started.get(person) ?? []).filter((at) => at > now - MINUTE_MS);
      if (recent.length >= TURNS_PER_MINUTE) {
        started.set(person, recent);
        return false;
      }
      recent.push(now);
      started.set(person, recent);
      return true;
    },
  };
}

export async function playgroundRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const guarded = { preHandler: requireUser };
  const limits = createTurnLimits();
  // Closing the app aborts the turns still running.
  const shutdown = new AbortController();
  app.addHook('onClose', async () => {
    shutdown.abort();
  });

  app.get('/api/playground/openers', guarded, async (req, reply) => {
    const q = openersQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const scenario = q.data.scenario === undefined ? null : getScenario(db, q.data.scenario);
    return { openers: openersFor(scenario) };
  });

  app.get('/api/playground/sessions', guarded, async (req) => ({
    sessions: listSessions(db, staffIdOf(req.user)).map((s) => viewOf(db, s)),
  }));

  app.post('/api/playground/sessions', guarded, async (req, reply) => {
    const body = sessionBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { channel, patient_id } = body.data;
    const scenarioKey = body.data.scenario_key ?? null;
    if (scenarioKey !== null && getScenario(db, scenarioKey) === null) return sendError(reply, 400, 'unknown_scenario');
    const made = tx(db, () => {
      const r = createSession(db, { staffId: staffIdOf(req.user), channel, patient_id, scenario_key: scenarioKey }, randomInt(SEED_SPACE));
      // The page shows the record, so playing a chosen patient is a view of it (spec: viewing a record is audited).
      if ('session' in r && patient_id !== null) {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.view', target: { kind: 'patient', id: patient_id }, detail: { section: 'playground' } });
      }
      return r;
    });
    if ('error' in made) return sendError(reply, made.error === 'unknown_patient' ? 404 : 409, made.error);
    deps.log.info({ session_id: made.session.id }, 'playground session');
    return reply.code(201).send({ session: viewOf(db, made.session) });
  });

  app.get<IdParams>('/api/playground/sessions/:id', guarded, async (req, reply) => {
    const id = intParam(req.params.id);
    const s = id === null ? null : getSession(db, staffIdOf(req.user), id);
    if (!s) return sendError(reply, 404, 'not_found');
    return { session: viewOf(db, s), messages: listSessionMessages(db, s.id), turns: listTurns(db, s.id) };
  });

  app.post<IdParams>('/api/playground/sessions/:id/messages', guarded, async (req, reply) => {
    const id = intParam(req.params.id);
    const staffId = staffIdOf(req.user);
    const s = id === null ? null : getSession(db, staffId, id);
    if (!s) return sendError(reply, 404, 'not_found');
    const body = messageBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    if (limits.running.has(s.id)) return sendError(reply, 409, 'turn_running');
    if (!limits.take(staffId === null ? 'owner' : `staff:${staffId}`)) return sendError(reply, 429, 'rate_limited');

    limits.running.add(s.id);
    // A caller that goes away ends the turn: nobody is left to read it. The engine keeps its own 60 s limit inside.
    const gone = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      const inbound = addMessage(db, s.id, { direction: 'in', body: body.data.body, turn_id: null });
      let result: TurnResult;
      try {
        result = await deps.assistant.runDry(subjectFor(db, s.id, [body.data.body]), { signal: AbortSignal.any([gone.signal, shutdown.signal]) });
      } catch (err) {
        // A failed turn leaves no message: the retry would show it twice and the next turn's history would carry it.
        deleteMessage(db, inbound.id);
        throw err;
      }
      const stored = tx(db, () => {
        // Deleted while the turn ran (by its owner, or as their 21st-oldest): nothing to store it on.
        if (!getSession(db, staffId, s.id)) return null;
        const turn = addTurn(db, s.id, result);
        setMessageTurn(db, inbound.id, turn.id);
        const out = result.reply === null ? null : addMessage(db, s.id, { direction: 'out', body: result.reply, turn_id: turn.id });
        if (pausedBy(result.steps)) pauseSession(db, s.id);
        return { messages: [{ ...inbound, turn_id: turn.id }, ...(out ? [out] : [])], turn };
      });
      if (!stored) return sendError(reply, 404, 'not_found');
      deps.log.info({ session_id: s.id, turn_id: stored.turn.id, outcome: stored.turn.outcome, ms: stored.turn.latency_ms }, 'playground turn');
      return stored;
    } finally {
      limits.running.delete(s.id);
      reply.raw.off('close', onClose);
    }
  });

  app.delete<IdParams>('/api/playground/sessions/:id', guarded, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !deleteSession(db, staffIdOf(req.user), id)) return sendError(reply, 404, 'not_found');
    return reply.code(204).send();
  });
}
