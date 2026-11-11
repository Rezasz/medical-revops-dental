// The Guardrails screen (spec §6.6 "Guardrails", plan FD-38): FD-27's cards with their team, switch and this week's
// hand-offs, and Try a phrase, which runs the detectors on typed text and stores nothing. Any signed-in user reads and
// tries; only an admin switches a card.

import type { GuardrailId, TeamKey } from '../assistant/guardrails/cards.js';
import type { InboundKey, Lang, OutboundKey } from '../assistant/guardrails/detect.js';

export interface GuardrailCardView {
  id: GuardrailId;
  title: string;
  rule: string;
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
  held_this_week: number;
  languages: Lang[];
  human_name: string;
}

export interface GuardrailsApi {
  'GET /api/guardrails': { res: GuardrailsResponse };
  'PUT /api/guardrails/:id': { params: { id: string }; body: { on: boolean }; res: { card: GuardrailCardView } };
  'POST /api/guardrails/try': { body: { text: string; direction: 'in' | 'out' }; res: { hits: TryHit[] } };
}

export const GUARDRAILS_ROUTES = [
  'GET /api/guardrails',
  'PUT /api/guardrails/:id',
  'POST /api/guardrails/try',
] as const satisfies readonly (keyof GuardrailsApi)[];
