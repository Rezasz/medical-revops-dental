import {
  AI_PAUSE_FOREVER,
  CLOSED_STATUSES,
  type AiEngine,
  type Category,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type TestChatRequest,
  type TestChatResponse,
  type TestChatToolCall,
  type ToolCall,
} from '../contracts.js';
import {
  aiMayReply,
  changeLeadStatus,
  countAiReplies,
  getLead,
  activePlaybooks,
  getPlaybook,
  nowIso,
  pauseAi,
  recentConversation,
  saveCollected,
  setAttention,
  tx,
  updateLeadFields,
} from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { FINAL_REPLY_RULE, buildSystemPrompt, classifierMessages, historyToMessages, looksLikeNote, parseClassifierAnswer, wrapData } from './prompt.js';
import { createMemoryHost, isLocalTool, localToolDefs, runLocalTool, type ToolHost } from './tools.js';

const MAX_TOOL_ROUNDS = 5;
const TURN_TIMEOUT_MS = 60_000;
const HISTORY_LIMIT = 30;
const REPLY_MAX_TOKENS = 1000;
const CLASSIFIER_MAX_TOKENS = 16;
/** Hard cap on AI messages per lead: past it a human takes over, whatever the conversation says. */
export const AI_REPLY_LIMIT = 20;
const REPLY_LIMIT_REASON = `ai_reply_limit: the AI sent ${AI_REPLY_LIMIT} replies; please continue personally`;

type ErrorKind = 'ai_error' | 'mcp_error';

/** A failed turn: the lead gets nothing and attention_reason becomes "<kind>: <message>". */
class TurnError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly original: unknown,
  ) {
    super(message);
  }
}

function brief(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim().slice(0, 160) || 'unknown error';
}

/** Provider, MCP and database errors can quote stored values; logs carry only the class name. */
function errName(err: unknown): string {
  return err instanceof Error ? err.name : 'error';
}

function toTurnError(kind: ErrorKind, err: unknown, signal: AbortSignal): TurnError {
  if (err instanceof TurnError) return err;
  return new TurnError(kind, signal.aborted ? 'timeout after 60s' : brief(err), err);
}

export interface AiEngineOptions {
  /** Tests shorten the 60 s per-turn limit. */
  turnTimeoutMs?: number;
}

interface TurnContext {
  host: ToolHost;
  history: ChatMessage[];
  known: { name: string | null; listing_ref: string | null };
  signal: AbortSignal;
  onToolCall?: (c: TestChatToolCall) => void;
}

export function createAiEngine(deps: AppDeps, opts: AiEngineOptions = {}): AiEngine {
  const turnTimeoutMs = opts.turnTimeoutMs ?? TURN_TIMEOUT_MS;

  async function complete(req: ChatRequest & { signal: AbortSignal }): Promise<ChatResponse> {
    if (req.signal.aborted) throw new TurnError('ai_error', 'timeout after 60s', req.signal.reason);
    try {
      return await deps.chatModel.complete(req);
    } catch (err) {
      throw toTurnError('ai_error', err, req.signal);
    }
  }

  async function runTool(call: ToolCall, ctx: TurnContext): Promise<{ args: unknown; result: string }> {
    if (ctx.signal.aborted) throw new TurnError('ai_error', 'timeout after 60s', ctx.signal.reason);
    let args: unknown;
    try {
      args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    } catch {
      return { args: call.arguments, result: 'error: arguments are not valid JSON' };
    }
    if (isLocalTool(call.name)) {
      try {
        return { args, result: await runLocalTool(call.name, args, ctx.host) };
      } catch (err) {
        throw toTurnError('ai_error', err, ctx.signal);
      }
    }
    if (!deps.tools.list().some((t) => t.name === call.name)) return { args, result: `error: unknown tool ${call.name}` };
    try {
      return { args, result: wrapData('tool_output', await deps.tools.call(call.name, args, ctx.signal)) };
    } catch (err) {
      throw toTurnError('mcp_error', err, ctx.signal);
    }
  }

  /** The tool loop shared by real turns and the test chat. Returns the reply text, or null when empty. */
  async function runTurn(ctx: TurnContext): Promise<string | null> {
    const scratch: ChatMessage[] = [];
    let forceFinal = false;
    for (let round = 0; ; round++) {
      const st = ctx.host.state();
      // Re-read every round: set_category switches to that playbook for the rest of the turn.
      const playbook = st.category ? ctx.host.playbook(st.category) : null;
      // After 5 tool rounds (or a reply that was the model's own notes) one last call goes out without
      // tools, told to answer the lead now, so the lead still gets an answer.
      const withTools = round < MAX_TOOL_ROUNDS && !forceFinal;
      const types = ctx.host.types();
      const base = buildSystemPrompt(playbook, { collected: st.collected, ...ctx.known }, types);
      const system = withTools ? base : `${base}\n\n${FINAL_REPLY_RULE}`;
      const res = await complete({
        messages: [{ role: 'system', content: system }, ...ctx.history, ...scratch],
        ...(withTools ? { tools: [...localToolDefs(playbook, types), ...deps.tools.list()] } : {}),
        signal: ctx.signal,
        max_tokens: REPLY_MAX_TOKENS,
      });
      if (!withTools || res.tool_calls.length === 0) {
        const text = res.content?.trim() || null;
        if (!text || !looksLikeNote(text)) return text;
        if (!withTools) throw new TurnError('ai_error', 'unusable reply', null);
        forceFinal = true;
        continue;
      }
      scratch.push({ role: 'assistant', content: res.content, tool_calls: res.tool_calls });
      for (const call of res.tool_calls) {
        const { args, result } = await runTool(call, ctx);
        ctx.onToolCall?.({ name: call.name, arguments: args, result });
        scratch.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }
  }

  function dbHost(leadId: number): ToolHost & { pausedUntil: string | null } {
    const host = {
      pausedUntil: null as string | null,
      state() {
        const lead = getLead(deps.db, leadId);
        if (!lead) throw new Error(`lead ${leadId} not found`);
        return { category: lead.category, collected: lead.collected, status: lead.status };
      },
      playbook: (c: Category) => getPlaybook(deps.db, c),
      types: () => activePlaybooks(deps.db),
      setCategory(c: Category) {
        updateLeadFields(deps.db, leadId, { category: c });
      },
      saveFields(fields: Record<string, string>) {
        saveCollected(deps.db, leadId, fields);
      },
      async qualify(summary: string) {
        tx(deps.db, (t) => {
          updateLeadFields(t, leadId, { summary });
          changeLeadStatus(t, leadId, 'qualified', 'ai');
        });
        const res = await deps.handover.onQualified(leadId);
        if (res.outcome === 'assigned') {
          return 'ok: qualified and handed to an agent, who has already been introduced to the lead. Nothing more to say.';
        }
        return 'ok: qualified. An agent will contact the lead soon: tell the lead a colleague will be in touch shortly, and keep answering questions meanwhile.';
      },
      async handover(reason: string) {
        const until = new Date(Date.now() + deps.env.AI_PAUSE_HOURS * 3_600_000).toISOString();
        setAttention(deps.db, leadId, `handover_to_admin: ${reason}`);
        pauseAi(deps.db, leadId, until, 'ai');
        host.pausedUntil = until;
        const lead = getLead(deps.db, leadId);
        const who = lead?.name ?? lead?.phone ?? `#${leadId}`;
        const link = `${deps.env.PUBLIC_URL.replace(/\/+$/, '')}/leads/${leadId}`;
        void deps.notifier.notify({ role: 'admin' }, { title: 'The AI handed a lead to you', body: `${who}: ${reason}`, url: `/leads/${leadId}`, tag: `lead-${leadId}` });
        const sent = await deps.waSender.sendToNumber(deps.env.ADMIN_MOBILE, `The AI handed a lead to you: ${who}. Reason: ${reason}. Open: ${link}`);
        if (!sent.ok) deps.log.warn({ leadId, error: sent.error }, 'ai: admin alert not sent');
        return 'ok: a colleague has been alerted and the AI is paused for this lead. Tell the lead politely that a colleague will help shortly.';
      },
    };
    return host;
  }

  /** Checked before any model call, so no message from the lead can talk its way past it. */
  async function stopAtReplyLimit(leadId: number, alreadyAlerted: boolean): Promise<void> {
    pauseAi(deps.db, leadId, AI_PAUSE_FOREVER, 'system');
    if (alreadyAlerted) return;
    setAttention(deps.db, leadId, REPLY_LIMIT_REASON);
    deps.log.info({ leadId }, 'ai: reply limit reached, handed to the admin');
    const lead = getLead(deps.db, leadId);
    const who = lead?.name ?? lead?.phone ?? `#${leadId}`;
    const link = `${deps.env.PUBLIC_URL.replace(/\/+$/, '')}/leads/${leadId}`;
    void deps.notifier.notify(
      { role: 'admin' },
      { title: 'The AI stopped: reply limit', body: `${who}: please continue personally`, url: `/leads/${leadId}`, tag: `lead-${leadId}` },
    );
    const sent = await deps.waSender.sendToNumber(
      deps.env.ADMIN_MOBILE,
      `The AI reached its ${AI_REPLY_LIMIT}-reply limit with ${who} and has stopped. Please continue personally: ${link}`,
    );
    if (!sent.ok) deps.log.warn({ leadId, error: sent.error }, 'ai: admin alert not sent');
  }

  async function onLeadMessages(leadId: number): Promise<void> {
    const { db } = deps;
    const lead = getLead(db, leadId);
    if (!lead || !aiMayReply(lead)) return;
    const conversation = recentConversation(db, leadId, HISTORY_LIMIT);
    // Someone (the AI or the admin) already answered the newest lead message.
    if (conversation.at(-1)?.author !== 'lead') return;
    if (countAiReplies(db, leadId) >= AI_REPLY_LIMIT) {
      await stopAtReplyLimit(leadId, lead.attention_reason === REPLY_LIMIT_REASON);
      return;
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('turn timeout')), turnTimeoutMs);
    try {
      if (lead.status === 'new') {
        if (lead.source === 'whatsapp') {
          const texts = conversation.filter((m) => m.author === 'lead').slice(0, 5).map((m) => m.text);
          const res = await complete({ messages: classifierMessages(texts), signal: ac.signal, max_tokens: CLASSIFIER_MAX_TOKENS });
          if (parseClassifierAnswer(res.content) === 'no') {
            changeLeadStatus(db, leadId, 'personal', 'ai');
            deps.log.info({ leadId }, 'ai: first message classified personal');
            return;
          }
          changeLeadStatus(db, leadId, 'chatting', 'ai');
          void deps.notifier.notify(
            { role: 'admin' },
            { title: 'New WhatsApp lead', body: `${lead.name ?? lead.phone}: ${texts.join(' ')}`, url: `/leads/${leadId}`, tag: `lead-${leadId}` },
          );
          // Not awaited: ensureLead retries for several seconds and must not delay the reply.
          void deps.bitrix.ensureLead(leadId, texts[0]).catch((err: unknown) => deps.log.error({ leadId, err: errName(err) }, 'ai: bitrix ensureLead failed'));
        } else {
          changeLeadStatus(db, leadId, 'chatting', 'ai');
        }
      }

      const host = dbHost(leadId);
      const text = await runTurn({
        host,
        history: historyToMessages(conversation),
        known: { name: lead.name, listing_ref: lead.listing_ref },
        signal: ac.signal,
      });

      // Something outside this turn (an admin pause, a handover that paused the AI) wins over our reply,
      // but the pause this turn's own handover_to_admin set does not silence its polite closing message.
      const now = getLead(db, leadId);
      if (!now) return;
      const ownPause =
        host.pausedUntil !== null &&
        now.ai_paused_until === host.pausedUntil &&
        !(CLOSED_STATUSES as readonly string[]).includes(now.status);
      if (!aiMayReply(now) && !ownPause) {
        deps.log.info({ leadId }, 'ai: reply dropped, the AI may no longer answer this lead');
        return;
      }
      if (!text) {
        if (!host.pausedUntil) setAttention(db, leadId, 'ai_error: empty reply');
        deps.log.warn({ leadId }, 'ai: model returned an empty reply');
        return;
      }
      const sent = await deps.waSender.sendToLead(leadId, text, 'ai');
      if (!sent.ok) deps.log.warn({ leadId, error: sent.error }, 'ai: reply not sent');
    } catch (err) {
      const e = toTurnError('ai_error', err, ac.signal);
      setAttention(db, leadId, `${e.kind}: ${e.message}`);
      deps.log.error({ leadId, kind: e.kind, err: errName(e.original) }, 'ai turn failed');
      void deps.notifier.notify(
        { role: 'admin' },
        { title: 'The AI could not answer', body: `${lead.name ?? lead.phone}: ${e.kind}: ${e.message}`, url: `/leads/${leadId}`, tag: `lead-${leadId}` },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function testChat(category: Category, req: TestChatRequest): Promise<TestChatResponse> {
    const saved = getPlaybook(deps.db, category);
    const tested = req.playbook
      ? { built_in: saved?.built_in ?? false, sort_order: saved?.sort_order ?? 0, ...req.playbook, category, updated_at: saved?.updated_at ?? nowIso() }
      : saved;
    const toolCalls: TestChatToolCall[] = [];
    const collected = req.collected ?? {};
    if (!tested) return { transcript: req.transcript, tool_calls: [], collected, qualified: false, error: 'playbook not found' };

    const host = createMemoryHost({
      category,
      collected,
      status: 'chatting',
      playbookFor: (c) => (c === category ? tested : getPlaybook(deps.db, c)),
      // The tested type is offered even while retired, so a draft can be tried before it goes live.
      types: [...activePlaybooks(deps.db).filter((p) => p.category !== category), tested],
    });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('turn timeout')), turnTimeoutMs);
    try {
      const text = await runTurn({
        host,
        history: historyToMessages(req.transcript.map((t) => ({ author: t.role, text: t.text }))),
        known: { name: null, listing_ref: null },
        signal: ac.signal,
        onToolCall: (c) => toolCalls.push(c),
      });
      return {
        transcript: text ? [...req.transcript, { role: 'ai', text }] : req.transcript,
        tool_calls: toolCalls,
        collected: host.state().collected,
        qualified: host.qualified,
        error: text ? null : 'empty reply',
      };
    } catch (err) {
      const e = toTurnError('ai_error', err, ac.signal);
      return { transcript: req.transcript, tool_calls: toolCalls, collected: host.state().collected, qualified: host.qualified, error: `${e.kind}: ${e.message}` };
    } finally {
      clearTimeout(timer);
    }
  }

  return { onLeadMessages, testChat };
}
