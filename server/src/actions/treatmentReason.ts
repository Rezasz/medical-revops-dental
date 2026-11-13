// The record_treatment_reason action (spec §6.6 "Action catalog", FD-49): the assistant notes why a verified patient has
// not scheduled their treatment, and the next action for that reason is done (a task, the run handed off, or its next
// step moved to a date). It works on the conversation's own patient and their plan; the model names neither. It sends
// nothing itself: for fear the answer's `say` is the fixed reassuring text, which the runner and the send gate deliver.

import { z } from 'zod';
import { getCrmPatient } from '../crm/read.js';
import { planFor, recordTreatmentReason, TreatmentReasonError, type NextAction } from '../treatment/reasons.js';
import { FEAR_TEXT } from '../treatment/texts.js';
import type { ActionContext, ActionDef } from './catalog.js';
import { ALLOW } from './identity.js';
import { fail } from './texts.js';

// The answer's shape is each action's own; the catalog reads it as unknown.
const action = <I extends z.ZodObject>(def: ActionDef<I>): ActionDef<I> => def;

/** `no_response` is the funnel's, never the model's. */
const REASONS = ['cost', 'fear', 'timing', 'insurance', 'spouse', 'wait', 'second_opinion'] as const;
const NO_PLAN_HINT = 'Hand off to the front office.';
const DATE_HINT = 'Ask which date to follow up on.';

/** What the model does after each outcome; fixed words, no detail of the patient's. */
const THEN: Record<NextAction, string> = {
  billing_task: 'Billing will follow up. Tell the patient a team member will be in touch, and do not discuss cost or coverage.',
  front_office_task: 'The front office will follow up. Tell the patient a team member will be in touch.',
  clinical_task: 'The clinical team will follow up. The reassuring answer is sent for you; do not repeat it.',
  defer: 'The practice will text them on the date they gave. Tell them so.',
  continue: 'Offer times with find_slots.',
};

/** The turn's language when the assistant's turn sets one (PM consult 42, A), as pms.ts's langOf; else the preference. */
const langOf = (ctx: ActionContext, patientId: string): 'en' | 'es' =>
  ctx.lang ?? (getCrmPatient(ctx.deps.db, patientId)?.preferred_language === 'es' ? 'es' : 'en');

export const RECORD_TREATMENT_REASON = action({
  name: 'record_treatment_reason',
  kind: 'write',
  description:
    "Record why the verified patient has not scheduled the treatment the practice recommended: cost, fear, timing, insurance, spouse (needs to talk to family), wait (wants to wait) or second_opinion. For spouse or wait, ask which date to follow up on first and pass it as follow_up_on (YYYY-MM-DD). Cost, insurance and second_opinion hand the patient to the team.",
  input: z.strictObject({
    reason: z.enum(REASONS),
    follow_up_on: z.string().trim().max(32).optional().describe('YYYY-MM-DD; only for spouse and wait'),
  }),
  allowed: ALLOW.verified,
  async run(ctx, input) {
    const patientId = ctx.conversation.patient_id;
    if (patientId === null) return fail('identity_required');
    const plan = planFor(ctx.deps.db, patientId);
    if (plan === null) return { ok: false, error: 'not_found', hint: NO_PLAN_HINT };
    try {
      const out = recordTreatmentReason(ctx.deps, {
        patient_id: patientId,
        plan_id: plan,
        reason: input.reason,
        ...(input.follow_up_on !== undefined ? { follow_up_on: input.follow_up_on } : {}),
        source: 'assistant',
        actor: ctx.actor,
        conversation_id: ctx.conversation.id,
        dryRun: ctx.dryRun,
      });
      const value = { reason: input.reason, next: out.next, then: THEN[out.next], ...(ctx.dryRun ? { dry_run: true } : {}) };
      return input.reason === 'fear' ? { ok: true, value, say: FEAR_TEXT[langOf(ctx, patientId)] } : { ok: true, value };
    } catch (err) {
      if (!(err instanceof TreatmentReasonError)) throw err;
      return err.code === 'invalid_date' ? { ok: false, error: 'invalid', hint: DATE_HINT } : { ok: false, error: 'not_found', hint: NO_PLAN_HINT };
    }
  },
});
