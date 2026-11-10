import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDeps } from '../deps.js';
import { captureLogger, makeDeps, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import { FakeSocket, fakeSocketFactory } from './fake-socket.js';
import { createSentIds, createWaSender, type InternalSender, type SentIds, type WaSenderOpts } from './sender.js';

interface Ctx {
  tmp: TmpDb;
  deps: AppDeps;
  socket: FakeSocket;
  sentIds: SentIds;
  sender: InternalSender;
  linked: { on: boolean };
}

async function setup(opts: Partial<WaSenderOpts> = {}, deps?: Partial<AppDeps>): Promise<Ctx> {
  const tmp = tmpDb();
  const { deps: d } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }), ...deps }, tmp);
  const fake = fakeSocketFactory();
  const socket = (await fake.factory({ owner: 'business', authDir: `${tmp.dir}/wa-auth/business`, readOnly: false, onEvent: () => {} })) as FakeSocket;
  const sentIds = createSentIds();
  const linked = { on: true };
  const sender = createWaSender(d, () => ({ owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+16025550100' }), {
    businessSocket: () => (linked.on ? socket : null),
    sentIds,
    typingMs: [0, 0],
    ...opts,
  });
  return { tmp, deps: d, socket, sentIds, sender, linked };
}

/** A distinct fictional number per index: +1 602 555-01xx. */
const phone = (i: number): string => `+160255501${String(10 + i).padStart(2, '0')}`;

let c: Ctx;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  c.sender.stop();
  c.tmp.cleanup();
  vi.useRealTimers();
});

describe('failed sends', () => {
  it('reports send_failed when the socket throws', async () => {
    c = await setup();
    vi.spyOn(c.socket, 'sendText').mockRejectedValueOnce(new Error('socket closed'));
    expect(await c.sender.sendToNumber(phone(1), 'x')).toEqual({ ok: false, error: 'send_failed' });
  });

  it('keeps the id of a send that failed: WhatsApp may have taken it, and its echo is ours', async () => {
    c = await setup();
    let seen = '';
    vi.spyOn(c.socket, 'sendText').mockImplementationOnce(async (_p, _t, id) => {
      seen = id;
      expect(c.sentIds.has(id)).toBe(true); // registered before the send: the echo can beat the resolve
      throw new Error('nope');
    });
    await c.sender.sendToNumber(phone(1), 'x');
    expect(c.sentIds.has(seen)).toBe(true);
  });
});

describe('sent ids', () => {
  it('the sent-ids set keeps only its newest ids', async () => {
    c = await setup(); // the file's teardown stops a sender
    const ids = createSentIds(3);
    for (const id of ['3EB0-sent-1', '3EB0-sent-2', '3EB0-sent-3', '3EB0-sent-4']) ids.add(id);
    expect(ids.has('3EB0-sent-1')).toBe(false);
    expect(['3EB0-sent-2', '3EB0-sent-3', '3EB0-sent-4'].map((id) => ids.has(id))).toEqual([true, true, true]);
  });
});

describe('typing', () => {
  it('shows typing 1 s before the send at the low end of the range and 3 s at the high end', async () => {
    for (const [random, expected] of [[0, 1_000], [1, 3_000]] as const) {
      c = await setup({ typingMs: [1_000, 3_000], random: () => random });
      const p = c.sender.sendToNumber(phone(1), 'hi');
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(c.socket.typing).toHaveLength(1);
      expect(c.socket.sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(c.socket.sent[0]!.at - c.socket.typing[0]!.at).toBe(expected);
      c.sender.stop();
      c.tmp.cleanup();
    }
    c = await setup();
  });

  it('defaults to a 1-3 s range', async () => {
    c = await setup({ typingMs: undefined, random: () => 0.5 });
    const p = c.sender.sendToNumber(phone(1), 'hi');
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(c.socket.sent[0]!.at - c.socket.typing[0]!.at).toBe(2_000);
  });
});

describe('rate limits', () => {
  it('the 21st message within a minute waits for the window, and is not dropped', async () => {
    c = await setup();
    const results: Promise<unknown>[] = [];
    for (let i = 0; i < 21; i += 1) results.push(c.sender.sendToNumber(phone(i), `m${i}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(c.socket.sent).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(c.socket.sent).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.socket.sent).toHaveLength(21);
    expect(await Promise.all(results)).toSatisfy((r: { ok: boolean }[]) => r.every((x) => x.ok));
  });

  it('sendToNumber sends to a number the phone library does not know (the admin may use one)', async () => {
    c = await setup();
    expect(await c.sender.sendToNumber('009713669087', 'alert')).toMatchObject({ ok: true });
    expect(c.socket.sent[0]).toMatchObject({ phone: '+9713669087', text: 'alert' });
    expect(await c.sender.sendToNumber('abc', 'alert')).toEqual({ ok: false, error: 'send_failed' });
  });

  it('keeps at least 3 s between two messages to the same chat', async () => {
    c = await setup();
    void c.sender.sendToNumber(phone(1), 'one');
    void c.sender.sendToNumber(phone(1), 'two');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.socket.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(c.socket.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.socket.sent).toHaveLength(2);
    expect(c.socket.sent[1]!.at - c.socket.sent[0]!.at).toBeGreaterThanOrEqual(3_000);
  });

  it('does not delay messages to different chats by the per-chat gap', async () => {
    c = await setup();
    void c.sender.sendToNumber(phone(1), 'a');
    void c.sender.sendToNumber(phone(2), 'b');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.socket.sent).toHaveLength(2);
  });

  it('refuses with rate_limited when the queue is full instead of growing for ever', async () => {
    c = await setup({ maxQueue: 2, maxPerMinute: 1 });
    const a = c.sender.sendToNumber(phone(1), 'a');
    const b = c.sender.sendToNumber(phone(2), 'b');
    const third = await c.sender.sendToNumber(phone(3), 'c');
    expect(third).toEqual({ ok: false, error: 'rate_limited' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await a).toMatchObject({ ok: true });
    expect(await b).toMatchObject({ ok: true });
  });
});

describe('sendToNumber', () => {
  it('sends without storing anything, and remembers the id for the echo', async () => {
    c = await setup();
    const res = await c.sender.sendToNumber('(602) 555-0142', 'Your PIN is 1234');
    expect(res.ok).toBe(true);
    expect(c.socket.sent[0]).toMatchObject({ phone: '+16025550142', text: 'Your PIN is 1234' });
    expect(c.tmp.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
    expect(c.sentIds.has((res as { wa_message_id: string }).wa_message_id)).toBe(true);
  });

  it('never logs the text, on success or failure', async () => {
    const cap = captureLogger();
    c = await setup({}, { log: cap.log });
    await c.sender.sendToNumber(phone(1), 'PIN-8271-secret');
    vi.spyOn(c.socket, 'sendText').mockRejectedValueOnce(new Error('failed sending PIN-8271-secret'));
    await c.sender.sendToNumber(phone(2), 'PIN-8271-secret');
    expect(cap.text()).toContain('send failed'); // the failure is logged...
    expect(cap.text()).not.toContain('8271'); // ...without the text or the error message
    expect(cap.text()).not.toContain('6025550111');
  });

  it('rejects numbers it cannot normalise and reports not_linked when down', async () => {
    c = await setup();
    expect(await c.sender.sendToNumber('not a number', 'x')).toEqual({ ok: false, error: 'send_failed' });
    c.linked.on = false;
    expect(await c.sender.sendToNumber(phone(1), 'x')).toEqual({ ok: false, error: 'not_linked' });
  });
});
