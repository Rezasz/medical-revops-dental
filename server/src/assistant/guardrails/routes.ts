// The Guardrails API (spec §6.6 "Guardrails", plan FD-38). Any signed-in user reads the cards and tries a phrase; only an
// admin switches a card, audited. Try a phrase runs the detectors and stores nothing: its text and matches never reach a
// log line, an audit detail or an error body, so every line here carries the route, the status and the time only.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../../audit/index.js';
import type { GuardrailCardView, GuardrailsResponse } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { AppDeps } from '../../deps.js';
import { requireAdmin, requireUser, sendError } from '../../http.js';
import { nowMs, realNowMs } from '../../lib/clock.js';
import { getAssistantSettings, getGuardrailToggles, humanFirstName, saveGuardrailToggles } from '../settings.js';
import { GUARDRAIL_CARDS, type GuardrailCard, type GuardrailId } from './cards.js';
import { fixedMessage } from './messages.js';
import { tryHits } from './try.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Prompt rules that never hand off on their own: they have no count.
const NO_HANDOFF: ReadonlySet<GuardrailId> = new Set(['insurance', 'privacy_public', 'patient_privacy', 'minimum_necessary', 'off_topic']);

const toggleBody = z.strictObject({ on: z.boolean() });
const tryBody = z.strictObject({ text: z.string().min(1).max(2000), direction: z.enum(['in', 'out']) });

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The try limit's key: the signed-in identity the audit log records, so members behind one address are counted apart. */
function tryKey(req: FastifyRequest): string {
  const actor = auditActorOf(req.user);
  return actor.kind === 'anonymous' ? `anonymous:${req.ip}` : `${actor.kind}:${actor.id ?? ''}`;
}

/** Hand-offs by `via` in the 7 × 24 hours up to the practice clock's now. */
function handoffsThisWeek(db: Db): Map<string, number> {
  const now = nowMs();
  const rows = db
    .prepare(
      `SELECT json_extract(detail, '$.via') AS via, COUNT(*) AS n FROM conversation_events
       WHERE type = 'handoff' AND at > ? AND at <= ? GROUP BY via`,
    )
    .all(new Date(now - WEEK_MS).toISOString(), new Date(now).toISOString()) as { via: unknown; n: number }[];
  return new Map(rows.filter((r) => typeof r.via === 'string').map((r) => [r.via as string, r.n]));
}

function guardrailsView(db: Db): GuardrailsResponse {
  const settings = getAssistantSettings(db);
  const humanName = humanFirstName(settings);
  const off = new Set(getGuardrailToggles(db).off);
  const teams = new Map((db.prepare('SELECT key, name FROM teams').all() as { key: string; name: string }[]).map((t) => [t.key, t]));
  const counts = handoffsThisWeek(db);
  const view = (c: GuardrailCard): GuardrailCardView => {
    const team = c.team === null ? undefined : teams.get(c.team);
    return {
      id: c.id,
      title: c.title,
      rule: c.rule,
      team: team ? { key: team.key, name: team.name } : null,
      team_key: c.team,
      priority: c.priority,
      message: c.message === null ? null : fixedMessage(c.message, 'en', { humanName }),
      always_on: c.alwaysOn,
      on: !off.has(c.id),
      pauses_assistant: c.pauseAssistant,
      this_week: NO_HANDOFF.has(c.id) ? null : (counts.get(`card:${c.id}`) ?? 0),
    };
  };
  return {
    cards: GUARDRAIL_CARDS.map(view),
    held_this_week: counts.get('blocked_reply') ?? 0,
    languages: settings.languages,
    human_name: settings.human_name,
  };
}

export async function guardrailRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  const logged = (req: FastifyRequest, route: string, started: number, status: number): void => {
    req.log.info({ route, status, ms: realNowMs() - started }, 'guardrails');
  };

  app.get('/api/guardrails', { preHandler: requireUser }, async (req) => {
    const started = realNowMs();
    const body = guardrailsView(db);
    logged(req, 'GET /api/guardrails', started, 200);
    return body;
  });

  app.put<{ Params: { id: string } }>('/api/guardrails/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const route = 'PUT /api/guardrails/:id';
    const started = realNowMs();
    const card = GUARDRAIL_CARDS.find((c) => c.id === req.params.id);
    if (!card) {
      logged(req, route, started, 404);
      return sendError(reply, 404, 'not_found');
    }
    const body = toggleBody.safeParse(req.body);
    if (!body.success) {
      logged(req, route, started, 400);
      return invalid(reply, body.error);
    }
    if (card.alwaysOn) {
      logged(req, route, started, 400);
      return sendError(reply, 400, 'always_on');
    }
    const on = body.data.on;
    db.transaction(() => {
      const off = getGuardrailToggles(db).off;
      if (!off.includes(card.id) === on) return;
      saveGuardrailToggles(db, { off: on ? off.filter((id) => id !== card.id) : [...off, card.id] });
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'guardrail.toggle',
        target: { kind: 'guardrail', id: card.id },
        detail: { card: card.id, on },
      });
    }).immediate();
    const view = guardrailsView(db).cards.find((c) => c.id === card.id);
    logged(req, route, started, 200);
    return { card: view };
  });

  app.post(
    '/api/guardrails/try',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: tryKey } } },
    async (req, reply) => {
      const route = 'POST /api/guardrails/try';
      const started = realNowMs();
      const body = tryBody.safeParse(req.body);
      if (!body.success) {
        logged(req, route, started, 400);
        return invalid(reply, body.error);
      }
      const settings = getAssistantSettings(db);
      const hits = tryHits(body.data.text, body.data.direction, { langs: settings.languages, humanName: humanFirstName(settings) });
      logged(req, route, started, 200);
      return { hits };
    },
  );
}
