// The Scenarios screen's API (spec §6.6 "Scenarios", plan FD-37): the list with this week's runs, the action picker's
// catalog, and admin writes (create, edit, delete). Steps, openers and holding messages travel in bodies and responses
// only: a log line, an audit detail or an error body never carries them.

import type { IdentityTier, ChannelClass } from './actions.js';
import type { Scenario } from './assistant.js';
import type { IsoTime } from './common.js';

export interface ScenarioListItem extends Scenario {
  /** the @actions its steps mention, in order, each once */
  actions: string[];
  /** assistant turns that used it in the 7 × 24 hours up to practice time's now */
  runs_this_week: number;
  updated_at: IsoTime;
}

export interface ActionInfo {
  name: string;
  kind: 'read' | 'write';
  description: string;
  /** builtin: the steps every scenario may use (FD-30's BUILTIN_ACTIONS); practice: the practice-system actions */
  group: 'builtin' | 'practice';
  /** who may use it: the tiers and channel classes for which the action is allowed on a patient conversation */
  tiers: IdentityTier[];
  channels: ChannelClass[];
}

/** The body of an edit: the key is the path's, never the body's. */
export type ScenarioWrite = Omit<Scenario, 'key'>;

export interface ScenariosApi {
  'GET /api/scenarios': { res: { scenarios: ScenarioListItem[]; teams: { key: string; name: string }[]; human_name: string } };
  'GET /api/scenarios/actions': { res: { actions: ActionInfo[] } };
  'POST /api/scenarios': { body: Scenario; res: { scenario: ScenarioListItem } };
  'PUT /api/scenarios/:key': { params: { key: string }; body: ScenarioWrite; res: { scenario: ScenarioListItem } };
  'DELETE /api/scenarios/:key': { params: { key: string }; res: { ok: true } };
}

export const SCENARIOS_ROUTES = [
  'GET /api/scenarios',
  'GET /api/scenarios/actions',
  'POST /api/scenarios',
  'PUT /api/scenarios/:key',
  'DELETE /api/scenarios/:key',
] as const satisfies readonly (keyof ScenariosApi)[];

/**
 * FD-170: the scenario a turn falls to when nothing else places it. The classifier is never offered it; switched off,
 * such a turn is the front office draft again.
 */
export const CATCH_ALL_SCENARIO = 'anything_else';

/** Scenarios code reads by key (waitlist/fill.ts reads cancellation_fill, the engine the catch-all): none can be deleted. */
export const RESERVED_SCENARIO_KEYS: readonly string[] = ['cancellation_fill', CATCH_ALL_SCENARIO];
