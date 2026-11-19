// The Guardrails API (spec §6.6 "Guardrails", plan FD-38). Any signed-in user reads the cards and tries a phrase; only an
// admin switches a card, audited. Try a phrase runs the detectors and stores nothing: its text and matches never reach a
// log line, an audit detail or an error body, so every line here carries the route, the status and the time only.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../../audit/index.js';
import type { CustomGuardrailView, GuardrailCardView, GuardrailsResponse } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { AppDeps } from '../../deps.js';
import { requireAdmin, requireUser, sendError } from '../../http.js';
import { nowMs, realNowMs } from '../../lib/clock.js';
import {
  getAssistantSettings,
  getGuardrailEdits,
  getGuardrailToggles,
  GuardrailRule,
  GuardrailTitle,
  humanFirstName,
  MAX_CUSTOM_GUARDRAILS,
  saveGuardrailEdits,
  saveGuardrailToggles,
  type CustomGuardrail,
} from '../settings.js';
import { FIXED_WORDING, GUARDRAIL_CARDS, type GuardrailCard, type GuardrailId } from './cards.js';
import { fixedMessage } from './messages.js';
import { tryHits } from './try.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Prompt rules that never hand off on their own: they have no count.
const NO_HANDOFF: ReadonlySet<GuardrailId> = new Set(['insurance', 'privacy_public', 'patient_privacy', 'minimum_necessary', 'off_topic']);

const toggleBody = z.strictObject({ on: z.boolean() });
const tryBody = z.strictObject({ text: z.string().min(1).max(2000), direction: z.enum(['in', 'out']) });
const ruleBody = z.strictObject({ rule: GuardrailRule });
const customBody = z.strictObject({ title: GuardrailTitle, rule: GuardrailRule, team_key: z.string().min(1).max(32).nullable() });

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

function teamRows(db: Db): Map<string, { key: string; name: string }> {
  return new Map((db.prepare('SELECT key, name FROM teams ORDER BY id').all() as { key: string; name: string }[]).map((t) => [t.key, t]));
}

function customView(c: CustomGuardrail, teams: Map<string, { key: string; name: string }>): CustomGuardrailView {
  const team = c.team_key === null ? undefined : teams.get(c.team_key);
  return { id: c.id, title: c.title, rule: c.rule, team: team ? { key: team.key, name: team.name } : null, team_key: c.team_key };
}

function guardrailsView(db: Db): GuardrailsResponse {
  const settings = getAssistantSettings(db);
  const humanName = humanFirstName(settings);
  const off = new Set(getGuardrailToggles(db).off);
  const edits = getGuardrailEdits(db);
  const teams = teamRows(db);
  const counts = handoffsThisWeek(db);
  const view = (c: GuardrailCard): GuardrailCardView => {
    const team = c.team === null ? undefined : teams.get(c.team);
    return {
      id: c.id,
      title: c.title,
      rule: edits.rules[c.id] ?? c.rule,
      default_rule: c.rule,
      edited: edits.rules[c.id] !== undefined,
      rewordable: !FIXED_WORDING.has(c.id),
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
    custom: edits.custom.map((c) => customView(c, teams)),
    teams: [...teams.values()],
    max_custom: MAX_CUSTOM_GUARDRAILS,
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

  // FD-168: the wording changes; the card's code check, team, message and switch do not. A rule set back to its default
  // wording is stored as no edit. Rules and titles are the practice's words: a log line or an audit detail carries ids.
  const putRule = async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, reset: boolean) => {
    const route = reset ? 'DELETE /api/guardrails/:id/rule' : 'PUT /api/guardrails/:id/rule';
    const started = realNowMs();
    const card = GUARDRAIL_CARDS.find((c) => c.id === req.params.id);
    if (!card) {
      logged(req, route, started, 404);
      return sendError(reply, 404, 'not_found');
    }
    if (!reset && FIXED_WORDING.has(card.id)) {
      logged(req, route, started, 409);
      return sendError(reply, 409, 'fixed_wording');
    }
    let rule: string | null = null;
    if (!reset) {
      const body = ruleBody.safeParse(req.body);
      if (!body.success) {
        logged(req, route, started, 400);
        return invalid(reply, body.error);
      }
      rule = body.data.rule;
    }
    db.transaction(() => {
      const edits = getGuardrailEdits(db);
      const { [card.id]: was, ...rest } = edits.rules;
      const now = rule === null || rule === card.rule ? undefined : rule;
      // Nothing changes, so nothing is stored or audited: a reset of an unedited card, or the default wording saved.
      if (now === was) return;
      saveGuardrailEdits(db, { ...edits, rules: now === undefined ? rest : { ...rest, [card.id]: now } });
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'guardrail.edit',
        target: { kind: 'guardrail', id: card.id },
        detail: { card: card.id, reset },
      });
    }).immediate();
    const view = guardrailsView(db).cards.find((c) => c.id === card.id);
    logged(req, route, started, 200);
    return { card: view };
  };
  app.put<{ Params: { id: string } }>('/api/guardrails/:id/rule', { preHandler: requireAdmin }, (req, reply) => putRule(req, reply, false));
  app.delete<{ Params: { id: string } }>('/api/guardrails/:id/rule', { preHandler: requireAdmin }, (req, reply) => putRule(req, reply, true));

  /** The parsed body, or the reply already sent: a 400 for a bad body, or for a team that does not exist. */
  const customInput = (req: FastifyRequest, reply: FastifyReply, route: string, started: number) => {
    const body = customBody.safeParse(req.body);
    if (!body.success) {
      logged(req, route, started, 400);
      return { sent: invalid(reply, body.error) };
    }
    if (body.data.team_key !== null && !teamRows(db).has(body.data.team_key)) {
      logged(req, route, started, 400);
      return { sent: sendError(reply, 400, 'unknown_team') };
    }
    return { input: body.data };
  };

  app.post('/api/guardrails/custom', { preHandler: requireAdmin }, async (req, reply) => {
    const route = 'POST /api/guardrails/custom';
    const started = realNowMs();
    const parsed = customInput(req, reply, route, started);
    if (!parsed.input) return parsed.sent;
    const input = parsed.input;
    const made = db.transaction((): CustomGuardrail | null => {
      const edits = getGuardrailEdits(db);
      if (edits.custom.length >= MAX_CUSTOM_GUARDRAILS) return null;
      const card: CustomGuardrail = { id: `custom_${edits.next}`, ...input };
      saveGuardrailEdits(db, { ...edits, custom: [...edits.custom, card], next: edits.next + 1 });
      recordAudit(db, { actor: auditActorOf(req.user), action: 'guardrail.custom.create', target: { kind: 'guardrail', id: card.id } });
      return card;
    }).immediate();
    if (!made) {
      logged(req, route, started, 400);
      return sendError(reply, 400, 'too_many');
    }
    logged(req, route, started, 200);
    return { custom: customView(made, teamRows(db)) };
  });

  app.put<{ Params: { id: string } }>('/api/guardrails/custom/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const route = 'PUT /api/guardrails/custom/:id';
    const started = realNowMs();
    const parsed = customInput(req, reply, route, started);
    if (!parsed.input) return parsed.sent;
    const input = parsed.input;
    const saved = db.transaction((): CustomGuardrail | null => {
      const edits = getGuardrailEdits(db);
      const was = edits.custom.find((c) => c.id === req.params.id);
      if (!was) return null;
      const card: CustomGuardrail = { id: was.id, ...input };
      const fields = (['rule', 'team_key', 'title'] as const).filter((f) => was[f] !== card[f]);
      if (fields.length === 0) return card;
      saveGuardrailEdits(db, { ...edits, custom: edits.custom.map((c) => (c.id === card.id ? card : c)) });
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'guardrail.custom.update',
        target: { kind: 'guardrail', id: card.id },
        detail: { fields: fields.join(',') },
      });
      return card;
    }).immediate();
    if (!saved) {
      logged(req, route, started, 404);
      return sendError(reply, 404, 'not_found');
    }
    logged(req, route, started, 200);
    return { custom: customView(saved, teamRows(db)) };
  });

  app.delete<{ Params: { id: string } }>('/api/guardrails/custom/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const route = 'DELETE /api/guardrails/custom/:id';
    const started = realNowMs();
    const gone = db.transaction((): boolean => {
      const edits = getGuardrailEdits(db);
      if (!edits.custom.some((c) => c.id === req.params.id)) return false;
      saveGuardrailEdits(db, { ...edits, custom: edits.custom.filter((c) => c.id !== req.params.id) });
      recordAudit(db, { actor: auditActorOf(req.user), action: 'guardrail.custom.delete', target: { kind: 'guardrail', id: req.params.id } });
      return true;
    }).immediate();
    logged(req, route, started, gone ? 200 : 404);
    return gone ? { ok: true as const } : sendError(reply, 404, 'not_found');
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
