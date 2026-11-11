import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, tmpDb, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { inboundIdle } from '../channels/inbound.js';
import { listDrops } from '../channels/drops.js';
import type { WaAudio, WaInbound } from '../contracts.js';
import { getConversation, listMessages, recordInbound, updateConversation } from '../conversations/core.js';
import { setSetting } from '../db/index.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { sendThroughGate } from '../gate/gate.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import { fakeSocketFactory, type FakeSocket } from './fake-socket.js';
import { createInbound, POLITE_TEXT_REQUEST, type Inbound } from './inbound.js';
import { createSentIds, createWaSender, type SentIds } from './sender.js';
import { createWaSessions } from './sessions.js';

// Invented numbers (+1 602/480/623/520 555-01xx) and fictional messages only.
const BUSINESS = '+16025550100';
const LINKED = '+16025550101';
const PATIENT = '+16025550142';
const PATIENT_2 = '+14805550143';
const STRANGER = '+16235550166';
const STRANGER_DIGITS = '5550166';
const TODAY = '2026-11-10';
const NOW = '2026-11-10T17:00:00.000Z'; // 10:00 in Phoenix, a Tuesday

let n = 0;
function msg(o: Partial<WaInbound> = {}): WaInbound {
  n += 1;
  return {
    owner: 'business',
    wa_message_id: `3EB0${n}`,
    chat_kind: 'user',
    remote_phone: PATIENT,
    from_me: false,
    text: 'Hi, can I move my cleaning to Friday?',
    media_kind: null,
    timestamp: NOW,
    ...o,
  };
}

function voice(over: Partial<WaAudio> = {}): { audio: WaAudio; downloads: number[] } {
  const downloads: number[] = [];
  const audio: WaAudio = {
    seconds: 12,
    bytes: 24_000,
    mime: 'audio/ogg; codecs=opus',
    download: async () => {
      downloads.push(1);
      return Buffer.from('OggS-voice-bytes');
    },
    ...over,
  };
  return { audio, downloads };
}

interface Ctx {
  tmp: TmpDb;
  deps: TestDeps;
  cap: CapturedLog;
  inbound: Inbound;
  sentIds: SentIds;
  socket(): FakeSocket;
  /** transcriptions asked for, by audio */
  heard: string[];
  stop(): Promise<void>;
}

let c: Ctx | undefined;
let restoreClock: (() => void) | undefined;
afterEach(async () => {
  await inboundIdle();
  await c?.stop();
  c?.tmp.cleanup();
  c = undefined;
  restoreClock?.();
});

/** The real business session, sender and inbound over the fake socket, linked, with the fake trigger on deps. */
async function setup(o: { transcribe?: (audio: Buffer) => Promise<string> } = {}): Promise<Ctx> {
  restoreClock = freezeClock(NOW);
  const tmp = tmpDb();
  const cap = captureLogger();
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir, WA_BUSINESS_NUMBER: BUSINESS }), log: cap.log }, tmp);
  const heard: string[] = [];
  deps.chatModel.transcribe = async (audio) => {
    heard.push(audio.toString());
    if (!o.transcribe) throw new Error('no transcript in this test');
    return o.transcribe(audio);
  };
  const fake = fakeSocketFactory();
  const sentIds = createSentIds();
  let inbound: Inbound | null = null;
  const sessions = createWaSessions(deps, { socketFactory: fake.factory, onBusinessMessage: (m) => (inbound as Inbound).handle(m) });
  const sender = createWaSender(deps, () => sessions.status('business'), { businessSocket: () => sessions.businessSocket(), sentIds, typingMs: [0, 0], minChatGapMs: 0 });
  inbound = createInbound(deps, { sentIds, ownNumber: () => sessions.status('business').linked_number });
  deps.waSessions = sessions as never;
  deps.waSender = sender as never;
  await sessions.link('business');
  fake.last('business').emit({ type: 'open', number: LINKED });
  c = {
    tmp,
    deps,
    cap,
    inbound,
    sentIds,
    heard,
    socket: () => fake.last('business'),
    async stop() {
      const settled = inbound?.stop();
      sender.stop();
      await settled;
      await sessions.stopAll();
    },
  };
  return c;
}

const allow = (x: Ctx, phone: string): void => void addToDemoAllowlist(x.deps.db, { phone, label: 'Demo phone' }, null);

/** The WhatsApp channel, enabled; the session is linked by setup. */
function whatsappChannel(x: Ctx): void {
  const view = createIntegration(x.deps.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
  setEnabled(x.deps.db, view.id, true);
  x.deps.channels.reload();
}

const count = (x: Ctx, table: string): number => x.deps.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
const threadOf = (x: Ctx, phone: string) =>
  x.deps.db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'whatsapp' AND address = ?").pluck().get(phone) as number | undefined;
const bodies = (x: Ctx, phone: string): [string, string, string][] =>
  listMessages(x.deps.db, threadOf(x, phone) ?? 0).map((m) => [m.direction, m.author_kind, m.body]);

/** Every row of every table, as text: a dropped number must be in none of them. */
function everyRow(x: Ctx): string {
  const tables = x.deps.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
  return tables.map((t) => JSON.stringify(x.deps.db.prepare(`SELECT * FROM "${t}"`).all())).join('\n');
}

describe('WhatsApp into conversations', () => {
  it("an allowlisted number's message opens a conversation and runs the handlers", async () => {
    const x = await setup();
    allow(x, PATIENT);
    await x.inbound.handle(msg({ wa_message_id: '3EB0OPEN', text: 'Hi, can I move my cleaning to Friday?' }));
    await inboundIdle();

    const id = threadOf(x, PATIENT);
    expect(id).toBeDefined();
    expect(getConversation(x.deps.db, id ?? 0)).toMatchObject({ kind: 'patient', channel: 'whatsapp', address: PATIENT, status: 'open', assistant: 'on' });
    expect(listMessages(x.deps.db, id ?? 0)).toMatchObject([
      { direction: 'in', author_kind: 'patient', body: 'Hi, can I move my cleaning to Friday?', provider_message_id: '3EB0OPEN' },
    ]);
    // The handler chain ran to its end: the assistant trigger heard the new message.
    expect(x.deps.assistantTrigger.heard.map((r) => [r.conversation.id, r.duplicate])).toEqual([[id, false]]);
  });

  it('a WhatsApp STOP opts the number out, confirms on WhatsApp and stops the chain', async () => {
    const x = await setup();
    whatsappChannel(x);
    allow(x, PATIENT);
    await x.inbound.handle(msg({ text: 'STOP' }));
    await inboundIdle();
    // E1: the handler takes STOP/START on WhatsApp too, so "Reply START" works there.
    const thread = bodies(x, PATIENT);
    expect(thread).toEqual([
      ['in', 'patient', 'STOP'],
      ['out', 'system', expect.stringContaining('WhatsApp messages')],
    ]);
    expect(x.deps.db.prepare('SELECT channel, address, pms_pending FROM channel_opt_outs').all()).toEqual([{ channel: 'whatsapp', address: PATIENT, pms_pending: 0 }]);
    expect(x.deps.assistantTrigger.heard).toHaveLength(0);
    expect(x.socket().sent.map((m) => [m.phone, m.text])).toEqual([[PATIENT, thread[1]?.[2]]]);
  });

  it('in fictional mode a number off the allowlist is dropped: nothing stored, sent, downloaded or transcribed, and one drop counted', async () => {
    const x = await setup({ transcribe: async () => 'Please call me back about my crown' });
    whatsappChannel(x);
    allow(x, PATIENT);
    const before = { conversations: count(x, 'conversations'), audit: count(x, 'audit_log') };

    await x.inbound.handle(msg({ remote_phone: STRANGER, text: 'Hi, this is Marlo Quint, can I book?' }));
    await inboundIdle();
    expect(count(x, 'conversations')).toBe(before.conversations);
    expect(count(x, 'conversation_messages')).toBe(0);
    expect(listDrops(x.deps.db, TODAY)).toEqual([{ day: TODAY, channel: 'whatsapp', reason: 'not_allowlisted', count: 1 }]);

    // A voice note, a photo, and a message typed on the business phone to that number: the same.
    const { audio, downloads } = voice();
    await x.inbound.handle(msg({ remote_phone: STRANGER, text: null, media_kind: 'audio', audio }));
    await x.inbound.handle(msg({ remote_phone: STRANGER, text: null, media_kind: 'image' }));
    await x.inbound.handle(msg({ remote_phone: STRANGER, from_me: true, text: 'Who is this?' }));
    await inboundIdle();

    expect(count(x, 'conversations')).toBe(before.conversations);
    expect(count(x, 'conversation_messages')).toBe(0);
    expect(count(x, 'audit_log')).toBe(before.audit);
    expect(count(x, 'send_log')).toBe(0);
    expect(downloads).toEqual([]);
    expect(x.heard).toEqual([]);
    const socket = x.socket();
    expect([socket.sent, socket.typing, socket.onWaChecks, socket.sendAttempts]).toEqual([[], [], [], 0]);
    expect(x.deps.assistantTrigger.heard).toEqual([]);
    expect(listDrops(x.deps.db, TODAY)).toEqual([{ day: TODAY, channel: 'whatsapp', reason: 'not_allowlisted', count: 4 }]);

    // The count is the only trace: the number and the text are in no row and no log line.
    expect(everyRow(x)).not.toContain(STRANGER_DIGITS);
    expect(everyRow(x)).not.toContain('Marlo');
    expect(x.cap.text()).not.toContain(STRANGER_DIGITS);
    expect(x.cap.text()).not.toContain('Marlo');
    expect(x.cap.text()).not.toContain('crown');
  });

  it('a message typed on the business phone is recorded and pauses the assistant, but never opens a conversation', async () => {
    const x = await setup();
    allow(x, PATIENT);
    allow(x, PATIENT_2);
    // No thread with the number yet: nothing is opened for it.
    await x.inbound.handle(msg({ from_me: true, text: 'Hi, this is the front desk at Atlantic Dental' }));
    expect(count(x, 'conversations')).toBe(0);
    expect(count(x, 'conversation_messages')).toBe(0);

    await x.inbound.handle(msg({ text: 'Can I move my cleaning?' }));
    await x.inbound.handle(msg({ from_me: true, wa_message_id: '3EB0DESK', text: 'Sure, Friday at 9 works.' }));
    await inboundIdle();
    const id = threadOf(x, PATIENT) ?? 0;
    expect(listMessages(x.deps.db, id).map((m) => [m.direction, m.author_kind, m.body, m.delivery, m.provider_message_id])).toEqual([
      ['in', 'patient', 'Can I move my cleaning?', null, expect.any(String)],
      ['out', 'business_phone', 'Sure, Friday at 9 works.', 'sent', '3EB0DESK'],
    ]);
    const until = new Date(Date.parse(NOW) + x.deps.env.AI_PAUSE_HOURS * 3_600_000).toISOString();
    expect(getConversation(x.deps.db, id)).toMatchObject({ assistant: 'paused', assistant_paused_until: until });
    // The business phone's message is no patient message: the trigger heard the patient's alone.
    expect(x.deps.assistantTrigger.heard).toHaveLength(1);

    // An assistant someone turned off stays off.
    await x.inbound.handle(msg({ remote_phone: PATIENT_2, text: 'Hello' }));
    const id2 = threadOf(x, PATIENT_2) ?? 0;
    updateConversation(x.deps.db, id2, { assistant: 'off' }, { kind: 'system' });
    await x.inbound.handle(msg({ remote_phone: PATIENT_2, from_me: true, text: 'Hi there' }));
    expect(getConversation(x.deps.db, id2)).toMatchObject({ assistant: 'off', assistant_paused_until: null });
  });

  it("the app's own sends are not recorded twice", async () => {
    const x = await setup();
    whatsappChannel(x);
    allow(x, PATIENT);
    const id = recordInbound(x.deps.db, { channel: 'whatsapp', address: PATIENT, body: 'Can I move my cleaning?', provider_message_id: '3EB0FIRST' }).conversation.id;
    const sent = await sendThroughGate(x.deps, { conversationId: id, content: { body: 'Friday at 9 works.' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(sent.outcome).toBe('sent');
    const out = x.socket().sent[0];
    expect(out?.text).toBe('Friday at 9 works.');

    // Baileys echoes the app's own message back as from_me, with the id the sender chose.
    const echo = msg({ from_me: true, wa_message_id: out?.id ?? '', text: 'Friday at 9 works.' });
    await x.inbound.handle(echo);
    // After a restart the sender no longer remembers the id: the thread does.
    x.sentIds.delete(out?.id ?? '');
    await x.inbound.handle(echo);
    await inboundIdle();
    expect(bodies(x, PATIENT)).toEqual([
      ['in', 'patient', 'Can I move my cleaning?'],
      ['out', 'assistant', 'Friday at 9 works.'],
    ]);
    expect(getConversation(x.deps.db, id)).toMatchObject({ assistant: 'on', assistant_paused_until: null });
  });

  it('a send that fails after WhatsApp may have taken it keeps its id, so its echo does not pause the assistant', async () => {
    const x = await setup();
    whatsappChannel(x);
    allow(x, PATIENT);
    const id = recordInbound(x.deps.db, { channel: 'whatsapp', address: PATIENT, body: 'Can I move my cleaning?', provider_message_id: '3EB0FIRST' }).conversation.id;
    const sock = x.socket();
    const accept = sock.sendText.bind(sock);
    // WhatsApp takes the message, then the call times out.
    sock.sendText = async (phone, text, waId) => {
      await accept(phone, text, waId);
      throw new Error('Timed Out');
    };
    const sent = await sendThroughGate(x.deps, { conversationId: id, content: { body: 'Friday at 9 works.' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(sent.outcome).not.toBe('sent');
    const out = sock.sent[0];
    expect(out?.text).toBe('Friday at 9 works.');

    await x.inbound.handle(msg({ from_me: true, wa_message_id: out?.id ?? '', text: 'Friday at 9 works.' }));
    await inboundIdle();
    expect(bodies(x, PATIENT).filter(([, author]) => author === 'business_phone')).toEqual([]);
    expect(getConversation(x.deps.db, id)).toMatchObject({ assistant: 'on', assistant_paused_until: null });
  });

  it('a voice note is transcribed before it is recorded, and a text after it stays in order', async () => {
    let release: (text: string) => void = () => {};
    const x = await setup({ transcribe: () => new Promise<string>((r) => (release = r)) });
    allow(x, PATIENT);
    allow(x, PATIENT_2);
    const { audio, downloads } = voice();
    const first = x.inbound.handle(msg({ text: null, media_kind: 'audio', audio }));
    const second = x.inbound.handle(msg({ text: 'Also, is Friday free?' }));
    // Another chat is not held up by this one's voice note: chats run in parallel.
    await x.inbound.handle(msg({ remote_phone: PATIENT_2, text: 'Hello from the other chat' }));
    expect(bodies(x, PATIENT_2)).toEqual([['in', 'patient', 'Hello from the other chat']]);
    // Nothing of the first chat is recorded while its voice note is being heard, not even the text sent after it.
    expect(downloads).toEqual([1]);
    expect(threadOf(x, PATIENT)).toBeUndefined();

    release('  I need to move my cleaning  ');
    await Promise.all([first, second]);
    expect(bodies(x, PATIENT)).toEqual([
      ['in', 'patient', '[voice note] I need to move my cleaning'],
      ['in', 'patient', 'Also, is Friday free?'],
    ]);
    // A voice note too long to hear is never downloaded, and is recorded as the tag alone.
    const long = voice({ seconds: 181 });
    await x.inbound.handle(msg({ text: null, media_kind: 'audio', audio: long.audio }));
    expect(long.downloads).toEqual([]);
    expect(bodies(x, PATIENT).filter(([direction]) => direction === 'in').at(-1)).toEqual(['in', 'patient', '[voice note]']);
    expect(x.cap.text()).not.toContain('move my cleaning');
  });

  it('a photo without text asks once for text, through the gate, only while the assistant is active', async () => {
    const x = await setup();
    whatsappChannel(x);
    allow(x, PATIENT);
    allow(x, PATIENT_2);
    await x.inbound.handle(msg({ text: null, media_kind: 'image' }));
    await x.inbound.handle(msg({ text: null, media_kind: 'image' }));
    await x.inbound.handle(msg({ text: 'My crown', media_kind: 'image' }));
    expect(bodies(x, PATIENT)).toEqual([
      ['in', 'patient', '[image]'],
      ['out', 'system', POLITE_TEXT_REQUEST],
      ['in', 'patient', '[image]'],
      ['in', 'patient', '[image] My crown'],
    ]);
    // Through the gate and the business socket, once.
    expect(x.socket().sent.map((s) => [s.phone, s.text])).toEqual([[PATIENT, POLITE_TEXT_REQUEST]]);
    expect(x.deps.db.prepare("SELECT author_kind, outcome FROM send_log").all()).toEqual([{ author_kind: 'system', outcome: 'sent' }]);

    // Staff have the conversation: no request.
    recordInbound(x.deps.db, { channel: 'whatsapp', address: PATIENT_2, body: 'Hello', provider_message_id: 'wa_seed' });
    const id2 = threadOf(x, PATIENT_2) ?? 0;
    updateConversation(x.deps.db, id2, { assistant: 'paused', assistant_paused_until: '2026-11-11T17:00:00.000Z' }, { kind: 'system' });
    await x.inbound.handle(msg({ remote_phone: PATIENT_2, text: null, media_kind: 'document' }));
    expect(bodies(x, PATIENT_2)).toEqual([
      ['in', 'patient', 'Hello'],
      ['in', 'patient', '[file]'],
    ]);
    expect(x.socket().sent).toHaveLength(1);
  });

  it('a replayed WhatsApp message is recorded once', async () => {
    const x = await setup({ transcribe: async () => 'I need to move my cleaning' });
    allow(x, PATIENT);
    const text = msg({ text: 'Hello' });
    const note = msg({ text: null, media_kind: 'audio', audio: voice().audio });
    await x.inbound.handle(text);
    await x.inbound.handle(text);
    await x.inbound.handle(note);
    await x.inbound.handle(note);
    await inboundIdle();
    expect(bodies(x, PATIENT)).toEqual([
      ['in', 'patient', 'Hello'],
      ['in', 'patient', '[voice note] I need to move my cleaning'],
    ]);
    // Heard once, and the handlers ran once per message.
    expect(x.heard).toHaveLength(1);
    expect(x.deps.assistantTrigger.heard).toHaveLength(2);
  });

  it('stop gives up waiting for a chat after its bound and logs only how many are still busy', async () => {
    let release: (text: string) => void = () => {};
    // A transcriber that ignores the abort: the bound is what ends the wait.
    const x = await setup({ transcribe: () => new Promise<string>((r) => (release = r)) });
    allow(x, PATIENT);
    const note = x.inbound.handle(msg({ text: null, media_kind: 'audio', audio: voice().audio }));
    await new Promise((r) => setTimeout(r, 5));
    expect(x.heard).toHaveLength(1);
    await x.inbound.stop(20);
    const warned = x.cap.lines().filter((l) => l.msg === 'whatsapp_inbound_idle_timeout');
    expect(warned).toEqual([expect.objectContaining({ chats: 1 })]);
    expect(x.cap.text()).not.toContain(PATIENT);
    release('I need to move my cleaning');
    await note;
    // Stopped: the late transcript is not recorded.
    expect(threadOf(x, PATIENT)).toBeUndefined();
  });

  it('the business number, staff phones and ignored numbers are never recorded', async () => {
    const x = await setup();
    const staff = seedAgent(x.deps.db, { first_name: 'Tamsin', email: 'tamsin.orr@example.com', whatsapp: '+16025550172' });
    const ignored = '+15205550177';
    setSetting(x.deps.db, 'ignore_numbers', ['(520) 555-0177']);
    // On the allowlist too, so it is the ignore rule that keeps them out, not the drop.
    for (const phone of [BUSINESS, LINKED, staff.whatsapp, ignored]) allow(x, phone);

    for (const phone of [BUSINESS, LINKED, staff.whatsapp, ignored]) {
      await x.inbound.handle(msg({ remote_phone: phone }));
      await x.inbound.handle(msg({ remote_phone: phone, from_me: true }));
    }
    // Groups, broadcasts and chats with no number are not one-to-one chats.
    await x.inbound.handle(msg({ chat_kind: 'group', remote_phone: null }));
    await x.inbound.handle(msg({ chat_kind: 'broadcast', remote_phone: null }));
    await x.inbound.handle(msg({ remote_phone: null }));
    await inboundIdle();
    expect(count(x, 'conversations')).toBe(0);
    expect(count(x, 'conversation_messages')).toBe(0);
    expect(listDrops(x.deps.db, TODAY)).toEqual([]);
    expect(x.deps.assistantTrigger.heard).toEqual([]);
  });
});
