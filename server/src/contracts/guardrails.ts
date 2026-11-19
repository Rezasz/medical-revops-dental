// The Guardrails screen (spec §6.6 "Guardrails", plan FD-38): FD-27's cards with their team, switch and this week's
// hand-offs, and Try a phrase, which runs the detectors on typed text and stores nothing. Any signed-in user reads and
// tries; only an admin switches a card, rewords its rule or keeps cards of the practice's own (FD-168).

import type { GuardrailId, TeamKey } from '../assistant/guardrails/cards.js';
import type { InboundKey, Lang, OutboundKey } from '../assistant/guardrails/detect.js';

export interface GuardrailCardView {
  id: GuardrailId;
  title: string;
  /** the rule the prompt reads: the admin's wording when they changed it (FD-168), else the default */
  rule: string;
  default_rule: string;
  edited: boolean;
  /** false for a card whose wording is fixed: PUT .../rule answers 409 `fixed_wording` */
  rewordable: boolean;
  /** the team row for the card's key; null when the card has no team or that team does not exist */
  team: { key: string; name: string } | null;
  /** the card's own team key, set even when the team row is missing, so the page can name the team to add */
  team_key: TeamKey | null;
  priority: 'normal' | 'high' | 'urgent';
  /** the fixed message in English, filled with the human contact's first name */
  message: string | null;
  always_on: boolean;
  on: boolean;
  pauses_assistant: boolean;
  /** hand-offs by this card in the last 7 days; null for a prompt rule with no hand-off of its own */
  this_week: number | null;
}

/** A card the practice wrote (FD-168): a prompt rule, with a team to hand off to or none. No code check sits behind it. */
export interface CustomGuardrailView {
  id: string;
  title: string;
  rule: string;
  /** the team row for team_key; null when there is none or that team no longer exists */
  team: { key: string; name: string } | null;
  team_key: string | null;
}

export interface CustomGuardrailBody {
  title: string;
  rule: string;
  team_key: string | null;
}

export interface TryHit {
  direction: 'in' | 'out';
  key: InboundKey | OutboundKey;
  lang: Lang | 'any';
  /** the detector's folded match (a sign-off without its leading mark) */
  match: string;
  /** where the match sits in the typed text; null when it cannot be placed */
  span: [number, number] | null;
  /** inbound: the card it fires */
  card: GuardrailId | null;
}

export interface GuardrailsResponse {
  cards: GuardrailCardView[];
  custom: CustomGuardrailView[];
  /** the teams a card of the practice's own may hand off to */
  teams: { key: string; name: string }[];
  max_custom: number;
  held_this_week: number;
  languages: Lang[];
  human_name: string;
}

export interface GuardrailsApi {
  'GET /api/guardrails': { res: GuardrailsResponse };
  'PUT /api/guardrails/:id': { params: { id: string }; body: { on: boolean }; res: { card: GuardrailCardView } };
  'POST /api/guardrails/try': { body: { text: string; direction: 'in' | 'out' }; res: { hits: TryHit[] } };
  'PUT /api/guardrails/:id/rule': { params: { id: string }; body: { rule: string }; res: { card: GuardrailCardView } };
  'DELETE /api/guardrails/:id/rule': { params: { id: string }; res: { card: GuardrailCardView } };
  'POST /api/guardrails/custom': { body: CustomGuardrailBody; res: { custom: CustomGuardrailView } };
  'PUT /api/guardrails/custom/:id': { params: { id: string }; body: CustomGuardrailBody; res: { custom: CustomGuardrailView } };
  'DELETE /api/guardrails/custom/:id': { params: { id: string }; res: { ok: true } };
}

export const GUARDRAILS_ROUTES = [
  'GET /api/guardrails',
  'PUT /api/guardrails/:id',
  'POST /api/guardrails/try',
  'PUT /api/guardrails/:id/rule',
  'DELETE /api/guardrails/:id/rule',
  'POST /api/guardrails/custom',
  'PUT /api/guardrails/custom/:id',
  'DELETE /api/guardrails/custom/:id',
] as const satisfies readonly (keyof GuardrailsApi)[];
