import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INBOUND_SHUTDOWN_WAIT_MS, inboundIdle } from '../channels/inbound.js';
import type { WaInbound } from '../contracts.js';
import { getConversation, listMessages } from '../conversations/core.js';
import type { AppDeps } from '../deps.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { sendThroughGate } from '../gate/gate.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import { captureLogger, makeDeps, testEnv, tmpDb, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { stopForShutdown } from '../services.js';
import { fakeSocketFactory, type FakeSocketFactory } from './fake-socket.js';
import { createWhatsApp, POLITE_TEXT_REQUEST } from './index.js';

// Invented numbers; the threads hold fictional messages only.
const PHONE = '+16025550142';
const PHONE_2 = '+14805550143';

interface Ctx {
  tmp: TmpDb;
  deps: TestDeps;
  cap: CapturedLog;
  fake: FakeSocketFactory;
  wa: ReturnType<typeof createWhatsApp>;
}

async function setup(): Promise<Ctx> {
  const tmp = tmpDb();
  const cap = captureLogger();
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }), log: cap.log }, tmp);
  const fake = fakeSocketFactory();
  const wa = createWhatsApp(deps as AppDeps, { socketFactory: fake.factory, typingMs: [0, 0], minChatGapMs: 0 });
  // LD-10 does this: the real services replace the fakes in the one shared object.
  deps.waSessions = wa.sessions as never;
  deps.waSender = wa.sender as never;
  await wa.sessions.link('business');
  fake.last('business').emit({ type: 'open', number: '+971500000002' });
  return { tmp, deps, cap, fake, wa };
}

const incoming = (o: Partial<WaInbound> = {}): WaInbound => ({
  owner: 'business',
  wa_message_id: `W${Math.random().toString(36).slice(2)}`,
  chat_kind: 'user',
  remote_phone: PHONE,
  from_me: false,
  text: 'hello',
  media_kind: null,
  timestamp: new Date().toISOString(),
  ...o,
});

let c: Ctx;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  // Fake time moves past inbound's shutdown bound while it stops: a test that failed with a chat still running would
  // otherwise wait here on a bound these timers never reach, and end on the hook's timeout instead of its assertion.
  const stopped = c.wa.sessions.stopAll();
  await vi.advanceTimersByTimeAsync(INBOUND_SHUTDOWN_WAIT_MS);
  await stopped;
  await inboundIdle();
  c.tmp.cleanup();
  vi.useRealTimers();
});

/** The WhatsApp channel, enabled, and the patient's number on the demo allowlist. */
function channelAndAllowlist(): void {
  const view = createIntegration(c.tmp.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
  setEnabled(c.tmp.db, view.id, true);
  c.deps.channels.reload();
  addToDemoAllowlist(c.tmp.db, { phone: PHONE, label: 'Demo phone' }, null);
}

const thread = (): number => c.tmp.db.prepare("SELECT id FROM conversations WHERE channel = 'whatsapp' AND address = ?").pluck().get(PHONE) as number;

describe('createWhatsApp wiring', () => {
  it('patient message → conversation → a reply through the gate goes out the business socket; its echo is not the business phone', async () => {
    c = await setup();
    channelAndAllowlist();
    c.fake.last('business').emit({ type: 'message', msg: incoming() });
    await vi.advanceTimersByTimeAsync(0);
    await inboundIdle();
    expect(c.deps.assistantTrigger.heard).toHaveLength(1);
    const id = thread();
    const sent = await sendThroughGate(c.deps, { conversationId: id, content: { body: 'Welcome! How can we help?' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(sent.outcome).toBe('sent');
    const sock = c.fake.last('business');
    expect(sock.sent.map((s) => [s.phone, s.text])).toEqual([[PHONE, 'Welcome! How can we help?']]);

    // Baileys echoes our own message back as fromMe, with the id we chose.
    sock.emit({ type: 'message', msg: incoming({ from_me: true, wa_message_id: sock.sent[0]!.id, text: 'Welcome! How can we help?' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(listMessages(c.tmp.db, id).map((m) => m.author_kind)).toEqual(['patient', 'assistant']);
    expect(getConversation(c.tmp.db, id)?.assistant).toBe('on');

    // Someone typing on the business phone is a different id.
    sock.emit({ type: 'message', msg: incoming({ from_me: true, text: 'Hi, front desk here' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(listMessages(c.tmp.db, id).map((m) => m.author_kind)).toEqual(['patient', 'assistant', 'business_phone']);
    expect(getConversation(c.tmp.db, id)?.assistant).toBe('paused');
  });

  it('a voice note it cannot hear makes the text request go out through the gate and the business socket', async () => {
    c = await setup();
    channelAndAllowlist();
    c.fake.last('business').emit({ type: 'message', msg: incoming({ text: null, media_kind: 'audio' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.fake.last('business').sent.map((s) => s.text)).toEqual([POLITE_TEXT_REQUEST]);
    expect(listMessages(c.tmp.db, thread()).map((m) => m.body)).toEqual(['[voice note]', POLITE_TEXT_REQUEST]);
  });

  it('stopAll stops inbound: a message after it is not recorded', async () => {
    c = await setup();
    channelAndAllowlist();
    const sock = c.fake.last('business');
    await c.wa.sessions.stopAll();
    sock.emit({ type: 'message', msg: incoming() });
    // The old socket's events are ignored by the session anyway; a new session's reach inbound, so only inbound's own
    // stop keeps this one out.
    await c.wa.sessions.unlink('business');
    await c.wa.sessions.link('business');
    const next = c.fake.last('business');
    expect(next).not.toBe(sock);
    next.emit({ type: 'open', number: '+971500000002' });
    next.emit({ type: 'message', msg: incoming() });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.tmp.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
  });

  it('shutdown stops WhatsApp inbound before the handlers drain: a message during it is not recorded, and nothing runs after', async () => {
    c = await setup();
    channelAndAllowlist();
    addToDemoAllowlist(c.tmp.db, { phone: PHONE_2, label: 'Demo phone' }, null);
    let hearing = 'idle';
    c.deps.chatModel.transcribe = (_audio, _mime, signal) => {
      hearing = 'running';
      // Like the provider's HTTP call: it ends only when its signal aborts.
      return new Promise<string>((_resolve, reject) =>
        signal?.addEventListener('abort', () => {
          hearing = 'aborted';
          reject(new Error('aborted'));
        }),
      );
    };
    const sock = c.fake.last('business');
    const audio = { seconds: 8, bytes: 16_000, mime: 'audio/ogg; codecs=opus', download: async () => Buffer.from('OggS-voice-bytes') };
    sock.emit({ type: 'message', msg: incoming({ text: null, media_kind: 'audio', audio }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(hearing).toBe('running');

    const done = stopForShutdown(c.deps);
    // A message that arrives while shutdown runs.
    sock.emit({ type: 'message', msg: incoming({ remote_phone: PHONE_2, text: 'Are you open on Friday?' }) });
    await vi.advanceTimersByTimeAsync(10);
    // The voice note was not waited out but aborted. Asserted before awaiting done: without the abort, done waits for
    // the 10 s bound these fake timers never reach, and the test would end on a timeout instead of here.
    expect(hearing).toBe('aborted');
    expect(c.tmp.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
    expect(await done).toBe(true);
    // Done means no WhatsApp work is left: neither message was recorded or reached the handlers.
    expect(c.tmp.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
    expect(c.deps.assistantTrigger.heard).toEqual([]);

    // The database closes, as main.ts does next: nothing reaches it afterwards.
    c.tmp.db.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.cap.lines().filter((l) => (l.level as number) >= 50)).toEqual([]);
    expect(c.deps.assistantTrigger.heard).toEqual([]);
  });

  it('the sender status follows the business session', async () => {
    c = await setup();
    expect(c.wa.sender.status()).toMatchObject({ owner: 'business', status: 'linked', linked_number: '+971500000002' });
    await c.wa.sessions.unlink('business');
    expect(c.wa.sender.status().status).toBe('unlinked');
  });
});
