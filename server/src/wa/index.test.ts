import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WaInbound } from '../contracts.js';
import { getLead, listMessages } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { makeDeps, testEnv, tmpDb, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { fakeSocketFactory, type FakeSocketFactory } from './fake-socket.js';
import { createWhatsApp, POLITE_TEXT_REQUEST } from './index.js';

const PHONE = '+971551234567';

interface Ctx {
  tmp: TmpDb;
  deps: TestDeps;
  fake: FakeSocketFactory;
  wa: ReturnType<typeof createWhatsApp>;
}

async function setup(): Promise<Ctx> {
  const tmp = tmpDb();
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }) }, tmp);
  const fake = fakeSocketFactory();
  const wa = createWhatsApp(deps as AppDeps, { socketFactory: fake.factory, typingMs: [0, 0] });
  // LD-10 does this: the real services replace the fakes in the one shared object.
  deps.waSessions = wa.sessions as never;
  deps.waSender = wa.sender as never;
  await wa.sessions.link('business');
  fake.last('business').emit({ type: 'open', number: '+971500000002' });
  return { tmp, deps, fake, wa };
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
  await c.wa.sessions.stopAll();
  c.tmp.cleanup();
  vi.useRealTimers();
});

describe('createWhatsApp wiring', () => {
  it('lead message → debounced AI turn → AI reply goes out through the business socket; its echo is not the admin', async () => {
    c = await setup();
    c.deps.ai.onLeadMessages = async (leadId) => {
      c.deps.ai.calls.push(leadId);
      await c.wa.sender.sendToLead(leadId, 'Welcome! What area?', 'ai');
    };
    c.fake.last('business').emit({ type: 'message', msg: incoming() });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(c.deps.ai.calls).toHaveLength(1);
    const sock = c.fake.last('business');
    expect(sock.sent.map((s) => [s.phone, s.text])).toEqual([[PHONE, 'Welcome! What area?']]);

    // Baileys echoes our own message back as fromMe, with the id we chose.
    const lead = c.tmp.db.prepare('SELECT id FROM leads').get() as { id: number };
    sock.emit({ type: 'message', msg: incoming({ from_me: true, wa_message_id: sock.sent[0]!.id, text: 'Welcome! What area?' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.author)).toEqual(['lead', 'ai']);
    expect(getLead(c.tmp.db, lead.id)!.ai_paused_until).toBeNull();

    // The admin typing on the phone is a different id.
    sock.emit({ type: 'message', msg: incoming({ from_me: true, text: 'Hi, Reza here' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.author)).toEqual(['lead', 'ai', 'admin']);
    expect(getLead(c.tmp.db, lead.id)!.ai_paused_until).not.toBeNull();
  });

  it('a voice note makes the polite text request go out through the sender and stores it', async () => {
    c = await setup();
    c.fake.last('business').emit({ type: 'message', msg: incoming({ text: null, media_kind: 'audio' }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.fake.last('business').sent.map((s) => s.text)).toEqual([POLITE_TEXT_REQUEST]);
    const lead = c.tmp.db.prepare('SELECT id FROM leads').get() as { id: number };
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.text)).toEqual(['[voice note]', POLITE_TEXT_REQUEST]);
  });

  it('stopAll cancels pending debounce timers', async () => {
    c = await setup();
    c.fake.last('business').emit({ type: 'message', msg: incoming() });
    await vi.advanceTimersByTimeAsync(0);
    await c.wa.sessions.stopAll();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.deps.ai.calls).toEqual([]);
  });

  it('the sender status follows the business session', async () => {
    c = await setup();
    expect(c.wa.sender.status()).toMatchObject({ owner: 'business', status: 'linked', linked_number: '+971500000002' });
    await c.wa.sessions.unlink('business');
    expect(c.wa.sender.status().status).toBe('unlinked');
  });
});
