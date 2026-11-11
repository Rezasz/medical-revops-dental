// The scripted model for Demo 1's end-to-end cases (plan FD-36): the only part of the composed app that is not real.
// It answers by what each request offers, never by its position in the run:
// - a classification request (the classifier's system prompt) gets the case's scenario key, once that key is in the
//   request's scenario list; one that lists no scenario (the classifier behind a code card, FD-109) gets no flags;
// - an outbound check (the reply checker's system prompt) gets no flags;
// - a tool-loop request is answered from the case's step for the latest patient message: the step's actions in order,
//   each one the first whose result is not yet in the request, with arguments taken from the results already there;
//   then the step's reply.
// Every request is recorded by its shape (its kind, the tools it offers and the last message's role), never its text.
// A request the case does not expect is recorded as a failure with that shape and answered with a thrown error, which
// the engine turns into its failure path; each case asserts the failures are empty, so the case fails with the shape.

import type { ChatMessage, ChatModel, ChatRequest, ChatResponse, ToolCall } from '../../server/src/contracts.js';

export type RequestKind = 'classify' | 'check' | 'loop';

/** What a request looked like, without a word of its text. */
export interface RequestShape {
  kind: RequestKind;
  tools: string[];
  last_role: ChatMessage['role'] | null;
}

/** The parsed value of each tool result in the request since the latest patient message, by action name. */
export type Results = Readonly<Record<string, unknown>>;

export interface ScriptAction {
  name: string;
  args(results: Results): unknown;
}

/**
 * The script's answer to one patient message. `completion` is a pick of the last offer: the engine books it in code
 * (FD-30 rule 6) without asking for an action, so the script answers the step's first tool-loop request with neither a
 * tool call nor text, and any later request for it is a failure.
 */
export type ScriptStep =
  | { patient: string; actions?: readonly ScriptAction[]; reply: (results: Results) => string }
  | { patient: string; completion: true };

export interface ScriptCase {
  /** the scenario key every classification answers */
  scenario: string;
  steps: readonly ScriptStep[];
}

export interface ScriptedModel extends ChatModel {
  readonly requests: RequestShape[];
  /** each unexpected request, as `<why>: <shape>` */
  readonly failures: string[];
  /** every tool call the script made, in order */
  readonly calls: { name: string; args: unknown }[];
}

const CLASSIFIER_START = 'You sort the new messages';
const CHECKER_START = 'You check a reply';
/** The classifier's scenario list when it is asked for its flags only. */
const NO_SCENARIOS = '\nScenarios:\n- (none)\n';
const NO_FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false };

function kindOf(req: ChatRequest): RequestKind {
  const first = req.messages[0];
  const system = first?.role === 'system' ? first.content : '';
  if (system.startsWith(CLASSIFIER_START)) return 'classify';
  if (system.startsWith(CHECKER_START)) return 'check';
  return 'loop';
}

const shapeOf = (req: ChatRequest): RequestShape => ({
  kind: kindOf(req),
  tools: (req.tools ?? []).map((t) => t.name),
  last_role: req.messages.at(-1)?.role ?? null,
});

const describe = (s: RequestShape): string => `${s.kind} request, tools [${s.tools.join(', ')}], last message ${s.last_role ?? 'none'}`;

/** The text inside a <patient_message> block, as the engine wraps it. */
function unwrap(content: string): string {
  const m = /^<patient_message>\n([\s\S]*)\n<\/patient_message>$/.exec(content);
  return m ? (m[1] as string) : content;
}

/** The latest patient message and what the tool loop has done since it: each call's name and parsed result, in order. */
function sinceLatestPatient(req: ChatRequest): { text: string | null; done: { name: string; result: { ok: boolean; value?: unknown; error?: string } }[] } {
  let at = -1;
  req.messages.forEach((m, i) => {
    if (m.role === 'user') at = i;
  });
  if (at < 0) return { text: null, done: [] };
  const user = req.messages[at] as Extract<ChatMessage, { role: 'user' }>;
  const names = new Map<string, string>();
  const done: { name: string; result: { ok: boolean; value?: unknown; error?: string } }[] = [];
  for (const m of req.messages.slice(at + 1)) {
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) names.set(c.id, c.name);
    if (m.role === 'tool') done.push({ name: names.get(m.tool_call_id) ?? 'unknown', result: JSON.parse(m.content) as { ok: boolean; value?: unknown } });
  }
  return { text: unwrap(user.content), done };
}

export function scriptedModel(c: ScriptCase): ScriptedModel {
  const requests: RequestShape[] = [];
  const failures: string[] = [];
  const calls: { name: string; args: unknown }[] = [];
  let callSeq = 0;

  const fail = (why: string, shape: RequestShape): never => {
    failures.push(`${why}: ${describe(shape)}`);
    throw new Error('unexpected request');
  };

  function loop(req: ChatRequest, shape: RequestShape): ChatResponse {
    const { text, done } = sinceLatestPatient(req);
    const step = c.steps.find((s) => s.patient === text);
    if (!step) return fail('no step for the latest patient message', shape);
    const failed = done.find((d) => !d.result.ok);
    if (failed) return fail(`${failed.name} answered ${failed.result.error ?? 'not ok'}`, shape);
    if ('completion' in step) {
      // The pick is the engine's to book in code; a second request for it means the engine did not.
      if (done.length > 0 || shape.tools.length === 0) return fail('a pick the engine did not complete in code', shape);
      return { content: '', tool_calls: [] };
    }
    const results: Record<string, unknown> = {};
    for (const d of done) results[d.name] = d.result.value;
    const next = (step.actions ?? []).find((a) => !done.some((d) => d.name === a.name));
    if (next) {
      if (!shape.tools.includes(next.name)) return fail(`${next.name} is not offered`, shape);
      const args = next.args(results);
      calls.push({ name: next.name, args });
      const call: ToolCall = { id: `call_${(callSeq += 1)}`, name: next.name, arguments: JSON.stringify(args) };
      return { content: null, tool_calls: [call] };
    }
    return { content: step.reply(results), tool_calls: [] };
  }

  return {
    requests,
    failures,
    calls,
    async complete(req) {
      const shape = shapeOf(req);
      requests.push(shape);
      if (shape.kind === 'classify') {
        const system = req.messages[0]?.content ?? '';
        if (system.includes(NO_SCENARIOS)) {
          const none = { scenario_key: null, confidence: 'high', language: 'en', reason: 'Scripted.', flags: NO_FLAGS, summary: '' };
          return { content: JSON.stringify(none), tool_calls: [] };
        }
        if (!system.includes(`\n- ${c.scenario}: `)) return fail(`scenario ${c.scenario} is not in the list`, shape);
        const answer = { scenario_key: c.scenario, confidence: 'high', language: 'en', reason: 'Scripted.', flags: NO_FLAGS, summary: 'Scripted case.' };
        return { content: JSON.stringify(answer), tool_calls: [] };
      }
      if (shape.kind === 'check') return { content: JSON.stringify(CLEAN), tool_calls: [] };
      return loop(req, shape);
    },
    async check() {
      return { ok: true, latency_ms: 0 };
    },
    async transcribe() {
      throw new Error('no transcription in Demo 1');
    },
  };
}

/** The options a find_slots result offered. */
export function offered(results: Results): { slot_id: string; label: string }[] {
  const value = results.find_slots as { options?: { slot_id: string; label: string }[] } | undefined;
  return value?.options ?? [];
}

/** The booked label a book_slot result gave. */
export function bookedLabel(results: Results): string {
  const value = results.book_slot as { booked?: { label?: string } } | undefined;
  return value?.booked?.label ?? '';
}
