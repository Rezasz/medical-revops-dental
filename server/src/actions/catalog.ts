// The assistant's action catalog (spec §6.6 "Action catalog"): every action, one per line. FD-30's engine offers
// `actionsFor` to the model and runs them through run.ts; later tasks add their actions here, one line each.

import { z } from 'zod';
import type { ActionResult, ChannelClass, ConversationRow, IdentityTier } from '../contracts.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { knowledgeLookup } from '../knowledge/action.js';
import { ADD_LABEL, ADD_NOTE, HAND_OFF, SET_PRIORITY, TEXT_NUMBER_ON_FILE, VERIFY_IDENTITY } from './builtin.js';
import { channelClass } from './identity.js';
import {
  ADD_TO_WAITLIST,
  BOOK_SLOT,
  CANCEL_VISIT,
  CHECK_INSURANCE_PARTICIPATION,
  CONFIRM_VISIT,
  CREATE_RECORDS_REQUEST,
  FIND_SLOTS,
  GET_PATIENT_OVERVIEW,
  REGISTER_NEW_PATIENT,
  RESCHEDULE_VISIT,
} from './pms.js';
import { holdSlot } from '../booking/holdAction.js';
import { RECORD_TREATMENT_REASON } from './treatmentReason.js';

export interface ActionContext {
  deps: AppDeps;
  conversation: ConversationRow;
  actor: Actor;
  now: Date;
  dryRun: boolean;
  signal?: AbortSignal;
  /** a staff member who approved this proposed action (FD-30): stands in for the records confirmation window */
  approvedBy?: number;
  /** what the action runs for, already checked (run.ts): kept on its events */
  via: string | null;
  /** the assistant turn's language (FD-129): labels follow it when set; staff runs never set it */
  lang?: 'en' | 'es';
  /**
   * FD-162: on an assistant turn, the slot ids book_slot and reschedule_visit may take: the open offer the patient read,
   * emptied once a booking write of the turn failed. Staff runs leave it out.
   */
  offered?: readonly string[];
}

export interface ActionDef<I extends z.ZodObject = z.ZodObject, O = unknown> {
  name: string;
  kind: 'read' | 'write';
  description: string;
  input: I;
  allowed(c: { tier: IdentityTier; channel: ChannelClass; kind: 'patient' | 'operations' }): boolean;
  run(ctx: ActionContext, input: z.infer<I>): Promise<ActionResult<O>>;
}

// Each definition is typed by its own schema; the catalog holds them by the common shape the runner uses.
const entry = <I extends z.ZodObject>(def: ActionDef<I>): ActionDef => def as unknown as ActionDef;

export const ACTIONS: Record<string, ActionDef> = {
  add_note: entry(ADD_NOTE),
  add_label: entry(ADD_LABEL),
  set_priority: entry(SET_PRIORITY),
  hand_off: entry(HAND_OFF),
  check_insurance_participation: entry(CHECK_INSURANCE_PARTICIPATION),
  find_slots: entry(FIND_SLOTS),
  register_new_patient: entry(REGISTER_NEW_PATIENT),
  verify_identity: entry(VERIFY_IDENTITY),
  text_number_on_file: entry(TEXT_NUMBER_ON_FILE),
  get_patient_overview: entry(GET_PATIENT_OVERVIEW),
  book_slot: entry(BOOK_SLOT),
  reschedule_visit: entry(RESCHEDULE_VISIT),
  cancel_visit: entry(CANCEL_VISIT),
  confirm_visit: entry(CONFIRM_VISIT),
  add_to_waitlist: entry(ADD_TO_WAITLIST),
  create_records_request: entry(CREATE_RECORDS_REQUEST),
  knowledge_lookup: entry(knowledgeLookup),
  record_treatment_reason: entry(RECORD_TREATMENT_REASON),
  hold_slot: entry(holdSlot),
};

/** The action by name, never a property every object has (`toString`, `__proto__`). */
export function actionNamed(name: string): ActionDef | undefined {
  return Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined;
}

export function allowContext(c: ConversationRow): { tier: IdentityTier; channel: ChannelClass; kind: 'patient' | 'operations' } {
  return { tier: c.identity, channel: channelClass(c.channel), kind: c.kind };
}

/** The actions this conversation may call now, as the model is offered them. Operations items get none. */
export function actionsFor(c: ConversationRow): { name: string; description: string; input_schema: unknown }[] {
  const allow = allowContext(c);
  return Object.values(ACTIONS)
    .filter((def) => def.allowed(allow))
    .map((def) => ({ name: def.name, description: def.description, input_schema: z.toJSONSchema(def.input) }));
}
