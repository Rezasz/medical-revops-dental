import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import {
  abortInbound,
  drainInbound,
  handleInbound,
  INBOUND_HANDLER_DEADLINE_MS,
  INBOUND_SHUTDOWN_WAIT_MS,
  inboundIdle,
  type InboundHandler,
} from './inbound.js';
import type { NormalizedInbound } from './types.js';

let tmp: TmpDb | undefined;
// Settles every handler a test left hanging, so the next test starts idle.
const releases: (() => void)[] = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await inboundIdle();
  tmp?.cleanup();
  tmp = undefined;
});

function setup(log = captureLogger()): { deps: TestDeps; log: ReturnType<typeof captureLogger> } {
  const made = makeDeps({ log: log.log });
  tmp = made.tmp;
  return { deps: made.deps, log };
}

// Fictional patients and invented numbers.
const PRACTICE = '+16025550100';
function sms(from: string, id: string, body = 'Hola, can I move my cleaning?'): NormalizedInbound {
  return { channel: 'sms', from, to: PRACTICE, body, subject: null, media: [], provider_message_id: id, received_at: '2026-11-10T17:00:00.000Z' };
}

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const messageCount = (deps: TestDeps): number => deps.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get() as number;

describe('inbound handlers', () => {
  it('handlers run in order, once per new message, never for a duplicate', async () => {
    const { deps } = setup();
    const ran: string[] = [];
    const handlers: InboundHandler[] = [
      { name: 'first', run: async (_d, inbound, result) => void ran.push(`first:${inbound.provider_message_id}:${result.message?.id ?? 'none'}`) },
      { name: 'second', run: async (_d, inbound) => void ran.push(`second:${inbound.provider_message_id}`) },
    ];
    const one = handleInbound(deps, sms('+16025550142', 'sms_a'), handlers);
    expect(one).toMatchObject({ created: true, duplicate: false });
    const again = handleInbound(deps, sms('+16025550142', 'sms_a'), handlers);
    expect(again).toMatchObject({ duplicate: true, message: null });
    const two = handleInbound(deps, sms('+16025550142', 'sms_b'), handlers);
    expect(two).toMatchObject({ created: false, duplicate: false });
    await inboundIdle();
    expect(ran).toEqual([`first:sms_a:${one.message?.id}`, 'second:sms_a', `first:sms_b:${two.message?.id}`, 'second:sms_b']);
    expect(messageCount(deps)).toBe(2);
  });

  it('a handler that throws is logged by name and class, and the next still runs', async () => {
    const { deps, log } = setup();
    const ran: string[] = [];
    const handlers: InboundHandler[] = [
      {
        name: 'breaks',
        run: async () => {
          // The message quotes the patient, as a careless handler's error might.
          throw new TypeError('patient wrote Hola, can I move my cleaning? from +16025550142');
        },
      },
      { name: 'after', run: async () => void ran.push('after') },
    ];
    const result = handleInbound(deps, sms('+16025550142', 'sms_c'), handlers);
    await inboundIdle();
    expect(ran).toEqual(['after']);
    const line = log.lines().find((l) => l.handler === 'breaks');
    expect(line).toMatchObject({ handler: 'breaks', err_class: 'TypeError', conversation_id: result.conversation.id, message_id: result.message?.id });
    // The class only: never the error's message, the text or the number.
    expect(log.text()).not.toContain('Hola');
    expect(log.text()).not.toContain('5550142');
  });

  it("a handler that returns 'stop' ends the chain for that message", async () => {
    const { deps } = setup();
    const ran: string[] = [];
    const handlers: InboundHandler[] = [
      { name: 'stops', run: async (_d, inbound) => (ran.push(`stops:${inbound.provider_message_id}`), 'stop') },
      { name: 'never', run: async (_d, inbound) => void ran.push(`never:${inbound.provider_message_id}`) },
    ];
    handleInbound(deps, sms('+16025550142', 'sms_d'), handlers);
    handleInbound(deps, sms('+16025550142', 'sms_e'), handlers);
    await inboundIdle();
    // Only that message's chain ends: the next message starts from the first handler again.
    expect(ran).toEqual(['stops:sms_d', 'stops:sms_e']);
  });

  it("one conversation's messages are handled in arrival order", async () => {
    const { deps } = setup();
    const ran: string[] = [];
    const slow = deferred();
    const handlers: InboundHandler[] = [
      {
        name: 'records',
        run: async (_d, inbound) => {
          ran.push(`start:${inbound.provider_message_id}`);
          if (inbound.provider_message_id === 'sms_1') await slow.promise;
          ran.push(`end:${inbound.provider_message_id}`);
        },
      },
    ];
    // handleInbound answers at once (the webhook does not wait for the handlers).
    handleInbound(deps, sms('+16025550142', 'sms_1'), handlers);
    handleInbound(deps, sms('+16025550142', 'sms_2'), handlers);
    // Another conversation is not held up by the first one's slow handler.
    handleInbound(deps, sms('+14805550143', 'sms_3'), handlers);
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual(['start:sms_1', 'start:sms_3', 'end:sms_3']);
    slow.resolve();
    await inboundIdle();
    expect(ran).toEqual(['start:sms_1', 'start:sms_3', 'end:sms_3', 'end:sms_1', 'start:sms_2', 'end:sms_2']);
  });

  it('a handler gets 120 s, and shutdown waits 10 s for the handlers', () => {
    // Above FD-30's 60-s turn budget; the tests below lower both through the test-only limits.
    expect(INBOUND_HANDLER_DEADLINE_MS).toBe(120_000);
    expect(INBOUND_SHUTDOWN_WAIT_MS).toBe(10_000);
  });

  it('a handler past its deadline is aborted and logged by name, the chain and the conversation go on, and its late result is ignored', async () => {
    const { deps, log } = setup();
    const ran: string[] = [];
    const hung = deferred();
    releases.push(hung.resolve);
    let given: AbortSignal | undefined;
    const handlers: InboundHandler[] = [
      {
        name: 'hangs',
        run: async (_d, inbound, _r, signal) => {
          if (inbound.provider_message_id !== 'sms_h1') return;
          given = signal;
          // Ignores its signal, then answers long after its deadline.
          await hung.promise;
          return 'stop';
        },
      },
      { name: 'after', run: async (_d, inbound) => void ran.push(inbound.provider_message_id) },
    ];
    const limits = { handlerDeadlineMs: 50 };
    const one = handleInbound(deps, sms('+16025550142', 'sms_h1'), handlers, limits);
    handleInbound(deps, sms('+16025550142', 'sms_h2'), handlers, limits);
    expect(await inboundIdle(2000)).toBe(true);
    expect(given?.aborted).toBe(true);
    // The next handler ran for the message, and the conversation's next message was handled.
    expect(ran).toEqual(['sms_h1', 'sms_h2']);
    expect(log.lines().find((l) => l.handler === 'hangs')).toMatchObject({
      msg: 'handler_timeout',
      conversation_id: one.conversation.id,
      message_id: one.message?.id,
    });

    // The late 'stop' changes nothing and logs nothing.
    const before = log.lines().length;
    hung.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual(['sms_h1', 'sms_h2']);
    expect(log.lines()).toHaveLength(before);
  });

  it('inboundIdle gives up at its timeout, and abortInbound aborts the running handlers', async () => {
    const { deps, log } = setup();
    const ran: string[] = [];
    const hung = deferred();
    releases.push(hung.resolve);
    let given: AbortSignal | undefined;
    const handlers: InboundHandler[] = [
      {
        name: 'hangs',
        run: async (_d, inbound, _r, signal) => {
          ran.push(inbound.provider_message_id);
          given = signal;
          await hung.promise;
        },
      },
    ];
    // The production deadline: nothing times out during this test.
    handleInbound(deps, sms('+16025550142', 'sms_i1'), handlers);
    handleInbound(deps, sms('+16025550142', 'sms_i2'), handlers);
    const started = Date.now();
    expect(await inboundIdle(50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(given?.aborted).toBe(false);

    abortInbound();
    expect(given?.aborted).toBe(true);
    expect(await inboundIdle(1000)).toBe(true);
    // Nothing starts once aborted: the queued message's handlers never ran.
    expect(ran).toEqual(['sms_i1']);
    expect(log.lines().find((l) => l.handler === 'hangs')).toMatchObject({ msg: 'handler_aborted' });
  });

  it('shutdown waits at most its limit for the handlers, then aborts them and logs inbound_idle_timeout', async () => {
    const { deps, log } = setup();
    // Nothing running: shutdown goes on at once, with no log line.
    expect(await drainInbound(deps.log, { shutdownWaitMs: 50 })).toBe(true);
    expect(log.lines().some((l) => l.msg === 'inbound_idle_timeout')).toBe(false);

    const hung = deferred();
    releases.push(hung.resolve);
    let given: AbortSignal | undefined;
    handleInbound(deps, sms('+16025550142', 'sms_s1'), [
      {
        name: 'hangs',
        run: async (_d, _i, _r, signal) => {
          given = signal;
          await hung.promise;
        },
      },
    ]);
    const started = Date.now();
    expect(await drainInbound(deps.log, { shutdownWaitMs: 50 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(given?.aborted).toBe(true);
    expect(log.lines().find((l) => l.msg === 'inbound_idle_timeout')).toMatchObject({ running: 1 });
  });
});
