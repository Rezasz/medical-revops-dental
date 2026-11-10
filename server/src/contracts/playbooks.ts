// Playbooks (lead types): the record, its fields and the admin API.

import type { TestChatRequest, TestChatResponse } from './ai.js';
import type { IsoTime } from './common.js';

/** The original lead types. Portal parsers map to them, so they can be renamed but never retired (LD-22). */
export const BUILT_IN_CATEGORIES = ['offplan', 'secondary', 'rental'] as const;
export type BuiltInCategory = (typeof BUILT_IN_CATEGORIES)[number];

/** A lead type's key: a playbook row the admin may have added. Unknown keys are refused where they are written. */
export type Category = string;
/** Same rule as the CHECK on playbooks.category (migration 003). */
export const CATEGORY_KEY_PATTERN = '^[a-z][a-z0-9_]{1,29}$';
export const MAX_LEAD_TYPES = 20;

export interface PlaybookField {
  /** snake_case key used in leads.collected */
  key: string;
  label: string;
  required: boolean;
}

export interface Playbook {
  category: Category;
  /** the type's name, shown everywhere and to agents */
  label: string;
  /** one line telling the AI when to choose this type */
  when_to_use: string;
  /** a retired type stays on its leads but is no longer offered to the AI or for new assignments */
  active: boolean;
  built_in: boolean;
  sort_order: number;
  system_prompt: string;
  fields: PlaybookField[];
  /** placeholders: {lead_name} {listing_ref} */
  opening_message: string;
  /** placeholders: {agent_first_name} {lead_name} */
  handover_message_to_lead: string;
  /** placeholders: {lead_name} {lead_phone} {category} {summary} {listing_ref} {source} {wa_link} {app_link} */
  agent_message_template: string;
  updated_at: IsoTime;
}

export type PlaybookInput = Omit<Playbook, 'category' | 'updated_at' | 'built_in' | 'sort_order'>;

/** What any signed-in screen needs to show a type (GET /api/categories). */
export type LeadType = Pick<Playbook, 'category' | 'label' | 'active' | 'built_in'>;

export interface NewPlaybookRequest {
  label: string;
  when_to_use: string;
}

export interface PlaybooksApi {
  'GET /api/playbooks': { res: Playbook[] };
  'POST /api/playbooks': { body: NewPlaybookRequest; res: Playbook };
  'GET /api/categories': { res: LeadType[] };
  'PUT /api/playbooks/:category': { params: { category: Category }; body: PlaybookInput; res: Playbook };
  'POST /api/playbooks/:category/test': {
    params: { category: Category };
    body: TestChatRequest;
    res: TestChatResponse;
  };
}

export const PLAYBOOKS_ROUTES = [
  'GET /api/playbooks',
  'POST /api/playbooks',
  'GET /api/categories',
  'PUT /api/playbooks/:category',
  'POST /api/playbooks/:category/test',
] as const satisfies readonly (keyof PlaybooksApi)[];
