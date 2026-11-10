import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLead, listMessages } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { captureLogger, makeDeps, seedLead, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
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
  const sender = createWaSender(d, () => ({ owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+971500000002' }), {
    businessSocket: () => (linked.on ? socket : null),
    sentIds,
    typingMs: [0, 0],
    ...opts,
  });
  return { tmp, deps: d, socket, sentIds, sender, linked };
}

let c: Ctx;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  c.sender.stop();
  c.tmp.cleanup();
  vi.useRealTimers();
});

describe('sendToLead', () => {
  it('sends, stores the message with the sent id and remembers the id for the echo', async () => {
    c = await setup();
    const lead = seedLead(c.tmp.db, { phone: '+971551000001' });
    const res = await c.sender.sendToLead(lead.id, 'Hello there', 'ai');
    expect(res.ok).toBe(true);
    expect(c.socket.sent).toHaveLength(1);
    expect(c.socket.sent[0]).toMatchObject({ phone: '+971551000001', text: 'Hello there' });
    const [m] = listMessages(c.tmp.db, lead.id);
    expect(m).toMatchObject({ direction: 'out', author: 'ai', text: 'Hello there', wa_message_id: c.socket.sent[0]!.id });
    expect(c.sentIds.has(c.socket.sent[0]!.id)).toBe(true);
  });

  it('never sends to a demo lead, nor asks WhatsApp about its number', async () => {
    c = await setup();
    const lead = seedLead(c.tmp.db, { phone: '+971551000009', demo: true });
    const asked = vi.spyOn(c.socket, 'isOnWhatsApp');
    expect(await c.sender.sendToLead(lead.id, 'Hello', 'admin')).toEqual({ ok: false, error: 'send_failed' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.socket.sent).toHaveLength(0);
    expect(asked).not.toHaveBeenCalled();
    expect(listMessages(c.tmp.db, lead.id)).toHaveLength(0);
  });

  it('checks isOnWhatsApp before the first message only', async () => {
    c = await setup({ minChatGapMs: 0 });
    const lead = seedLead(c.tmp.db, { phone: '+971551000001' });
    await c.sender.sendToLead(lead.id, 'one', 'ai');
    await c.sender.sendToLead(lead.id, 'two', 'ai');
    expect(c.socket.onWaChecks).toEqual(['+971551000001']);
    expect(c.socket.sent).toHaveLength(2);
  });

  it('first send to a number not on WhatsApp sets attention and sends nothing', async () => {
    c = await setup();
    const lead = seedLead(c.tmp.db, { phone: '+971551000002' });
    c.socket.notOnWhatsApp.add('+971551000002');
    const res = await c.sender.sendToLead(lead.id, 'Hello', 'ai');
    expect(res).toEqual({ ok: false, error: 'not_on_whatsapp' });
    expect(c.socket.sent).toEqual([]);
    expect(c.socket.typing).toEqual([]);
    expect(listMessages(c.tmp.db, lead.id)).toEqual([]);
    expect(getLead(c.tmp.db, lead.id)!.attention_reason).toMatch(/^not_on_whatsapp/);
  });

  it('reports not_linked without touching anything when the business socket is down', async () => {
    c = await setup();
    c.linked.on = false;
    const lead = seedLead(c.tmp.db);
    expect(await c.sender.sendToLead(lead.id, 'x', 'ai')).toEqual({ ok: false, error: 'not_linked' });
    expect(listMessages(c.tmp.db, lead.id)).toEqual([]);
  });

  it('reports send_failed for an unknown lead, and stores nothing when the socket throws', async () => {
    c = await setup();
    expect(await c.sender.sendToLead(9999, 'x', 'ai')).toEqual({ ok: false, error: 'send_failed' });
    const lead = seedLead(c.tmp.db);
    vi.spyOn(c.socket, 'sendText').mockRejectedValueOnce(new Error('socket closed'));
    expect(await c.sender.sendToLead(lead.id, 'x', 'ai')).toEqual({ ok: false, error: 'send_failed' });
    expect(listMessages(c.tmp.db, lead.id)).toEqual([]);
  });

  it('keeps the id of a send that failed: WhatsApp may have taken it, and its echo is ours', async () => {
    c = await setup();
    const lead = seedLead(c.tmp.db);
    let seen = '';
    vi.spyOn(c.socket, 'sendText').mockImplementationOnce(async (_p, _t, id) => {
      seen = id;
      expect(c.sentIds.has(id)).toBe(true); // registered before the send: the echo can beat the resolve
      throw new Error('nope');
    });
    await c.sender.sendToLead(lead.id, 'x', 'ai');
    expect(c.sentIds.has(seen)).toBe(true);
  });
});

describe('typing', () => {
  it('shows typing 1 s before the send at the low end of the range and 3 s at the high end', async () => {
    for (const [random, expected] of [[0, 1_000], [1, 3_000]] as const) {
      c = await setup({ typingMs: [1_000, 3_000], random: () => random });
      const lead = seedLead(c.tmp.db);
      const p = c.sender.sendToLead(lead.id, 'hi', 'ai');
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
    const lead = seedLead(c.tmp.db);
    const p = c.sender.sendToLead(lead.id, 'hi', 'ai');
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(c.socket.sent[0]!.at - c.socket.typing[0]!.at).toBe(2_000);
  });
});

describe('rate limits', () => {
  it('the 21st message within a minute waits for the window, and is not dropped', async () => {
    c = await setup();
    const results: Promise<unknown>[] = [];
    for (let i = 0; i < 21; i += 1) {
      const lead = seedLead(c.tmp.db, { phone: `+97155200${String(1000 + i)}` });
      results.push(c.sender.sendToLead(lead.id, `m${i}`, 'ai'));
    }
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

  it('sendToNumber counts against the same global limit', async () => {
    c = await setup();
    for (let i = 0; i < 20; i += 1) void c.sender.sendToNumber(`+97155300${String(1000 + i)}`, 'pin');
    const extra = c.sender.sendToLead(seedLead(c.tmp.db).id, 'late', 'ai');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(c.socket.sent).toHaveLength(20);
    await vi.advanceTimersByTimeAsync(1);
    expect(await extra).toMatchObject({ ok: true });
  });

  it('keeps at least 3 s between two messages to the same chat', async () => {
    c = await setup();
    const lead = seedLead(c.tmp.db);
    void c.sender.sendToLead(lead.id, 'one', 'ai');
    void c.sender.sendToLead(lead.id, 'two', 'ai');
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
    void c.sender.sendToLead(seedLead(c.tmp.db).id, 'a', 'ai');
    void c.sender.sendToLead(seedLead(c.tmp.db).id, 'b', 'ai');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.socket.sent).toHaveLength(2);
  });

  it('refuses with rate_limited when the queue is full instead of growing for ever', async () => {
    c = await setup({ maxQueue: 2, maxPerMinute: 1 });
    const a = c.sender.sendToNumber('+971553000001', 'a');
    const b = c.sender.sendToNumber('+971553000002', 'b');
    const third = await c.sender.sendToNumber('+971553000003', 'c');
    expect(third).toEqual({ ok: false, error: 'rate_limited' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await a).toMatchObject({ ok: true });
    expect(await b).toMatchObject({ ok: true });
  });
});

describe('sendToNumber', () => {
  it('sends without storing anything', async () => {
    c = await setup();
    // A lead with this very number exists: the text must still not be stored on it.
    const lead = seedLead(c.tmp.db, { phone: '+16025550142' });
    const res = await c.sender.sendToNumber('(602) 555-0142', 'Your PIN is 1234');
    expect(res.ok).toBe(true);
    expect(c.socket.sent[0]).toMatchObject({ phone: '+16025550142', text: 'Your PIN is 1234' });
    expect(c.tmp.db.prepare('SELECT COUNT(*) FROM messages').pluck().get()).toBe(0);
    expect(listMessages(c.tmp.db, lead.id)).toEqual([]);
    expect(c.sentIds.has((res as { wa_message_id: string }).wa_message_id)).toBe(true);
  });

  it('never logs the text, on success or failure', async () => {
    const cap = captureLogger();
    c = await setup({}, { log: cap.log });
    await c.sender.sendToNumber('+971501234567', 'PIN-8271-secret');
    vi.spyOn(c.socket, 'sendText').mockRejectedValueOnce(new Error('failed sending PIN-8271-secret'));
    await c.sender.sendToNumber('+971501234568', 'PIN-8271-secret');
    expect(cap.text()).toContain('send failed'); // the failure is logged...
    expect(cap.text()).not.toContain('8271'); // ...without the text or the error message
    expect(cap.text()).not.toContain('971501234567');
  });

  it('rejects numbers it cannot normalise and reports not_linked when down', async () => {
    c = await setup();
    expect(await c.sender.sendToNumber('not a number', 'x')).toEqual({ ok: false, error: 'send_failed' });
    c.linked.on = false;
    expect(await c.sender.sendToNumber('+971501234567', 'x')).toEqual({ ok: false, error: 'not_linked' });
  });
});
