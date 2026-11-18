// The scripted model for Demo 1's end-to-end cases (plan FD-36): the only part of the composed app that is not real.
// It answers by what each request offers, never by its position in the run:
// - a classification request (the classifier's system prompt) gets the case's scenario key, once that key is in the
//   request's scenario list; one that lists no scenario (the classifier behind a code card, FD-109) gets no flags;
// - an outbound check (the reply checker's system prompt) gets no flags;
// - a tool-loop request is answered from the case's step for the latest patient message: the step's actions in order,
//   each one the first whose result is not yet in the request, with arguments taken from the results already there and
//   the times the system prompt lists as on offer (FD-162's section, which a later turn books from); then the step's
//   reply.
// Every request is recorded by its shape (its kind, the tools it offers and the last message's role), never its text.
// A request the case does not expect is recorded as a failure with that shape and answered with a thrown error, which
// the engine turns into its failure path; each case asserts the failures are empty, so the case fails with the shape.
//
// Demo 2 (plan FD-62) adds demo2Model: the night's patients and ⌘K, still by what each request offers.
// - a classification places a message about a cleaning, or a pick of an offered time, as recall_reply when the list
//   offers it, and leaves anything else unplaced, so FD-44's turn hint names the workflow's scenario for a reply to a
//   workflow's text; its language is Spanish when the message is. A pick is placed because the classifier sees only
//   the new messages: the VA patient wrote first and no workflow texted them, so no hint places their pick;
// - a tool-loop turn searches prophy times and offers every time found, in the code's order (an ordinal books only when
//   the reply lists all the times, FD-135); the patient's pick of the first is booked by the engine in code (FD-30
//   rule 6), never by the script. Several patients can pick in one step and their turns run at once, so the code's
//   pick can lose its chair. FD-162 books only a time the patient read, so the script then searches again and offers
//   anew, its own lane's time first (each conversation a lane, in the order the script first sees it, moving one on
//   per chair that lane lost); the night's patient picks again;
// - a money question never reaches it: FD-27's money card answers in code, and asks the classifier for flags only;
// - ⌘K: an intent's one phrasing call (FD-59) gets a sentence that cites only ids the tool's data holds and states no
//   count; any other ⌘K request (the free tool loop) is unexpected.

import { ASK_INTENT_NOTE, ASK_SYSTEM_PROMPT } from '../../server/src/ask/prompt.js';
import { OFFERED_HEAD } from '../../server/src/assistant/prompt.js';
import type { ChatMessage, ChatModel, ChatRequest, ChatResponse, ToolCall } from '../../server/src/contracts.js';

export type RequestKind = 'classify' | 'check' | 'loop' | 'ask';

/** What a request looked like, without a word of its text. */
export interface RequestShape {
  kind: RequestKind;
  tools: string[];
  last_role: ChatMessage['role'] | null;
}

/** The parsed value of each tool result in the request since the latest patient message, by action name. */
export type Results = Readonly<Record<string, unknown>>;

/** A time the practice's last message offered, as the system prompt lists it (FD-162's "Times on offer"). */
export interface OnOffer {
  slot_id: string;
  label: string;
}

export interface ScriptAction {
  name: string;
  args(results: Results, onOffer: readonly OnOffer[]): unknown;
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
const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };

function kindOf(req: ChatRequest): RequestKind {
  const first = req.messages[0];
  const system = first?.role === 'system' ? first.content : '';
  if (system.startsWith(CLASSIFIER_START)) return 'classify';
  if (system.startsWith(CHECKER_START)) return 'check';
  if (system.startsWith(ASK_SYSTEM_PROMPT)) return 'ask';
  return 'loop';
}

/** The times the request's system prompt lists as on offer, in its order; none when it has no such section. */
function timesOnOffer(req: ChatRequest): OnOffer[] {
  const first = req.messages[0];
  const system = first?.role === 'system' ? first.content : '';
  const at = system.indexOf(OFFERED_HEAD);
  if (at < 0) return [];
  const section = system.slice(at + OFFERED_HEAD.length).split('\n## ')[0] ?? '';
  return [...section.matchAll(/^- (.+): slot_id (\S+)$/gmu)].map((m) => ({ label: m[1] as string, slot_id: m[2] as string }));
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
      const args = next.args(results, timesOnOffer(req));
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
    // The script stands in for a provider with a key (FD-83's ready reads the store; the script is every task's model).
    ready: () => true,
  };
}

// ───────────── Demo 2 (FD-62): the night's patients and ⌘K ─────────────

const SPANISH = /[¿¡áéíóúñ]/i;
const ABOUT_A_CLEANING = /\bcleaning\b/i;
/** A pick of the first time offered, as the night's patients write it in either language. */
const PICKS_FIRST = /\bfirst one\b|\bla primera\b/i;

/** Every value under a key named `key` anywhere in a tool's data, in document order. */
function valuesOf(data: unknown, key: string): unknown[] {
  const out: unknown[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === key) out.push(x);
        walk(x);
      }
    }
  };
  walk(data);
  return out;
}

export function demo2Model(): ScriptedModel {
  const requests: RequestShape[] = [];
  const failures: string[] = [];
  const calls: { name: string; args: unknown }[] = [];
  let callSeq = 0;

  const fail = (why: string, shape: RequestShape): never => {
    failures.push(`${why}: ${describe(shape)}`);
    throw new Error('unexpected request');
  };
  const call = (name: string, args: unknown): ChatResponse => {
    calls.push({ name, args });
    return { content: null, tool_calls: [{ id: `call_${(callSeq += 1)}`, name, arguments: JSON.stringify(args) }] };
  };
  const say = (content: string): ChatResponse => ({ content, tool_calls: [] });
  // A conversation's lane: its first message (the practice's workflow text, or the patient's own first text) in the
  // order the script first sees it.
  const lanes = new Map<string, number>();
  const laneOf = (req: ChatRequest): number => {
    const key = req.messages.find((m) => m.role !== 'system')?.content ?? '';
    if (!lanes.has(key)) lanes.set(key, lanes.size);
    return lanes.get(key) as number;
  };
  /** The chairs each lane's picks lost, over all its turns. */
  const lostBy = new Map<number, number>();

  function classify(req: ChatRequest, shape: RequestShape): ChatResponse {
    const system = req.messages[0]?.content ?? '';
    const texts = req.messages.filter((m) => m.role === 'user').map((m) => m.content);
    const language = texts.some((t) => SPANISH.test(t)) ? 'es' : 'en';
    if (system.includes(NO_SCENARIOS)) {
      return say(JSON.stringify({ scenario_key: null, confidence: 'high', language, reason: 'Scripted.', flags: NO_FLAGS, summary: '' }));
    }
    const offersRecall = system.includes('\n- recall_reply: ');
    const places = texts.some((t) => ABOUT_A_CLEANING.test(t) || PICKS_FIRST.test(t));
    if (places && !offersRecall) return fail('recall_reply is not in the list', shape);
    const scenario = places ? 'recall_reply' : null;
    return say(JSON.stringify({ scenario_key: scenario, confidence: scenario ? 'high' : 'low', language, reason: 'Scripted.', flags: NO_FLAGS, summary: 'Scripted night.' }));
  }

  function loop(req: ChatRequest, shape: RequestShape): ChatResponse {
    const { text, done } = sinceLatestPatient(req);
    if (text === null) return fail('a tool loop with no patient message', shape);
    const es = SPANISH.test(text);
    // The code's booking of a pick can lose its chair to another patient's in the same step. Nothing else may fail.
    const broken = done.find((d) => !d.result.ok && d.name !== 'book_slot');
    if (broken) return fail(`${broken.name} answered ${broken.result.error ?? 'not ok'}`, shape);
    const booked = done.find((d) => d.name === 'book_slot' && d.result.ok);
    if (booked) {
      const label = (booked.result.value as { booked?: { label?: string } } | undefined)?.booked?.label ?? '';
      return say(es ? `Listo, su cita es ${label}.` : `You're booked for ${label}.`);
    }
    // The engine books a pick once a turn (FD-162): a second booking in a turn is unexpected.
    const lost = done.filter((d) => d.name === 'book_slot' && !d.result.ok).length;
    if (lost > 1) return fail('a turn that booked twice', shape);
    const last = done.at(-1);
    if (!last || last.name === 'book_slot') {
      if (!shape.tools.includes('find_slots')) return fail('find_slots is not offered', shape);
      return call('find_slots', { type: 'prophy' });
    }
    if (last.name !== 'find_slots') return fail(`an unexpected ${last.name}`, shape);
    const options = (last.result.value as { options?: { slot_id: string; label: string }[] } | undefined)?.options ?? [];
    if (options.length === 0) return fail('find_slots offered nothing', shape);
    // A pick the engine did not try to book in code is unexpected: every pick here is of a time the patient read.
    if (PICKS_FIRST.test(text) && lost === 0) return fail('a pick the engine did not book in code', shape);
    let from = 0;
    if (lost > 0) {
      const lane = laneOf(req);
      lostBy.set(lane, (lostBy.get(lane) ?? 0) + 1);
      from = (lane + (lostBy.get(lane) as number)) % options.length;
    }
    const labels = [...options.slice(from), ...options.slice(0, from)].map((o) => o.label);
    const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} ${es ? 'o' : 'or'} ${labels.at(-1) as string}` : (labels[0] as string);
    if (lost > 0) return say(es ? `Esto es lo que hay ahora: tengo ${list}. ¿Cuál le sirve?` : `Here is what is open now: I have ${list}. Which works for you?`);
    return say(es ? `Con gusto. Tengo ${list}. ¿Cuál le sirve?` : `Happy to help. I have ${list}. Which works for you?`);
  }

  function askAnswer(req: ChatRequest, shape: RequestShape): ChatResponse {
    const last = req.messages.at(-1);
    if (shape.tools.length > 0 || last?.role !== 'user' || !last.content.startsWith(ASK_INTENT_NOTE)) return fail('a free ⌘K question', shape);
    const at = last.content.indexOf(':\n', last.content.indexOf('\n\nData ('));
    let data: unknown = null;
    try {
      data = JSON.parse(last.content.slice(at + 2));
    } catch {
      return fail("an intent's data that is not JSON", shape);
    }
    // Only ids the tool's data holds, and no count: the cards carry the numbers.
    const conversation = valuesOf(data, 'conversation_id').find((v): v is number => typeof v === 'number');
    const cite = conversation === undefined ? '' : ` The first one to look at is [[c:${conversation}]].`;
    return say(`Here is what the practice's data shows.${cite}`);
  }

  return {
    requests,
    failures,
    calls,
    async complete(req) {
      const shape = shapeOf(req);
      requests.push(shape);
      if (shape.kind === 'classify') return classify(req, shape);
      if (shape.kind === 'check') return say(JSON.stringify(CLEAN));
      if (shape.kind === 'ask') return askAnswer(req, shape);
      return loop(req, shape);
    },
    async check() {
      return { ok: true, latency_ms: 0 };
    },
    async transcribe() {
      throw new Error('no transcription in Demo 2');
    },
    // The script stands in for a provider with a key (FD-83's ready reads the store; the script is every task's model).
    ready: () => true,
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
