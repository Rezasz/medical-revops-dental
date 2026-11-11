// The routing board (spec §6.11, plan FD-41): which scenarios and guardrail cards hand to each team. One read, any
// signed-in user. Routing at this step is each scenario's team (edited in its editor) and each card's team (fixed in code).

import type { GuardrailId } from '../assistant/guardrails/cards.js';
import type { Priority } from './conversations.js';
import type { Policy } from './assistant.js';
import type { PromiseTarget } from './teams.js';

export interface RoutingTeam {
  key: string;
  name: string;
  /** the member count */
  members: number;
  /** the leads' names, as the staff list shows them */
  leads: string[];
  /** enabled or not: the page mutes the ones that are off. A scenario with no team is listed under `front_office`. */
  scenarios: { key: string; title: string; policy: Policy; enabled: boolean; priority: Priority }[];
  /** the switched-on cards whose team is this one */
  cards: { id: GuardrailId; title: string; priority: 'normal' | 'high' | 'urgent' }[];
  /** `clinical_first_reply` for the `clinical` team, `first_reply` for every other */
  first_reply: PromiseTarget;
}

export interface RoutingApi {
  'GET /api/routing': {
    res: {
      teams: RoutingTeam[];
      /** each key a scenario or a switched-on card hands to that has no team row, with who hands to it */
      missing: { team_key: string; scenarios: string[]; cards: GuardrailId[] }[];
    };
  };
}

export const ROUTING_ROUTES = ['GET /api/routing'] as const satisfies readonly (keyof RoutingApi)[];
