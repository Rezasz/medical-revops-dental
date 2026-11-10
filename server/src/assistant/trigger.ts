// The assistant trigger (spec §6.3, Review Focus 1), shared by every channel: the last inbound handler hands it each
// new message, and it runs one assistant turn per conversation once the patient has been quiet for a moment, so two or
// three messages in a row get one answer. One turn per conversation at a time; a message during a turn makes exactly
// one more turn after it; conversations run in parallel. The assistant itself is FD-30: until then the runner is a
// no-op. Logs carry the conversation id and an error class only.

import type { InboundHandler } from '../channels/inbound.js';
import { assistantActive, getConversation } from '../conversations/core.js';
import type { InboundResult } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { nowIso } from '../lib/clock.js';

export interface AssistantRunner {
  /** One turn over the conversation's thread. The signal aborts on trigger.stop(). FD-30 implements it. */
  onConversation(conversationId: number, signal: AbortSignal): Promise<void>;
}

/** Until FD-30: a turn that does nothing. */
export const noopAssistant: AssistantRunner = {
  async onConversation() {},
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

export function createAssistantTrigger(deps: AppDeps, opts: { debounceMs?: number } = {}): AssistantTrigger {
  const debounceMs = opts.debounceMs ?? ASSISTANT_DEBOUNCE_MS;
  const slots = new Map<number, Slot>();
  const waiters: (() => void)[] = [];
  let stopped = false;

  /** A slot with no timer, no turn and no turn owed is gone; idle() waits for the last one. */
  function release(id: number, slot: Slot): void {
    if (slot.timer || slot.running || slot.again) return;
    if (slots.get(id) === slot) slots.delete(id);
    if (slots.size === 0) for (const wake of waiters.splice(0)) wake();
  }

  /** The conversation may still be answered: a staff member or the business phone may have paused it meanwhile. */
  function stillActive(id: number): boolean {
    const c = getConversation(deps.db, id);
    return c !== null && c.kind === 'patient' && assistantActive(c, nowIso());
  }

  async function run(id: number, slot: Slot): Promise<void> {
    const turn = new AbortController();
    slot.running = turn;
    try {
      // Read at call time: FD-30 sets its runner on deps.
      if (stillActive(id)) await deps.assistant.onConversation(id, turn.signal);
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
      if (c.kind !== 'patient' || !assistantActive(c, nowIso())) return;
      let slot = slots.get(c.id);
      if (!slot) slots.set(c.id, (slot = { timer: null, running: null, again: false }));
      // The quiet period starts again with every message.
      if (slot.timer) clearTimeout(slot.timer);
      const s = slot;
      s.timer = setTimeout(() => fire(c.id, s), debounceMs);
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
