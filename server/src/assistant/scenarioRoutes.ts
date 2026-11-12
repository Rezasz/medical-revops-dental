// The Scenarios API (spec §6.6 "Scenarios", plan FD-37). Any signed-in user reads the list and the action catalog;
// every write is an admin's: a scenario's steps decide which Dentrix writes the assistant may make, which is the same
// power as a policy. Writes go through FD-30's store after the checks below, each with its audit entries in the write's
// transaction. Steps, openers, titles and holding messages never reach a log line, an audit detail or an error body:
// a 400 names the field, and `steps_unsafe` names the checks that fired, never what matched.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ACTIONS } from '../actions/catalog.js';
import { auditActorOf, recordAudit } from '../audit/index.js';
import {
  CHANNELS,
  IDENTITIES,
  type ActionInfo,
  type AuditDetail,
  type ChannelClass,
  type Scenario,
  type ScenarioListItem,
} from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { nowMs, realNowMs } from '../lib/clock.js';
import { detectOutbound } from './guardrails/detect.js';
import { actionsIn, BUILTIN_ACTIONS, deleteScenario, getScenario, listScenarios, ScenarioDeleteError, ScenarioInput, upsertScenario } from './scenarios.js';
import { getAssistantSettings, humanFirstName } from './settings.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CHANNEL_CLASSES: readonly ChannelClass[] = ['phone', 'other'];
// A key is 2-48 characters. Seven digits in a row would read as a phone number to the audit log, which refuses them.
const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,47}$/).refine((k) => !/\d{7,}/.test(k));
const KEY_SHAPE = /^[a-z][a-z0-9_]{1,47}$/;

// The first check: the body's shape and types. The lengths and rules come after it, in the contract's order.
const writeShape = {
  title: z.string(),
  when_applies: z.string(),
  steps: z.string(),
  policy: ScenarioInput.shape.policy,
  team_key: z.string().nullable(),
  priority: ScenarioInput.shape.priority,
  holding: ScenarioInput.shape.holding,
  completes_with: ScenarioInput.shape.completes_with,
  channels: z.array(z.string()).default([]),
  openers: z.array(z.string()).default([]),
  enabled: ScenarioInput.shape.enabled,
};
const createBody = z.strictObject({ key: KEY, ...writeShape });
const editBody = z.strictObject(writeShape);

const lengths = z.object({
  title: z.string().trim().min(1).max(80),
  when_applies: z.string().trim().min(1).max(300),
  steps: z.string().min(1).max(4000),
});
const channelsRule = z.array(z.enum(CHANNELS)).min(1);
const openersRule = z.array(z.string().trim().min(1).max(160)).max(5);

type Refusal = { status: 400; error: string; message: string };
const refuse = (error: string, message: string): Refusal => ({ status: 400, error, message: `invalid: ${message}` });
const fieldsOf = (error: z.ZodError): string => [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))].join(', ');

/**
 * The contract's checks in order: shape, lengths, unknown_action, unknown_team, holding, completes_with, channels and
 * openers, then the outbound checks. The first refusal answers.
 */
function checked(db: Db, key: string, body: z.infer<typeof editBody>): { input: z.infer<typeof ScenarioInput> } | Refusal {
  const len = lengths.safeParse(body);
  if (!len.success) return refuse('invalid_request', fieldsOf(len.error));
  if (actionsIn(body.steps).some((name) => !Object.hasOwn(ACTIONS, name))) return refuse('unknown_action', 'steps');
  if (body.team_key === null || db.prepare('SELECT 1 FROM teams WHERE key = ?').get(body.team_key) === undefined) return refuse('unknown_team', 'team_key');
  if (body.holding !== null && body.policy !== 'human') return refuse('holding_not_human', 'holding');
  if (body.completes_with !== null && !actionsIn(body.steps).includes(body.completes_with)) return refuse('completes_with_not_in_steps', 'completes_with');
  const channels = channelsRule.safeParse(body.channels);
  if (!channels.success) return refuse('invalid_request', 'channels');
  const openers = openersRule.safeParse(body.openers);
  if (!openers.success) return refuse('invalid_request', 'openers');
  const hits = detectOutbound(body.steps, { humanName: humanFirstName(getAssistantSettings(db)) });
  if (hits.length > 0) return { status: 400, error: 'steps_unsafe', message: `invalid: steps (checks: ${[...new Set(hits.map((h) => h.key))].join(', ')})` };
  const input = ScenarioInput.parse({ ...body, ...len.data, key, channels: [...new Set(channels.data)], openers: openers.data });
  return { input };
}

const FIELDS = ['title', 'when_applies', 'steps', 'policy', 'team_key', 'priority', 'holding', 'completes_with', 'channels', 'openers', 'enabled'] as const;
// Only these four record their old and new values; the rest record the field name alone.
const VALUE_FIELDS: ReadonlySet<string> = new Set(['policy', 'enabled', 'priority', 'team_key']);

function changedFields(before: Scenario, after: Scenario): (typeof FIELDS)[number][] {
  return FIELDS.filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
}

/** Turns started in the 7 × 24 hours up to the practice clock's now, by scenario key. */
function runsThisWeek(db: Db): Map<string, number> {
  const now = nowMs();
  const rows = db
    .prepare('SELECT scenario_key AS key, COUNT(*) AS n FROM assistant_turns WHERE scenario_key IS NOT NULL AND started_at > ? AND started_at <= ? GROUP BY scenario_key')
    .all(new Date(now - WEEK_MS).toISOString(), new Date(now).toISOString()) as { key: string; n: number }[];
  return new Map(rows.map((r) => [r.key, r.n]));
}

function listItems(db: Db): ScenarioListItem[] {
  const runs = runsThisWeek(db);
  const stamps = new Map((db.prepare('SELECT key, updated_at FROM scenarios').all() as { key: string; updated_at: string }[]).map((r) => [r.key, r.updated_at]));
  return listScenarios(db).map((s) => ({ ...s, actions: actionsIn(s.steps), runs_this_week: runs.get(s.key) ?? 0, updated_at: stamps.get(s.key) ?? '' }));
}

const itemOf = (db: Db, key: string): ScenarioListItem => listItems(db).find((s) => s.key === key) as ScenarioListItem;

function actionList(): ActionInfo[] {
  return Object.values(ACTIONS).map((def) => {
    const allowed = (tier: ActionInfo['tiers'][number], channel: ChannelClass) => def.allowed({ tier, channel, kind: 'patient' });
    return {
      name: def.name,
      kind: def.kind,
      description: def.description,
      group: BUILTIN_ACTIONS.includes(def.name) ? 'builtin' : 'practice',
      tiers: IDENTITIES.filter((tier) => CHANNEL_CLASSES.some((ch) => allowed(tier, ch))),
      channels: CHANNEL_CLASSES.filter((ch) => IDENTITIES.some((tier) => allowed(tier, ch))),
    };
  });
}

export async function scenarioRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const user = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };
  // IMMEDIATE takes the write lock first: an existence check and its write cannot be split by another connection.
  const write = <T>(fn: () => T): T => db.transaction(fn).immediate();

  // The key goes on the line only when it looks like one: a path or body can hold anything.
  const logged = (req: FastifyRequest, route: string, started: number, status: number, key?: unknown): void => {
    const scenario_key = typeof key === 'string' && KEY_SHAPE.test(key) ? key : undefined;
    req.log.info({ route, status, ms: Math.round(realNowMs() - started), ...(scenario_key ? { scenario_key } : {}) }, 'scenarios');
  };
  const sendRefusal = (req: FastifyRequest, reply: FastifyReply, route: string, started: number, key: unknown, r: Refusal): FastifyReply => {
    logged(req, route, started, r.status, key);
    return sendError(reply, r.status, r.error, r.message);
  };
  const audit = (req: FastifyRequest, action: 'scenario.create' | 'scenario.update' | 'scenario.delete', key: string, detail: AuditDetail): void =>
    recordAudit(db, { actor: auditActorOf(req.user), action, target: { kind: 'scenario', id: key }, detail });

  app.get('/api/scenarios', user, async (req) => {
    const started = realNowMs();
    const teams = db.prepare('SELECT key, name FROM teams ORDER BY id').all() as { key: string; name: string }[];
    const body = { scenarios: listItems(db), teams, human_name: getAssistantSettings(db).human_name };
    logged(req, 'GET /api/scenarios', started, 200);
    return body;
  });

  app.get('/api/scenarios/actions', user, async (req) => {
    const started = realNowMs();
    const body = { actions: actionList() };
    logged(req, 'GET /api/scenarios/actions', started, 200);
    return body;
  });

  app.post('/api/scenarios', admin, async (req, reply) => {
    const route = 'POST /api/scenarios';
    const started = realNowMs();
    const raw = req.body as { key?: unknown } | null;
    const key = raw !== null && typeof raw === 'object' ? raw.key : undefined;
    const body = createBody.safeParse(req.body);
    if (!body.success) return sendRefusal(req, reply, route, started, key, refuse('invalid_request', fieldsOf(body.error)));
    const { key: newKey, ...rest } = body.data;
    const result = checked(db, newKey, rest);
    if ('status' in result) return sendRefusal(req, reply, route, started, newKey, result);
    const saved = write(() => {
      if (getScenario(db, newKey) !== null) return null;
      upsertScenario(db, result.input);
      audit(req, 'scenario.create', newKey, { key: newKey });
      return itemOf(db, newKey);
    });
    if (saved === null) {
      logged(req, route, started, 409, newKey);
      return sendError(reply, 409, 'scenario_exists');
    }
    logged(req, route, started, 201, newKey);
    return reply.code(201).send({ scenario: saved });
  });

  app.put<{ Params: { key: string } }>('/api/scenarios/:key', admin, async (req, reply) => {
    const route = 'PUT /api/scenarios/:key';
    const started = realNowMs();
    const { key } = req.params;
    if (getScenario(db, key) === null) {
      logged(req, route, started, 404, key);
      return sendError(reply, 404, 'not_found');
    }
    // The path's key is the scenario's, for good: a body that names one is refused, not renamed by.
    if (req.body !== null && typeof req.body === 'object' && 'key' in req.body) return sendRefusal(req, reply, route, started, key, refuse('invalid_request', 'key'));
    const body = editBody.safeParse(req.body);
    if (!body.success) return sendRefusal(req, reply, route, started, key, refuse('invalid_request', fieldsOf(body.error)));
    const result = checked(db, key, body.data);
    if ('status' in result) return sendRefusal(req, reply, route, started, key, result);
    const saved = write(() => {
      const before = getScenario(db, key);
      if (before === null) return null;
      // Nothing changed: nothing is written, so updated_at and the audit log stay as they were.
      const next: Scenario = result.input;
      const changed = changedFields(before, next);
      if (changed.length === 0) return itemOf(db, key);
      upsertScenario(db, result.input);
      const after = getScenario(db, key) as Scenario;
      for (const field of changedFields(before, after)) {
        audit(req, 'scenario.update', key, VALUE_FIELDS.has(field) ? { key, field, from: before[field as 'policy'], to: after[field as 'policy'] } : { key, field });
      }
      return itemOf(db, key);
    });
    if (saved === null) {
      logged(req, route, started, 404, key);
      return sendError(reply, 404, 'not_found');
    }
    logged(req, route, started, 200, key);
    return { scenario: saved };
  });

  app.delete<{ Params: { key: string } }>('/api/scenarios/:key', admin, async (req, reply) => {
    const route = 'DELETE /api/scenarios/:key';
    const started = realNowMs();
    const { key } = req.params;
    try {
      const gone = write(() => {
        const deleted = deleteScenario(db, key);
        if (deleted) audit(req, 'scenario.delete', key, { key });
        return deleted;
      });
      logged(req, route, started, gone ? 200 : 404, key);
      return gone ? { ok: true as const } : sendError(reply, 404, 'not_found');
    } catch (err) {
      if (!(err instanceof ScenarioDeleteError)) throw err;
      logged(req, route, started, 409, key);
      return sendError(reply, 409, err.code);
    }
  });
}
