// Answering (plan FD-59): code fetches the facts, the model only phrases them. A plain phrasing (an intent) runs its tool
// at once; with a key its data goes to one model call with no tools, without one the cards are the answer. Any other
// question runs a tool loop through `deps.chatModel`: at most 4 rounds and 6 tool calls in 15 s of real time, the last
// round with no tools. A failed or timed-out call answers the cards gathered so far. The prose is then checked: a cite
// survives only if a tool of this ask returned its id (its label and link are ours), and a count that is not in the data
// drops the prose. The log line carries tool names, counts, rounds, milliseconds and the outcome, never the question,
// the answer or a name.
// FD-60: the offered list, the call lookup and the intent path go through `offeredTo`, so each person's model sees only
// the tools they may use, and a call to any other gets `not_allowed`. A propose tool stores a pending proposal (at most
// three an ask) and the answer carries them; it runs with the conversations this ask's tools returned (`cited`).

import type { AnswerSegment, AskAnswer, AskApi, ChatMessage, FactCard, ProposalView, SessionUser } from '../contracts.js';
import { ASK_HISTORY_MAX, ASK_TURN_MAX, PROPOSALS_PER_ASK } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { realNowMs } from '../lib/clock.js';
import { llmKeySet } from '../today/engines.js';
import { numberGuard, toSegments } from './cite.js';
import { matchIntent } from './intents.js';
import { ASK_FINAL_NOTE, ASK_INTENT_NOTE, ASK_SYSTEM_PROMPT } from './prompt.js';
import { isContextTool, offeredTo, refusalText } from './proposals/tools.js';
import { allowedCites, ASK_TOOLS, toolDef, toolNamed, type AskTool, type ToolResult } from './tools.js';

export interface AskLimits {
  rounds: number;
  toolCalls: number;
  budgetMs: number;
}
export const ASK_LIMITS: AskLimits = { rounds: 4, toolCalls: 6, budgetMs: 15_000 };

const NO_KEY = 'Ask AI needs an LLM key. Search still works.';
const GUARDED = 'Here is what the data shows.';
const UNAVAILABLE = "I couldn't read that just now.";
const CARDS_MAX = 6;
const TOOL_JSON_MAX = 20_000;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

type Outcome = AskAnswer['model'] | 'guarded';

/** What a tool call comes to: its result, or the code the model is told. */
type Ran = { ok: true; result: ToolResult; refused: string | null } | { ok: false; error: 'unknown_tool' | 'not_allowed' | 'proposal_limit' | 'invalid_input' | 'unavailable' };

export async function ask(
  deps: AppDeps,
  user: SessionUser,
  req: AskApi['POST /api/ask']['body'],
  signal: AbortSignal,
  limits: Partial<AskLimits> = {},
): Promise<AskAnswer> {
  const max: AskLimits = { ...ASK_LIMITS, ...limits };
  const started = realNowMs();
  // One budget for everything the ask does: the caller going away or the time running out ends a call in flight.
  const joined = AbortSignal.any([signal, AbortSignal.timeout(max.budgetMs)]);
  const question = req.question.trim();
  const results: ToolResult[] = [];
  const ran: AskTool[] = [];
  const proposals: ProposalView[] = [];
  const tools = ASK_TOOLS.filter((t) => offeredTo(user, t));
  let rounds = 0;
  let calls = 0;

  async function runTool(name: string, rawInput: unknown): Promise<Ran> {
    const tool = toolNamed(name);
    if (!tool) return { ok: false, error: 'unknown_tool' };
    if (!tools.includes(tool)) return { ok: false, error: 'not_allowed' };
    if (isContextTool(tool) && tool.proposes && proposals.length >= PROPOSALS_PER_ASK) return { ok: false, error: 'proposal_limit' };
    const input = tool.input.safeParse(rawInput);
    if (!input.success) return { ok: false, error: 'invalid_input' };
    try {
      let result: ToolResult;
      let refused: string | null = null;
      if (isContextTool(tool)) {
        // The conversations this ask's tools returned, as the cites allow them.
        const cited = new Set([...allowedCites(results).values()].filter((c) => c.kind === 'conversation').map((c) => c.id));
        const one = await tool.runWith(deps, user, input.data, { cited }, joined);
        if (one.proposal) proposals.push(one.proposal);
        ({ result, refused } = one);
      } else {
        result = await tool.run(deps, user, input.data, joined);
      }
      results.push(result);
      if (!ran.includes(tool)) ran.push(tool);
      return { ok: true, result, refused };
    } catch (err) {
      deps.log.warn({ tool: tool.name, err_class: classOf(err) }, 'ask tool failed');
      return { ok: false, error: 'unavailable' };
    }
  }

  const cards = (): FactCard[] => {
    const seen = new Set<string>();
    return results
      .flatMap((r) => r.cards)
      .filter((c) => {
        const key = JSON.stringify(c);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, CARDS_MAX);
  };

  function finish(answer: Omit<AskAnswer, 'cards' | 'tools'>, outcome: Outcome): AskAnswer {
    const done: AskAnswer = { ...answer, cards: cards(), tools: ran.map((t) => t.label), proposals };
    deps.log.info({ tools: ran.map((t) => t.name), cards: done.cards.length, rounds, tool_calls: calls, ms: realNowMs() - started, outcome }, 'ask');
    return done;
  }

  /** The model's prose as an answer: cites kept only where a tool returned them, the prose dropped on an invented count. */
  function phrased(text: string): AskAnswer {
    const guarded = !numberGuard(
      text,
      results.map((r) => r.data),
    );
    if (guarded) return finish({ segments: [{ text: GUARDED }], model: 'used', guarded: true }, 'guarded');
    const segments: AnswerSegment[] = toSegments(text, allowedCites(results));
    return finish({ segments, model: 'used', guarded: false }, 'used');
  }

  const history: ChatMessage[] = (req.history ?? []).slice(-ASK_HISTORY_MAX).map((t) => ({ role: t.role, content: t.text.slice(0, ASK_TURN_MAX) }));
  const keyed = llmKeySet(deps);

  /** One chat call; a thrown call or a timeout is logged by class and ends the ask as `failed`. */
  async function complete(messages: ChatMessage[], withTools: boolean): Promise<{ content: string | null; tool_calls: { id: string; name: string; arguments: string }[] } | null> {
    rounds += 1;
    try {
      return await deps.chatModel.complete({ messages: [...messages], ...(withTools ? { tools: tools.map(toolDef) } : {}), signal: joined });
    } catch (err) {
      deps.log.warn({ err_class: classOf(err), round: rounds }, 'ask model call failed');
      return null;
    }
  }

  // ───────────── an intent: its tool runs by itself ─────────────
  const intent = matchIntent(question);
  if (intent !== null) {
    const one = await runTool(intent.tool, intent.input);
    const kind = intent.tool === 'propose_text_waitlist' ? 'text_waitlist' : null;
    // A proposal the person may not make, or one refused at its dry run, is said in words: no model phrases a refusal.
    const refused = !one.ok && one.error === 'not_allowed' ? 'not_allowed' : one.ok ? one.refused : null;
    if (kind !== null && refused !== null) return finish({ segments: [{ text: refusalText(kind, refused) }], model: keyed ? 'not_needed' : 'no_key', guarded: false }, keyed ? 'not_needed' : 'no_key');
    if (!one.ok) return finish({ segments: [{ text: UNAVAILABLE }], model: keyed ? 'failed' : 'no_key', guarded: false }, keyed ? 'failed' : 'no_key');
    if (!keyed) return finish({ segments: [], model: 'no_key', guarded: false }, 'no_key');
    const reply = await complete(
      [
        { role: 'system', content: ASK_SYSTEM_PROMPT },
        ...history,
        { role: 'user', content: `${ASK_INTENT_NOTE}\n\nQuestion: ${question}\n\nData (${intent.tool}):\n${JSON.stringify(one.result.data).slice(0, TOOL_JSON_MAX)}` },
      ],
      false,
    );
    const text = reply?.content?.trim() ?? '';
    return text === '' ? finish({ segments: [], model: 'failed', guarded: false }, 'failed') : phrased(text);
  }

  // ───────────── no key: the search groups are the answer ─────────────
  if (!keyed) {
    await runTool('search', { query: question.slice(0, 100) });
    return finish({ segments: [{ text: NO_KEY }], model: 'no_key', guarded: false }, 'no_key');
  }

  // ───────────── a free question: the tool loop ─────────────
  const messages: ChatMessage[] = [{ role: 'system', content: ASK_SYSTEM_PROMPT }, ...history, { role: 'user', content: question }];
  for (;;) {
    // The last round, or the tool calls used up, asks for the final answer with no tools.
    const last = rounds >= max.rounds - 1 || calls >= max.toolCalls;
    if (last) messages.push({ role: 'user', content: ASK_FINAL_NOTE });
    const reply = await complete(messages, !last);
    if (reply === null) return finish({ segments: [], model: 'failed', guarded: false }, 'failed');
    if (last || reply.tool_calls.length === 0) {
      const text = reply.content?.trim() ?? '';
      return text === '' ? finish({ segments: [], model: 'failed', guarded: false }, 'failed') : phrased(text);
    }
    messages.push({ role: 'assistant', content: reply.content, tool_calls: reply.tool_calls });
    for (const c of reply.tool_calls) {
      if (calls >= max.toolCalls) {
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify({ error: 'tool_limit' }) });
        continue;
      }
      calls += 1;
      let input: unknown = null;
      try {
        input = JSON.parse(c.arguments);
      } catch {
        // not JSON: refused below as invalid input
      }
      const one = await runTool(c.name, input);
      messages.push({ role: 'tool', tool_call_id: c.id, content: one.ok ? JSON.stringify(one.result.data).slice(0, TOOL_JSON_MAX) : JSON.stringify({ error: one.error }) });
    }
  }
}
