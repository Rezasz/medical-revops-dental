// Teams, labels and the reply-time promise targets: the admin API (spec §6.4, §11.1). Reads need a signed-in user,
// writes an admin.

import type { LabelRow, TeamRow } from './conversations.js';

/** The practice's own clock: `minutes` count open minutes only, `business_days` land on the n-th next open day. */
export type PromiseTarget = { minutes: number } | { business_days: number };

export interface PromiseTargets {
  first_reply: PromiseTarget;
  urgent_first_reply: PromiseTarget;
  clinical_first_reply: PromiseTarget;
  next_reply: PromiseTarget;
  resolution: PromiseTarget;
  approval: PromiseTarget;
  exception: PromiseTarget;
}

export const LABEL_COLORS = ['blue', 'teal', 'green', 'amber', 'red', 'purple', 'gray'] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

export interface TeamsApi {
  'GET /api/teams': { res: { teams: { id: number; key: string; name: string; members: { staff_id: number; name: string; is_lead: boolean }[] }[] } };
  'POST /api/teams': { body: { key: string; name: string }; res: { team: TeamRow } };
  'PATCH /api/teams/:id': { params: { id: string }; body: { name?: string }; res: { team: TeamRow } };
  'PUT /api/teams/:id/members': { params: { id: string }; body: { members: { staff_id: number; is_lead?: boolean }[] }; res: { ok: true } };
  'DELETE /api/teams/:id': { params: { id: string }; res: { ok: true } };
  'GET /api/labels': { res: { labels: LabelRow[] } };
  'POST /api/labels': { body: { key: string; name: string; color: LabelColor }; res: { label: LabelRow } };
  'PATCH /api/labels/:id': { params: { id: string }; body: { name?: string; color?: LabelColor }; res: { label: LabelRow } };
  'DELETE /api/labels/:id': { params: { id: string }; res: { ok: true } };
  'GET /api/settings/promises': { res: { targets: PromiseTargets } };
  'PUT /api/settings/promises': { body: { targets: PromiseTargets }; res: { targets: PromiseTargets } };
}

export const TEAMS_ROUTES = [
  'GET /api/teams',
  'POST /api/teams',
  'PATCH /api/teams/:id',
  'PUT /api/teams/:id/members',
  'DELETE /api/teams/:id',
  'GET /api/labels',
  'POST /api/labels',
  'PATCH /api/labels/:id',
  'DELETE /api/labels/:id',
  'GET /api/settings/promises',
  'PUT /api/settings/promises',
] as const satisfies readonly (keyof TeamsApi)[];
