// The routing board (plan FD-41): per team, the scenarios and the switched-on guardrail cards that hand to it, and its
// first-reply promise; and each team key that something hands to but that has no team row. One read, any signed-in
// user. Its log line carries the route, the status and the time it took, nothing the board holds.

import type { FastifyInstance } from 'fastify';
import { enabledCards } from '../assistant/settings.js';
import { listScenarios } from '../assistant/scenarios.js';
import type { GuardrailId } from '../assistant/guardrails/cards.js';
import type { RoutingApi, RoutingTeam } from '../contracts.js';
import { getPromiseTargets } from '../conversations/promises.js';
import { listTeams } from '../conversations/teams.js';
import type { AppDeps } from '../deps.js';
import { requireUser } from '../http.js';
import { realNowMs } from '../lib/clock.js';

const ROUTE = 'GET /api/routing';
/** Where a scenario with no team goes: the engine routes it here (assistant/engine.ts). */
const DEFAULT_TEAM = 'front_office';

type Board = RoutingApi['GET /api/routing']['res'];

export function routingBoard(deps: AppDeps): Board {
  const { db } = deps;
  const targets = getPromiseTargets(db);
  const names = new Map(
    (db.prepare('SELECT id, first_name, last_name FROM agents').all() as { id: number; first_name: string; last_name: string }[]).map((a) => [
      a.id,
      `${a.first_name} ${a.last_name}`.trim(),
    ]),
  );
  const scenarios = listScenarios(db);
  const cards = enabledCards(db);
  const teams = listTeams(db).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id - b.id);

  const out: RoutingTeam[] = teams.map((t) => ({
    key: t.key,
    name: t.name,
    members: t.members.length,
    leads: t.members.filter((m) => m.is_lead).map((m) => names.get(m.staff_id) ?? ''),
    scenarios: scenarios
      .filter((s) => (s.team_key ?? DEFAULT_TEAM) === t.key)
      .map((s) => ({ key: s.key, title: s.title, policy: s.policy, enabled: s.enabled, priority: s.priority })),
    cards: cards.filter((c) => c.team === t.key).map((c) => ({ id: c.id, title: c.title, priority: c.priority })),
    first_reply: t.key === 'clinical' ? targets.clinical_first_reply : targets.first_reply,
  }));

  // A key that something hands to, in the order it is first named; scenario keys and card ids keep their list order.
  const have = new Set(teams.map((t) => t.key));
  const missing = new Map<string, { team_key: string; scenarios: string[]; cards: GuardrailId[] }>();
  const entry = (key: string) => {
    let e = missing.get(key);
    if (!e) missing.set(key, (e = { team_key: key, scenarios: [], cards: [] }));
    return e;
  };
  for (const s of scenarios) {
    const key = s.team_key ?? DEFAULT_TEAM;
    if (!have.has(key)) entry(key).scenarios.push(s.key);
  }
  for (const c of cards) {
    if (c.team !== null && !have.has(c.team)) entry(c.team).cards.push(c.id);
  }
  return { teams: out, missing: [...missing.values()].sort((a, b) => a.team_key.localeCompare(b.team_key, 'en')) };
}

export async function routingRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/routing', { preHandler: requireUser }, async (req) => {
    const started = realNowMs();
    const board = routingBoard(deps);
    req.log.info({ route: ROUTE, status: 200, ms: realNowMs() - started }, 'routing');
    return board;
  });
}
