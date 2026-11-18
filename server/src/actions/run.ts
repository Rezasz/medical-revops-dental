// Running one action (spec §6.6): the name, the tier and channel, then the input, all checked before anything reaches
// a connector; the answer as the model sees it, a trace with masked arguments, and one log line of name, outcome and
// milliseconds. Nothing the model or the patient wrote reaches a log line or an error hint.

import type { ActionErrorCode, ActionResult, ActionTrace, ConversationRow } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { now } from '../lib/clock.js';
import { actionNamed, allowContext, type ActionDef } from './catalog.js';
import { maskArgs } from './redact.js';
import { fail, invalid } from './texts.js';

const VIA = /^[a-z][a-z0-9_:]{0,63}$/;

/**
 * Why an action is refused here: `not_allowed` when no tier would do (operations items, a channel it never runs on,
 * a tier it is not for); otherwise the conversation is not verified yet — `needs_dob` where verify_identity can pick
 * the patient (a known phone number), `identity_required` elsewhere.
 */
function refusal(def: ActionDef, c: ReturnType<typeof allowContext>): ActionErrorCode | null {
  if (def.allowed(c)) return null;
  // Verifying would not help when no tier does, or when a lower tier than verified already would (verify_identity on
  // a number on file for nobody: there is no one to verify against).
  if (c.kind !== 'patient' || !def.allowed({ ...c, tier: 'verified' }) || def.allowed({ ...c, tier: 'unverified' })) return 'not_allowed';
  return c.channel === 'phone' && c.tier === 'unverified' ? 'needs_dob' : 'identity_required';
}

/** The schema's own field names at fault: never a value, never a key the model invented. */
function faultyFields(def: ActionDef, issues: readonly { path: readonly PropertyKey[]; code: string; keys?: readonly string[] }[]): string[] {
  const own = new Set(Object.keys(def.input.shape));
  const fields: string[] = [];
  for (const issue of issues) {
    const top = issue.path[0];
    if (typeof top === 'string' && own.has(top)) fields.push(top);
  }
  return fields;
}

const codeOf = (r: ActionResult): string => (r.ok ? 'ok' : r.error);

export interface RunOptions {
  actor: Actor;
  dryRun: boolean;
  signal?: AbortSignal;
  approvedBy?: number;
  via?: string;
  /** the assistant turn's language, for the labels an action answers with; staff runs leave it out (FD-129) */
  lang?: 'en' | 'es';
  /** the slot ids an assistant turn may book or move to (ActionContext.offered, FD-162); staff runs leave it out */
  offered?: readonly string[];
  /**
   * The row a dry run holds (FD-30 rule 11: a dry run is on a subject the caller holds, which may never have been
   * saved), read in place of the stored one. Only with dryRun: a real run given a row is refused before anything runs.
   */
  conversation?: ConversationRow;
}

export async function runAction(
  deps: AppDeps,
  conversationId: number,
  name: string,
  rawInput: unknown,
  opts: RunOptions,
): Promise<ActionResult & { trace: ActionTrace }> {
  const started = performance.now();
  const def = actionNamed(name);
  const answer = await answerOf(deps, conversationId, def, rawInput, opts);
  const ms = Math.round(performance.now() - started);
  // An unknown name is kept out of the log and the trace: it is the model's text.
  const traced = def ? def.name : 'unknown';
  deps.log.info({ action: traced, outcome: codeOf(answer), ms }, 'action');
  return { ...answer, trace: { name: traced, dry_run: opts.dryRun, args: maskArgs(traced, rawInput), result: answer, ms } };
}

async function answerOf(
  deps: AppDeps,
  conversationId: number,
  def: ActionDef | undefined,
  rawInput: unknown,
  opts: RunOptions,
): Promise<ActionResult> {
  if (!def) return invalid([]);
  // Real conversations never run on a row from the caller: only the stored one is what the tier checks may trust.
  if (opts.conversation !== undefined && (!opts.dryRun || opts.conversation.id !== conversationId)) return fail('invalid');
  const conversation = opts.dryRun && opts.conversation !== undefined ? opts.conversation : getConversation(deps.db, conversationId);
  if (!conversation) return fail('not_found');
  // Tier and channel before the input, both before any connector call.
  const refused = refusal(def, allowContext(conversation));
  if (refused) return fail(refused);
  const parsed = def.input.safeParse(rawInput ?? {});
  if (!parsed.success) return invalid(faultyFields(def, parsed.error.issues));
  try {
    return await def.run(
      {
        deps,
        conversation,
        actor: opts.actor,
        now: now(),
        dryRun: opts.dryRun,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.approvedBy !== undefined ? { approvedBy: opts.approvedBy } : {}),
        via: opts.via !== undefined && VIA.test(opts.via) ? opts.via : null,
        ...(opts.lang === 'en' || opts.lang === 'es' ? { lang: opts.lang } : {}),
        ...(opts.offered !== undefined ? { offered: opts.offered } : {}),
      },
      parsed.data,
    );
  } catch (err) {
    // noqa: BLE001 — the model gets a fixed code whatever broke; the log line gets the class only.
    if (err instanceof ConversationError) return fail(err.code === 'not_found' ? 'not_found' : 'invalid');
    deps.log.warn({ action: def.name, err_class: err instanceof Error ? err.name : typeof err }, 'action failed');
    return fail('unavailable');
  }
}
