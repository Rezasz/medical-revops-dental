// The assistant trigger (spec §6.3, Review Focus 1), shared by every channel: the last inbound handler hands it each
// new message, and it runs one assistant turn per conversation once the patient has been quiet for a moment, so two or
// three messages in a row get one answer. One turn per conversation at a time; a message during a turn makes exactly
// one more turn after it; conversations run in parallel. The runner is FD-30's engine, called in every assistant state
// (its E1): switched off it only records an opt-out, paused it also lets a reply responder answer. Logs carry the
// conversation id and an error class only.

import type { InboundHandler } from '../channels/inbound.js';
import type { ConversationRow, TurnResult } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import type { InboundResult } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import type { TurnSubject } from './engine.js';

export interface AssistantRunner {
  /** One turn over the conversation's thread. The signal aborts on trigger.stop(). FD-30 implements it. */
  onConversation(conversationId: number, signal: AbortSignal): Promise<void>;
}

/** deps.assistant: the turn, and FD-30's dry run on a subject the caller holds (FD-34's Playground, FD-42's suites). */
export interface AssistantService extends AssistantRunner {
  runDry(subject: TurnSubject, o: { signal: AbortSignal }): Promise<TurnResult>;
}

/** A turn that does nothing (tests, and the stub app): its dry run answers `skipped` with no steps. */
export const noopAssistant: AssistantService = {
  async onConversation() {},
  async runDry() {
    return { turn_id: 0, outcome: 'skipped', reply: null, steps: [], tokens_in: null, tokens_out: null, latency_ms: 0 };
  },
};

export interface AssistantTrigger {
  onInbound(result: InboundResult): void;
  /** Cancels the waiting turns and aborts the running ones; nothing starts after it. */
  stop(): void;
  /** Settles once no turn is waiting or running. */
  idle(): Promise<void>;
}

/** The quiet period after a conversation's last message before its turn starts. */
export const ASSISTANT_DEBOUNCE_MS = 6_000;

/** One conversation's state: its quiet-period timer, its running turn, and whether another turn is owed after it. */
interface Slot {
  timer: ReturnType<typeof setTimeout> | null;
  running: AbortController | null;
  again: boolean;
}

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

/** The quiet period by channel: none on a call (FD-64), where the caller is on the line waiting. */
/** FD-67: a visitor waits in the website's chat panel, so a webchat turn starts after a short quiet period. */
export const WEBCHAT_DEBOUNCE_MS = 1_500;
const defaultDebounce = (c: ConversationRow): number => (c.channel === 'voice' ? 0 : c.channel === 'webchat' ? WEBCHAT_DEBOUNCE_MS : ASSISTANT_DEBOUNCE_MS);

export function createAssistantTrigger(deps: AppDeps, opts: { debounceMs?: number | ((c: ConversationRow) => number) } = {}): AssistantTrigger {
  const given = opts.debounceMs;
  const debounceOf = typeof given === 'number' ? () => given : (given ?? defaultDebounce);
  const slots = new Map<number, Slot>();
  const waiters: (() => void)[] = [];
  let stopped = false;

  /** A slot with no timer, no turn and no turn owed is gone; idle() waits for the last one. */
  function release(id: number, slot: Slot): void {
    if (slot.timer || slot.running || slot.again) return;
    if (slots.get(id) === slot) slots.delete(id);
    if (slots.size === 0) for (const wake of waiters.splice(0)) wake();
  }

  /** Still a patient conversation. Paused or off, it still gets its turn: the engine decides what runs (FD-30 E1). */
  function stillPatient(id: number): boolean {
    const c = getConversation(deps.db, id);
    return c !== null && c.kind === 'patient';
  }

  async function run(id: number, slot: Slot): Promise<void> {
    const turn = new AbortController();
    slot.running = turn;
    try {
      // Read at call time: FD-30 sets its runner on deps.
      if (stillPatient(id)) await deps.assistant.onConversation(id, turn.signal);
    } catch (err) {
      // The id and the class only: an error from a turn may quote the patient.
      deps.log.error({ conversation_id: id, err_class: classOf(err) }, 'assistant turn failed');
    } finally {
      slot.running = null;
    }
    if (!stopped && slot.again) {
      slot.again = false;
      void run(id, slot);
      return;
    }
    release(id, slot);
  }

  function fire(id: number, slot: Slot): void {
    slot.timer = null;
    if (stopped) return release(id, slot);
    // One turn per conversation at a time: messages that arrived during the turn get exactly one more after it.
    if (slot.running) {
      slot.again = true;
      return;
    }
    void run(id, slot);
  }

  return {
    onInbound(result) {
      if (stopped || result.duplicate || result.message === null) return;
      const c = result.conversation;
      if (c.kind !== 'patient') return;
      let slot = slots.get(c.id);
      if (!slot) slots.set(c.id, (slot = { timer: null, running: null, again: false }));
      // The quiet period starts again with every message.
      if (slot.timer) clearTimeout(slot.timer);
      const s = slot;
      s.timer = setTimeout(() => fire(c.id, s), debounceOf(c));
      s.timer.unref?.();
    },

    stop() {
      stopped = true;
      for (const [id, slot] of slots) {
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = null;
        slot.again = false;
        slot.running?.abort();
        release(id, slot);
      }
    },

    async idle() {
      while (slots.size > 0) await new Promise<void>((resolve) => waiters.push(resolve));
    },
  };
}

/** The last inbound handler: hands the message to the app's trigger, which answers at once. */
export const assistantTriggerHandler: InboundHandler = {
  name: 'assistant',
  async run(deps, _inbound, result) {
    deps.assistantTrigger.onInbound(result);
  },
};
