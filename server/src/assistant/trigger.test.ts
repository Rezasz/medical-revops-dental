import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogger, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { openOperationsItem, recordInbound, updateConversation } from '../conversations/core.js';
import type { InboundResult } from '../conversations/types.js';
import { ASSISTANT_DEBOUNCE_MS, createAssistantTrigger, noopAssistant, type AssistantService, type AssistantTrigger } from './trigger.js';

// Invented numbers; the thread holds fictional messages only.
const PHONE_A = '+16025550142';
const PHONE_B = '+14805550143';
const QUIET = 6_000;

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** A runner that records each turn's start and end, and waits on `gate` when one is set for the conversation. */
interface Recorder extends AssistantService {
  starts: number[];
  ends: number[];
  signals: AbortSignal[];
  gates: Map<number, () => Promise<void>>;
  fail: Set<number>;
}

function recorder(): Recorder {
  const r: Recorder = {
    starts: [],
    ends: [],
    signals: [],
    gates: new Map(),
    fail: new Set(),
    async onConversation(id, signal) {
      r.starts.push(id);
      r.signals.push(signal);
      try {
        const gate = r.gates.get(id);
        if (gate) await gate();
        // The kind of message an error could carry: it must never reach a log.
        if (r.fail.has(id)) throw new Error('Wren Halloway asked about a crown');
      } finally {
        r.ends.push(id);
      }
    },
    runDry: noopAssistant.runDry,
  };
  return r;
}

let tmp: TmpDb | undefined;
let trigger: AssistantTrigger | undefined;
let seq = 0;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  // No test leaves a trigger with a timer or a turn behind it.
  trigger?.stop();
  trigger = undefined;
  vi.useRealTimers();
  tmp?.cleanup();
  tmp = undefined;
});

function setup(log = captureLogger()): { deps: TestDeps; runner: Recorder; trigger: AssistantTrigger; log: ReturnType<typeof captureLogger> } {
  const runner = recorder();
  const made = makeDeps({ assistant: runner, log: log.log });
  tmp = made.tmp;
  trigger = createAssistantTrigger(made.deps, { debounceMs: QUIET });
  return { deps: made.deps, runner, trigger, log };
}

/** The patient writes; the result is what the inbound chain hands the trigger. */
function writes(deps: TestDeps, phone: string, body = 'Can I move my cleaning to Friday?', providerId?: string): InboundResult {
  seq += 1;
  return recordInbound(deps.db, { channel: 'whatsapp', address: phone, body, provider_message_id: providerId ?? `wa_${seq}` });
}

describe('the assistant trigger', () => {
  it('three messages in a row make one turn after the quiet period', async () => {
    const s = setup();
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'Hi'));
    await vi.advanceTimersByTimeAsync(2_000);
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'I need to move my cleaning'));
    await vi.advanceTimersByTimeAsync(2_000);
    const last = writes(s.deps, PHONE_A, 'Friday if you can');
    s.trigger.onInbound(last);
    // The quiet period counts from the last message.
    await vi.advanceTimersByTimeAsync(QUIET - 1);
    expect(s.runner.starts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.runner.starts).toEqual([last.conversation.id]);
    await vi.advanceTimersByTimeAsync(60_000);
    await s.trigger.idle();
    expect(s.runner.starts).toEqual([last.conversation.id]);
  });

  it('a message during a turn makes exactly one more turn after it', async () => {
    const s = setup();
    const first = writes(s.deps, PHONE_A);
    const id = first.conversation.id;
    const turn = deferred();
    s.runner.gates.set(id, () => turn.promise);
    s.trigger.onInbound(first);
    await vi.advanceTimersByTimeAsync(QUIET);
    expect(s.runner.starts).toEqual([id]);

    // Two more messages while the turn runs, and their quiet period ends before it does.
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'Also, is Dr. Pell in on Friday?'));
    await vi.advanceTimersByTimeAsync(1_000);
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'Thanks'));
    await vi.advanceTimersByTimeAsync(QUIET * 3);
    // Never two turns of one conversation at once.
    expect(s.runner.starts).toEqual([id]);

    s.runner.gates.delete(id);
    turn.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await s.trigger.idle();
    expect(s.runner.starts).toEqual([id, id]);
    expect(s.runner.ends).toEqual([id, id]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.runner.starts).toEqual([id, id]);
  });

  it('two conversations run at the same time', async () => {
    const s = setup();
    const a = writes(s.deps, PHONE_A);
    const b = writes(s.deps, PHONE_B);
    const turnA = deferred();
    const turnB = deferred();
    s.runner.gates.set(a.conversation.id, () => turnA.promise);
    s.runner.gates.set(b.conversation.id, () => turnB.promise);
    s.trigger.onInbound(a);
    s.trigger.onInbound(b);
    await vi.advanceTimersByTimeAsync(QUIET);
    // Both turns are running and neither has ended: one conversation's turn never waits for another's.
    expect(s.runner.starts.sort()).toEqual([a.conversation.id, b.conversation.id].sort());
    expect(s.runner.ends).toEqual([]);
    turnB.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.runner.ends).toEqual([b.conversation.id]);
    turnA.resolve();
    await s.trigger.idle();
    expect(s.runner.ends).toEqual([b.conversation.id, a.conversation.id]);
  });

  // FD-30 E1: the runner is called in every assistant state. While off it only checks for an opt-out; while paused it
  // checks for one and lets the reply responders answer (the engine's rule 1).
  it('a paused or off assistant still gets its turn; an operations item or a duplicate makes none', async () => {
    const s = setup();
    const staff = { kind: 'system' } as const;

    const off = writes(s.deps, PHONE_A);
    updateConversation(s.deps.db, off.conversation.id, { assistant: 'off' }, staff);
    s.trigger.onInbound(writes(s.deps, PHONE_A));

    const paused = writes(s.deps, PHONE_B);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    updateConversation(s.deps.db, paused.conversation.id, { assistant: 'paused', assistant_paused_until: until }, staff);
    s.trigger.onInbound(writes(s.deps, PHONE_B));

    const item = openOperationsItem(s.deps.db, { ops_type: 'exception', title: 'Callback', payload: {} }, staff).conversation;
    s.trigger.onInbound({ conversation: item, message: null, created: true, reopened: false, duplicate: false });

    const fresh = writes(s.deps, '+16235550144', 'Hello', 'wa_dup');
    const duplicate = writes(s.deps, '+16235550144', 'Hello', 'wa_dup');
    expect(duplicate.duplicate).toBe(true);
    s.trigger.onInbound(duplicate);

    await vi.advanceTimersByTimeAsync(QUIET * 2);
    await s.trigger.idle();
    expect(s.runner.starts.sort((a, b) => a - b)).toEqual([off.conversation.id, paused.conversation.id]);

    // Paused during the quiet period (the business phone took over): the turn still starts, and the engine decides.
    s.trigger.onInbound(writes(s.deps, '+16235550144', 'One more thing'));
    await vi.advanceTimersByTimeAsync(QUIET / 2);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    updateConversation(s.deps.db, fresh.conversation.id, { assistant: 'paused', assistant_paused_until: later }, { kind: 'business_phone' });
    await vi.advanceTimersByTimeAsync(QUIET);
    await s.trigger.idle();
    expect(s.runner.starts.at(-1)).toBe(fresh.conversation.id);
    expect(s.runner.starts).toHaveLength(3);
  });

  it('a failing turn is logged by id and the next message still runs', async () => {
    const s = setup();
    const first = writes(s.deps, PHONE_A);
    const id = first.conversation.id;
    s.runner.fail.add(id);
    s.trigger.onInbound(first);
    await vi.advanceTimersByTimeAsync(QUIET);
    await s.trigger.idle();
    expect(s.runner.starts).toEqual([id]);
    const line = s.log.lines().find((l) => l.msg === 'assistant turn failed');
    expect(line).toMatchObject({ conversation_id: id, err_class: 'Error' });
    expect(s.log.text()).not.toContain('Wren');
    expect(s.log.text()).not.toContain('crown');
    expect(s.log.text()).not.toContain('5550142');

    s.runner.fail.delete(id);
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'Hello?'));
    await vi.advanceTimersByTimeAsync(QUIET);
    await s.trigger.idle();
    expect(s.runner.starts).toEqual([id, id]);
    expect(s.runner.ends).toEqual([id, id]);
  });

  it('stop cancels pending turns and aborts running ones', async () => {
    const s = setup();
    const a = writes(s.deps, PHONE_A);
    const turnA = deferred();
    s.runner.gates.set(a.conversation.id, () => turnA.promise);
    s.trigger.onInbound(a);
    await vi.advanceTimersByTimeAsync(QUIET);
    expect(s.runner.starts).toEqual([a.conversation.id]);
    const running = s.runner.signals[0] as AbortSignal;
    expect(running.aborted).toBe(false);

    // B is waiting for its quiet period, and A has a turn queued behind its running one.
    s.trigger.onInbound(writes(s.deps, PHONE_B));
    s.trigger.onInbound(writes(s.deps, PHONE_A, 'Still there?'));
    await vi.advanceTimersByTimeAsync(QUIET - 1_000);

    s.trigger.stop();
    expect(running.aborted).toBe(true);
    turnA.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    // Nothing starts after stop, not the waiting turn, not the queued one, not a new message's.
    s.trigger.onInbound(writes(s.deps, PHONE_B, 'Hello?'));
    await vi.advanceTimersByTimeAsync(60_000);
    await s.trigger.idle();
    expect(s.runner.starts).toEqual([a.conversation.id]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// FD-64 (decision 7): a caller is on the line, so a voice conversation's turn starts at once; every other channel keeps
// its quiet period. A number or a function given by the caller still decides.
describe('the assistant trigger on a call', () => {
  it("a voice conversation's turn starts at once by default; a text still waits its quiet period", async () => {
    const runner = recorder();
    const made = makeDeps({ assistant: runner });
    tmp = made.tmp;
    trigger = createAssistantTrigger(made.deps);
    seq += 1;
    const call = recordInbound(made.deps.db, { channel: 'voice', address: PHONE_A, body: 'Hi, I need to book a cleaning.', provider_message_id: `turn_${seq}` });
    trigger.onInbound(call);
    await vi.advanceTimersByTimeAsync(0);
    expect(runner.starts).toEqual([call.conversation.id]);
    const text = writes(made.deps, PHONE_B, 'Hi');
    trigger.onInbound(text);
    await vi.advanceTimersByTimeAsync(ASSISTANT_DEBOUNCE_MS - 1);
    expect(runner.starts).toEqual([call.conversation.id]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runner.starts).toEqual([call.conversation.id, text.conversation.id]);
    await trigger.idle();

    // A function decides per conversation.
    trigger.stop();
    const picked = recorder();
    const second = makeDeps({ assistant: picked });
    const t2 = createAssistantTrigger(second.deps, { debounceMs: (c) => (c.channel === 'whatsapp' ? 0 : 60_000) });
    t2.onInbound(writes(second.deps, PHONE_A, 'Hi'));
    await vi.advanceTimersByTimeAsync(0);
    expect(picked.starts).toHaveLength(1);
    t2.stop();
    second.tmp.cleanup();
  });

  // FD-67: a visitor on the website is waiting in the chat panel; a short quiet period still joins a quick second line.
  it("a webchat conversation's turn waits 1.5 s by default", async () => {
    const runner = recorder();
    const made = makeDeps({ assistant: runner });
    tmp = made.tmp;
    trigger = createAssistantTrigger(made.deps);
    seq += 1;
    const chat = recordInbound(made.deps.db, { channel: 'webchat', address: 'wc_AAAAAAAAAAAAAAAAAAAAAA', body: 'Do you take new patients?', provider_message_id: `wc:${seq}` });
    trigger.onInbound(chat);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(runner.starts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runner.starts).toEqual([chat.conversation.id]);
    await trigger.idle();
  });
});
