import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WaAudio, WaInbound } from '../contracts.js';
import { getLead, listMessages, setSetting } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { captureLogger, fakeAi, fakeWaSender, makeDeps, seedAgent, seedLead, testEnv, tmpDb, type FakeAi, type FakeWaSender, type TmpDb } from '../../test/helpers.js';
import { createInbound, POLITE_TEXT_REQUEST, type Inbound } from './inbound.js';
import { createSentIds, type SentIds } from './sender.js';

const PHONE = '+971551234567';
let n = 0;

function inb(o: Partial<WaInbound> = {}): WaInbound {
  n += 1;
  return {
    owner: 'business',
    wa_message_id: `WAID${n}`,
    chat_kind: 'user',
    remote_phone: PHONE,
    from_me: false,
    text: 'hello',
    media_kind: null,
    timestamp: new Date().toISOString(),
    ...o,
  };
}

interface Ctx {
  tmp: TmpDb;
  deps: AppDeps;
  ai: FakeAi;
  sender: FakeWaSender;
  sentIds: SentIds;
  inbound: Inbound;
}

function setup(onTurn?: (leadId: number) => Promise<void> | void): Ctx {
  const tmp = tmpDb();
  const ai = fakeAi(onTurn);
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }), ai }, tmp);
  const sender = fakeWaSender(tmp.db);
  const sentIds = createSentIds();
  const inbound = createInbound(deps, { sender, sentIds, ownNumber: () => null });
  return { tmp, deps, ai, sender, sentIds, inbound };
}

const leadCount = (c: Ctx): number => (c.tmp.db.prepare('SELECT COUNT(*) FROM leads').pluck().get() as number);
const msgCount = (c: Ctx): number => (c.tmp.db.prepare('SELECT COUNT(*) FROM messages').pluck().get() as number);

let c: Ctx;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  c.inbound.stop();
  c.tmp.cleanup();
  vi.useRealTimers();
});

describe('inbound filter', () => {
  it.each([
    ['group', { chat_kind: 'group', remote_phone: null }],
    ['broadcast', { chat_kind: 'broadcast', remote_phone: null }],
    ['status update', { chat_kind: 'status', remote_phone: null }],
    ['newsletter', { chat_kind: 'newsletter', remote_phone: null }],
    ['other chat kind', { chat_kind: 'other', remote_phone: null }],
    ['chat with an unresolved phone', { remote_phone: null }],
    ['group even if a phone is attached', { chat_kind: 'group' }],
    ['message from an agent session', { owner: 'agent:3' }],
  ] as [string, Partial<WaInbound>][])('drops %s', async (_name, over) => {
    c = setup();
    await c.inbound.handle(inb(over));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(leadCount(c)).toBe(0);
    expect(msgCount(c)).toBe(0);
    expect(c.ai.calls).toEqual([]);
  });

  it("drops an agent's number, even for fromMe", async () => {
    c = setup();
    const agent = seedAgent(c.tmp.db, { whatsapp: '+971502223333' });
    await c.inbound.handle(inb({ remote_phone: agent.whatsapp }));
    await c.inbound.handle(inb({ remote_phone: agent.whatsapp, from_me: true }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(leadCount(c)).toBe(0);
    expect(c.ai.calls).toEqual([]);
  });

  it('drops numbers in ignore_numbers, read fresh on every message', async () => {
    c = setup();
    await c.inbound.handle(inb());
    expect(leadCount(c)).toBe(1);
    setSetting(c.tmp.db, 'ignore_numbers', ['+971559999999']);
    await c.inbound.handle(inb({ remote_phone: '+971559999999' }));
    expect(leadCount(c)).toBe(1);
  });

  it('drops a chat with the business number itself', async () => {
    c = setup();
    await c.inbound.handle(inb({ remote_phone: testEnv().WA_BUSINESS_NUMBER }));
    expect(leadCount(c)).toBe(0);
  });

  it('drops a message with neither text nor media', async () => {
    c = setup();
    await c.inbound.handle(inb({ text: null, media_kind: null }));
    expect(leadCount(c)).toBe(0);
  });
});

describe('lead matching', () => {
  it('joins the newest open lead with that phone', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'chatting', created_at: '2026-01-01T00:00:00.000Z' });
    const newer = seedLead(c.tmp.db, { phone: PHONE, status: 'qualified', created_at: '2026-02-01T00:00:00.000Z' });
    await c.inbound.handle(inb({ text: 'my budget is 2m' }));
    expect(leadCount(c)).toBe(2);
    expect(listMessages(c.tmp.db, newer.id).map((m) => [m.direction, m.author, m.text])).toEqual([['in', 'lead', 'my budget is 2m']]);
  });

  it('skips won and lost leads and starts a new whatsapp lead', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'won' });
    seedLead(c.tmp.db, { phone: PHONE, status: 'lost' });
    await c.inbound.handle(inb());
    expect(leadCount(c)).toBe(3);
    const fresh = c.tmp.db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 1').get() as { source: string; status: string; phone: string; external_id: string };
    expect(fresh).toMatchObject({ source: 'whatsapp', status: 'new', phone: PHONE });
    expect(fresh.external_id.startsWith(`${PHONE}:`)).toBe(true);
  });

  it('creates a new whatsapp lead for an unknown number and wakes the AI once', async () => {
    c = setup();
    await c.inbound.handle(inb());
    expect(leadCount(c)).toBe(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.ai.calls).toHaveLength(1);
  });

  it('stores a personal contact message on the personal lead and never calls the AI', async () => {
    c = setup();
    const personal = seedLead(c.tmp.db, { phone: PHONE, status: 'personal' });
    await c.inbound.handle(inb({ text: 'dinner?' }));
    await c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(leadCount(c)).toBe(1);
    expect(listMessages(c.tmp.db, personal.id).map((m) => m.text)).toEqual(['dinner?', '[voice note]']);
    expect(c.ai.calls).toEqual([]);
    expect(c.sender.sent).toEqual([]);
  });

  it('keeps a personal lead personal even when an older open lead exists with the same phone', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'chatting', created_at: '2026-01-01T00:00:00.000Z' });
    const personal = seedLead(c.tmp.db, { phone: PHONE, status: 'personal', created_at: '2026-02-01T00:00:00.000Z' });
    await c.inbound.handle(inb());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listMessages(c.tmp.db, personal.id)).toHaveLength(1);
    expect(c.ai.calls).toEqual([]);
  });
});

describe('duplicates', () => {
  it('drops a repeated wa_message_id: one message, one lead, one AI turn', async () => {
    c = setup();
    const m = inb();
    await c.inbound.handle(m);
    await c.inbound.handle({ ...m });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(leadCount(c)).toBe(1);
    expect(msgCount(c)).toBe(1);
    expect(c.ai.calls).toHaveLength(1);
  });

  it('does not create a lead for a duplicate whose lead was closed meanwhile', async () => {
    c = setup();
    const m = inb();
    await c.inbound.handle(m);
    c.tmp.db.prepare(`UPDATE leads SET status = 'lost'`).run();
    await vi.advanceTimersByTimeAsync(10); // new leads are keyed by creation time
    await c.inbound.handle({ ...m });
    expect(leadCount(c)).toBe(1);
  });
});

describe('messages typed on the business phone', () => {
  it('stores an unknown fromMe id as admin and pauses the AI for AI_PAUSE_HOURS', async () => {
    c = setup();
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'chatting' });
    const before = Date.now();
    await c.inbound.handle(inb({ from_me: true, text: 'I will take it from here' }));
    const [m] = listMessages(c.tmp.db, lead.id);
    expect(m).toMatchObject({ direction: 'out', author: 'admin', text: 'I will take it from here' });
    const until = Date.parse(getLead(c.tmp.db, lead.id)!.ai_paused_until!);
    expect(until).toBeGreaterThanOrEqual(before + 12 * 3_600_000);
    expect(until).toBeLessThan(before + 12 * 3_600_000 + 5_000);
    const ev = c.tmp.db.prepare(`SELECT actor FROM lead_events WHERE lead_id = ? AND type = 'ai_paused'`).all(lead.id);
    expect(ev).toEqual([{ actor: 'admin' }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.ai.calls).toEqual([]);
  });

  it('does not schedule an AI turn for a message typed on the business phone', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'chatting' });
    await c.inbound.handle(inb({ from_me: true, text: 'let me handle this' }));
    await c.inbound.handle(inb({ from_me: true, text: null, media_kind: 'image' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.ai.calls).toEqual([]);
    expect(c.sender.sent).toEqual([]);
  });

  it('ignores the echo of a message the app sent (id remembered by the sender)', async () => {
    c = setup();
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'chatting' });
    c.sentIds.add('OURS1');
    await c.inbound.handle(inb({ from_me: true, wa_message_id: 'OURS1', text: 'ai reply' }));
    expect(listMessages(c.tmp.db, lead.id)).toEqual([]);
    expect(getLead(c.tmp.db, lead.id)!.ai_paused_until).toBeNull();
  });

  it('does not create leads from fromMe messages', async () => {
    c = setup();
    await c.inbound.handle(inb({ from_me: true }));
    expect(leadCount(c)).toBe(0);
  });

  it('does not start a lead for a closed lead either', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'lost' });
    await c.inbound.handle(inb({ from_me: true }));
    expect(leadCount(c)).toBe(1);
    expect(msgCount(c)).toBe(0);
  });

  it('stores it on a personal lead as admin without pausing', async () => {
    c = setup();
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'personal' });
    await c.inbound.handle(inb({ from_me: true, text: 'see you' }));
    expect(listMessages(c.tmp.db, lead.id)[0]).toMatchObject({ author: 'admin', direction: 'out' });
    expect(getLead(c.tmp.db, lead.id)!.ai_paused_until).toBeNull();
  });
});

describe('media', () => {
  it.each([
    ['audio', '[voice note]'],
    ['image', '[image]'],
    ['document', '[file]'],
    ['video', '[file]'],
    ['sticker', '[file]'],
  ] as const)('%s is stored as %s and the lead is asked for text', async (kind, placeholder) => {
    c = setup();
    await c.inbound.handle(inb({ text: null, media_kind: kind }));
    const lead = c.tmp.db.prepare('SELECT id FROM leads').get() as { id: number };
    expect(listMessages(c.tmp.db, lead.id).map((m) => [m.author, m.text])).toEqual([
      ['lead', placeholder],
      ['system', POLITE_TEXT_REQUEST],
    ]);
    expect(c.sender.sent).toHaveLength(1);
  });

  it('asks only once per lead, even for simultaneous media', async () => {
    c = setup();
    await Promise.all([
      c.inbound.handle(inb({ text: null, media_kind: 'audio' })),
      c.inbound.handle(inb({ text: null, media_kind: 'image' })),
    ]);
    await c.inbound.handle(inb({ text: null, media_kind: 'document' }));
    expect(c.sender.sent.filter((s) => s.text === POLITE_TEXT_REQUEST)).toHaveLength(1);
  });

  it('asks once even while the first request is still waiting in the send queue', async () => {
    c = setup();
    const slow = { sendToLead: async (...args: Parameters<FakeWaSender['sendToLead']>) => {
      await new Promise((r) => setTimeout(r, 5_000));
      return c.sender.sendToLead(...args);
    } };
    c.inbound.stop();
    c.inbound = createInbound(c.deps, { sender: slow, sentIds: c.sentIds, ownNumber: () => null });
    const first = c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    const second = c.inbound.handle(inb({ text: null, media_kind: 'image' }));
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all([first, second]);
    expect(c.sender.sent.filter((s) => s.text === POLITE_TEXT_REQUEST)).toHaveLength(1);
  });

  it('a media-only message gets the text request but no AI turn (the AI would only see a placeholder)', async () => {
    c = setup();
    await c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.sender.sent.map((s) => s.text)).toEqual([POLITE_TEXT_REQUEST]);
    expect(c.ai.calls).toEqual([]);
  });

  it('text that follows a voice note does wake the AI', async () => {
    c = setup();
    await c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    await c.inbound.handle(inb({ text: 'budget 2m' }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.ai.calls).toHaveLength(1);
  });

  it.each([
    ['paused for 12 h', { status: 'chatting', ai_paused_until: new Date(Date.now() + 3_600_000).toISOString() }],
    ['handed over (paused for ever)', { status: 'handed_over', ai_paused_until: '9999-12-31T00:00:00.000Z' }],
  ] as const)('stores the placeholder but sends no text request while the AI is %s', async (_n, over) => {
    c = setup();
    const lead = seedLead(c.tmp.db, { phone: PHONE, ...over });
    await c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.text)).toEqual(['[voice note]']);
    expect(c.sender.sent).toEqual([]);
    expect(c.ai.calls).toEqual([]);
  });

  it('keeps a caption and does not nag', async () => {
    c = setup();
    await c.inbound.handle(inb({ text: 'this one please', media_kind: 'image' }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.ai.calls).toHaveLength(1);
    const lead = c.tmp.db.prepare('SELECT id FROM leads').get() as { id: number };
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.text)).toEqual(['[image] this one please']);
    expect(c.sender.sent).toEqual([]);
  });

  it('never replies to media from a personal contact', async () => {
    c = setup();
    seedLead(c.tmp.db, { phone: PHONE, status: 'personal' });
    await c.inbound.handle(inb({ text: null, media_kind: 'audio' }));
    expect(c.sender.sent).toEqual([]);
  });
});

describe('debounce and per-lead lock', () => {
  it('three messages within 6 s make one AI call, 6 s after the last', async () => {
    c = setup();
    await c.inbound.handle(inb({ text: 'a' }));
    await vi.advanceTimersByTimeAsync(2_000);
    await c.inbound.handle(inb({ text: 'b' }));
    await vi.advanceTimersByTimeAsync(2_000);
    await c.inbound.handle(inb({ text: 'c' }));
    await vi.advanceTimersByTimeAsync(5_999);
    expect(c.ai.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.ai.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.ai.calls).toHaveLength(1);
  });

  it('debounces each lead on its own', async () => {
    c = setup();
    await c.inbound.handle(inb({ remote_phone: '+971551111111' }));
    await vi.advanceTimersByTimeAsync(3_000);
    await c.inbound.handle(inb({ remote_phone: '+971552222222' }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(c.ai.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(c.ai.calls).toHaveLength(2);
    expect(new Set(c.ai.calls).size).toBe(2);
  });

  it('never overlaps two turns of one lead; messages during a turn schedule a follow-up', async () => {
    let running = 0;
    let maxRunning = 0;
    let release: () => void = () => {};
    let first = true;
    c = setup(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      if (first) {
        first = false;
        await new Promise<void>((r) => (release = r));
      }
      running -= 1;
    });
    await c.inbound.handle(inb({ text: 'one' }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.ai.calls).toHaveLength(1);

    // The turn is still running when more messages arrive and their debounce expires.
    await c.inbound.handle(inb({ text: 'two' }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.ai.calls).toHaveLength(1);
    expect(maxRunning).toBe(1);

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.ai.calls).toHaveLength(2);
    expect(maxRunning).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.ai.calls).toHaveLength(2);
  });

  it('keeps the debounce for a message that arrives during a turn which ends sooner', async () => {
    let release: () => void = () => {};
    let first = true;
    c = setup(async () => {
      if (first) {
        first = false;
        await new Promise<void>((r) => (release = r));
      }
    });
    await c.inbound.handle(inb({ text: 'one' }));
    await vi.advanceTimersByTimeAsync(6_000);
    await c.inbound.handle(inb({ text: 'two' }));
    release();
    await vi.advanceTimersByTimeAsync(5_999);
    expect(c.ai.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.ai.calls).toHaveLength(2);
  });

  it('a failing AI turn is logged without content and does not wedge the lead', async () => {
    const cap = captureLogger();
    let calls = 0;
    c = setup(() => {
      calls += 1;
      if (calls === 1) throw new Error('boom: secret message body');
    });
    (c.deps as { log: unknown }).log = cap.log;
    await c.inbound.handle(inb({ text: 'my secret body' }));
    await vi.advanceTimersByTimeAsync(6_000);
    await c.inbound.handle(inb({ text: 'again' }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(calls).toBe(2);
    expect(cap.text()).not.toContain('secret');
  });
});

describe('voice notes (LD-20)', () => {
  const TRANSCRIPT = 'I want a villa in Dubai Hills, budget eight million';

  function voice(over: Partial<WaAudio> = {}) {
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

  function hearing(transcribe: (audio: Buffer, mime: string) => Promise<string>) {
    const cap = captureLogger();
    const tmp = tmpDb();
    const ai = fakeAi();
    const heard: { audio: string; mime: string }[] = [];
    const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }), ai, log: cap.log }, tmp);
    deps.chatModel.transcribe = async (audio, mime) => {
      heard.push({ audio: audio.toString(), mime });
      return transcribe(audio, mime);
    };
    const sender = fakeWaSender(tmp.db);
    const sentIds = createSentIds();
    const inbound = createInbound(deps, { sender, sentIds, ownNumber: () => null });
    c = { tmp, deps, ai, sender, sentIds, inbound };
    return { cap, heard };
  }

  const texts = () => c.tmp.db.prepare('SELECT text FROM messages ORDER BY id').pluck().all();

  it('is transcribed, stored as "[voice note] <transcript>", and wakes the AI with no text request', async () => {
    const { cap, heard } = hearing(async () => `  ${TRANSCRIPT} `);
    const { audio } = voice();
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(heard).toEqual([{ audio: 'OggS-voice-bytes', mime: 'audio/ogg; codecs=opus' }]);
    expect(texts()).toEqual([`[voice note] ${TRANSCRIPT}`]);
    expect(c.ai.calls).toHaveLength(1);
    expect(c.sender.sent).toEqual([]);
    expect(cap.text()).not.toContain('Dubai Hills');
  });

  it('a failed transcription keeps the tag, asks the lead to type, and logs no content', async () => {
    const { cap } = hearing(async () => {
      throw new Error('503 model busy');
    });
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio: voice().audio }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(texts()).toEqual(['[voice note]', POLITE_TEXT_REQUEST]);
    expect(c.ai.calls).toEqual([]);
    expect(cap.lines().find((l) => l.msg === 'voice note not transcribed')).toMatchObject({ err: 'Error' });
  });

  it('an empty transcript counts as not heard', async () => {
    hearing(async () => '   ');
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio: voice().audio }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(texts()).toEqual(['[voice note]', POLITE_TEXT_REQUEST]);
    expect(c.ai.calls).toEqual([]);
  });

  it.each([
    ['longer than 3 minutes', { seconds: 181 }],
    ['bigger than 5 MB', { bytes: 5 * 1024 * 1024 + 1 }],
  ] as const)('a voice note %s is never downloaded; the lead is asked to type', async (_n, over) => {
    const { heard } = hearing(async () => TRANSCRIPT);
    const { audio, downloads } = voice(over);
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(downloads).toEqual([]);
    expect(heard).toEqual([]);
    expect(c.sender.sent.map((s) => s.text)).toEqual([POLITE_TEXT_REQUEST]);
  });

  it('a personal contact’s voice note is never downloaded', async () => {
    const { heard } = hearing(async () => TRANSCRIPT);
    seedLead(c.tmp.db, { phone: PHONE, status: 'personal' });
    const { audio, downloads } = voice();
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(downloads).toEqual([]);
    expect(heard).toEqual([]);
  });

  it('while the admin has the lead it is still transcribed for them to read, with no text request', async () => {
    hearing(async () => TRANSCRIPT);
    seedLead(c.tmp.db, { phone: PHONE, status: 'chatting', ai_paused_until: new Date(Date.now() + 3_600_000).toISOString() });
    await c.inbound.handle(inb({ text: null, media_kind: 'audio', audio: voice().audio }));
    await vi.advanceTimersByTimeAsync(6_000);
    expect(texts()).toEqual([`[voice note] ${TRANSCRIPT}`]);
    expect(c.sender.sent).toEqual([]);
  });

  it('a repeated delivery of the same voice note is transcribed once', async () => {
    const { heard } = hearing(async () => TRANSCRIPT);
    const msg = inb({ text: null, media_kind: 'audio', audio: voice().audio });
    await c.inbound.handle(msg);
    await c.inbound.handle(msg);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(heard).toHaveLength(1);
  });
});
