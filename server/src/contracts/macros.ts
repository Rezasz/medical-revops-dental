// Macros (spec §6.11): an admin writes a title, an optional canned reply and up to five ordered actions; any staff member
// applies one from the inbox composer. Applying runs the actions at once and returns the filled reply for the person to
// read and send: a macro never sends anything. Reads need a signed-in user, writes an admin, apply a staff member.

import type { Priority } from './conversations.js';
import type { InboxItem } from './inbox.js';

/** The tokens a macro's reply may hold, as `{first_name}`; the apply fills each from the conversation, the practice and the caller. */
export const MACRO_PLACEHOLDERS = ['first_name', 'practice_name', 'practice_phone', 'human_name', 'my_first_name'] as const;
export type MacroPlaceholder = (typeof MACRO_PLACEHOLDERS)[number];

/** `label` and `team` are keys. `set_team` with `null` takes the conversation off its team. */
export type MacroAction =
  | { type: 'add_label' | 'remove_label'; label: string }
  | { type: 'set_team'; team: string | null }
  | { type: 'assign_to_me' }
  | { type: 'set_priority'; priority: Priority }
  | { type: 'add_note'; body: string }
  | { type: 'resolve' };

export interface Macro {
  id: number;
  title: string;
  body: string;
  actions: MacroAction[];
  position: number;
}
export type MacroInput = Omit<Macro, 'id' | 'position'>;

export interface MacrosApi {
  /** any signed-in user, in the admin's order */
  'GET /api/macros': { res: { macros: Macro[] } };
  /** admin; audited `macro.create` */
  'POST /api/macros': { body: MacroInput; res: { macro: Macro } };
  /** admin; every macro's id exactly once, first to last; audited `macro.reorder` */
  'PUT /api/macros/order': { body: { ids: number[] }; res: { macros: Macro[] } };
  /** admin; audited `macro.update` when a field changed */
  'PUT /api/macros/:id': { params: { id: string }; body: MacroInput; res: { macro: Macro } };
  /** admin; audited `macro.delete` */
  'DELETE /api/macros/:id': { params: { id: string }; res: { ok: true } };
  /**
   * A staff member (not the owner). Runs every action or none (409 `macro_stale` when a label or team is gone, 409
   * `pending_draft` for a resolve while a draft waits), writes one `macro` event, and returns the reply filled in:
   * null when the macro has no body or the conversation takes no reply. Nothing is sent.
   */
  'POST /api/inbox/:id/macros/:macroId': { params: { id: string; macroId: string }; res: { item: InboxItem; reply: string | null } };
}

export const MACROS_ROUTES = [
  'GET /api/macros',
  'POST /api/macros',
  'PUT /api/macros/order',
  'PUT /api/macros/:id',
  'DELETE /api/macros/:id',
  'POST /api/inbox/:id/macros/:macroId',
] as const satisfies readonly (keyof MacrosApi)[];
