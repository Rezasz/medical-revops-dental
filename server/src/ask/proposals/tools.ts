// The ⌘K assistant's proposal tools (plan FD-60), spread into FD-59's ASK_TOOLS. A propose_* tool's whole effect is
// `propose` (decide.ts): the kind's dry run, one pending row and its audit. Nothing is sent, booked or switched until its
// maker taps OK on the card. `find_times` is FD-29's read `find_slots` on a cited conversation, so `propose_action` can
// name a slot.
//
// These tools need what the ask has seen: `runWith` takes the conversation ids this ask's tools returned (`cited`), and
// `offered` says whom the model may offer them to. The loop (answer.ts) offers, finds and runs every tool through
// `offeredTo`, so a call to a tool the person was not offered is refused `not_allowed`.
//
// What the model sees of a proposal is its id, kind, state and recipient count, or the refusal's code: never a name or a
// text it did not write.

import { z } from 'zod';
import { runAction } from '../../actions/run.js';
import type { ActionResult, ProposalKind, ProposalView, SessionUser } from '../../contracts.js';
import { getConversation } from '../../conversations/core.js';
import type { AppDeps } from '../../deps.js';
import { AppointmentType, LocalDate } from '../../integrations/contracts/pms.js';
import type { AskTool, ToolResult } from '../tools.js';
import { propose } from './decide.js';
import { kindNamed, mayPropose, type ProposeCtx } from './kinds.js';

/** A tool that runs with the ask's context, offered only to some people. */
export interface ContextTool<I extends z.ZodObject = z.ZodObject> extends AskTool<I> {
  /** counts toward the ask's three proposals */
  proposes: boolean;
  offered(user: SessionUser): boolean;
  runWith(deps: AppDeps, user: SessionUser, input: z.infer<I>, ctx: ProposeCtx, signal: AbortSignal): Promise<Ran>;
}

/** A tool's run, with the proposal it made or the code it was refused on. */
export interface Ran {
  result: ToolResult;
  proposal: ProposalView | null;
  refused: string | null;
}

export const isContextTool = (tool: AskTool): tool is ContextTool => 'runWith' in tool;

/** Whether this person's model is offered (and may call) the tool. */
export const offeredTo = (user: SessionUser, tool: AskTool): boolean => !isContextTool(tool) || tool.offered(user);

const NO_CITE: ProposeCtx = { cited: new Set() };
const refusal = (code: string): Ran => ({ result: { data: { refused: code }, cards: [], cites: [] }, proposal: null, refused: code });

/** The answer's words for a refusal, when no model phrases it (an intent). */
export function refusalText(kind: ProposalKind, code: string): string {
  if (code === 'not_allowed') return kind === 'text_waitlist' || kind === 'message' ? "Texting patients needs a staff member's sign-in." : "That change isn't yours to make.";
  if (code === 'no_match') return "No one on the waitlist matches today's open time.";
  if (code === 'no_pms' || code === 'unavailable' || code === 'timeout') return "I couldn't read the schedule just now.";
  if (code === 'already_paused') return 'Outreach is already paused.';
  if (code === 'already_on') return 'That workflow is already on.';
  return "That couldn't be prepared.";
}

const ONLY_PROPOSES = 'Nothing is sent until the user taps OK on the card this makes; do not say it was done.';

function proposeTool(kind: ProposalKind, name: string, label: string, description: string): ContextTool {
  const def = kindNamed(kind);
  if (!def) throw new Error(`no proposal kind ${kind}`);
  const tool: ContextTool = {
    name,
    label,
    description: `${description} ${ONLY_PROPOSES}`,
    input: def.input,
    proposes: true,
    offered: (user) => mayPropose(user, def),
    async runWith(deps, user, input, ctx, signal) {
      const made = await propose(deps, user, kind, input, ctx, signal);
      if (!made.ok) return refusal(made.code);
      const p = made.proposal;
      return { result: { data: { proposal: { id: p.id, kind: p.kind, state: p.state, recipients: p.preview.recipients } }, cards: [], cites: [] }, proposal: p, refused: null };
    },
    async run(deps, user, input, signal) {
      return (await tool.runWith(deps, user, input, NO_CITE, signal)).result;
    },
  };
  return tool;
}

const findInput = z.strictObject({ conversation_id: z.coerce.number().int().positive(), type: AppointmentType, from: LocalDate.optional(), to: LocalDate.optional() });

const findTimes: ContextTool<typeof findInput> = {
  name: 'find_times',
  label: 'Find open times',
  description:
    'Up to three open times for a visit type for the patient of a conversation this ask has read, each with a slot_id that propose_action book_slot or reschedule_visit takes. Dates are YYYY-MM-DD, at most 14 days apart. Books nothing.',
  input: findInput,
  proposes: false,
  // FD-29's actions run as a staff member.
  offered: (user) => user.kind === 'staff',
  async runWith(deps, user, input, ctx, signal) {
    if (user.kind !== 'staff') return refusal('not_allowed');
    if (!ctx.cited.has(String(input.conversation_id))) return refusal('not_cited');
    const c = getConversation(deps.db, input.conversation_id);
    if (!c || c.kind !== 'patient') return refusal('not_found');
    const slots: ActionResult = await runAction(
      deps,
      c.id,
      'find_slots',
      { type: input.type, ...(input.from ? { from: input.from } : {}), ...(input.to ? { to: input.to } : {}) },
      { actor: { kind: 'staff', id: user.staff_id }, dryRun: true, via: 'ask', signal },
    );
    if (!slots.ok) return refusal(slots.error);
    const options = ((slots.value as { options?: { slot_id: string; label: string }[] }).options ?? []).map((o) => ({ slot_id: o.slot_id, label: o.label }));
    return { result: { data: { options }, cards: [], cites: [] }, proposal: null, refused: null };
  },
  async run(deps, user, input, signal) {
    return (await findTimes.runWith(deps, user, input, NO_CITE, signal)).result;
  },
};

// One per line.
export const PROPOSAL_TOOLS: readonly AskTool[] = [
  proposeTool('text_waitlist', 'propose_text_waitlist', 'Prepare waitlist texts', "Prepares texts offering today's open time to the best waitlist matches. Code picks the patients by the waitlist's ranking; give no names. Today only."),
  proposeTool('message', 'propose_message', 'Prepare a message', 'Prepares a message to the patient of a conversation this ask has read. SMS at most 480 characters; no amounts, diagnoses or "you need".'),
  proposeTool('action', 'propose_action', 'Prepare an action', 'Prepares one action on a conversation this ask has read: confirm_visit, reschedule_visit, cancel_visit, book_slot, add_to_waitlist, hand_off, add_label, set_priority or add_note, with that action\'s input. It is checked by a dry run first.'),
  proposeTool('workflow_on', 'propose_workflow_on', 'Prepare a switch-on', "Prepares switching on an outreach workflow by its key, with the count of patients who would enter and the first batch."),
  proposeTool('pause_outreach', 'propose_pause_outreach', 'Prepare a pause', 'Prepares pausing all proactive outreach. Replies to patients still go.'),
  findTimes,
];
