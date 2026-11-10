// The assistant's action catalog (spec §6.6 "Action catalog", §11 "Identity"): the shapes an action answers with and
// the trace the engine keeps of each call. FD-29 builds the catalog; FD-30's engine offers it to the model. No routes
// of its own: the playground and the inbox show traces through their own routes.

import type { Identity } from './conversations.js';

/** The conversation's `identity`. */
export type IdentityTier = Identity;

/** phone: sms, whatsapp and voice (the caller's number is known); other: email, web chat, social, forms. */
export type ChannelClass = 'phone' | 'other';

export type ActionErrorCode =
  | 'not_allowed'
  | 'identity_required'
  | 'needs_dob'
  | 'locked'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'expired'
  | 'unavailable'
  | 'existing_record';

/** `say`: a fixed sentence the engine sends verbatim instead of the model's text. `hint`: what the model should do next. */
export type ActionResult<O = unknown> = { ok: true; value: O; say?: string } | { ok: false; error: ActionErrorCode; hint: string };

export interface ActionTrace {
  name: string;
  dry_run: boolean;
  /** masked: no date of birth, whole phone number, email, name or free text */
  args: unknown;
  /** the answer as the model saw it */
  result: unknown;
  ms: number;
}

export interface ActionsApi {}

export const ACTIONS_ROUTES = [] as const satisfies readonly (keyof ActionsApi)[];
