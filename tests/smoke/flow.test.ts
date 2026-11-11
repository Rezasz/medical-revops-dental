import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../server/src/app.js';
import { noopAssistant, type AssistantService } from '../../server/src/assistant/trigger.js';
import { PRACTICE_TIME_ZONE, type InboundDropDay } from '../../server/src/contracts.js';
import { addToDemoAllowlist } from '../../server/src/gate/allowlist.js';
import { sendThroughGate } from '../../server/src/gate/gate.js';
import { createIntegration, setEnabled } from '../../server/src/integrations/store.js';
import { wireServices } from '../../server/src/services.js';
import { fakeSocketFactory } from '../../server/src/wa/fake-socket.js';
import { authCookie, buildTestApp, makeDeps, testEnv, type TestApp } from '../../server/test/helpers.js';

let t: TestApp | undefined;
let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  await t?.cleanup();
  t = undefined;
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

// Invented numbers; fictional messages only.
const PATIENT = '+16025550142';
const STRANGER = '+16235550166';

function practiceToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: PRACTICE_TIME_ZONE }).format(new Date());
}

describe('smoke', () => {
  it('boots the composed app over a real SQLite file', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(t.db.prepare("SELECT COUNT(*) FROM schema_migrations WHERE name = '001_init.sql'").pluck().get()).toBe(1);
  });

  it('WhatsApp messages in a row become one conversation and one answer through the gate; a stranger is only counted', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ld-smoke-'));
    const fake = fakeSocketFactory();
    const { deps, tmp } = makeDeps({ env: testEnv({ DATA_DIR: dataDir }) });
    cleanups.push(() => tmp.cleanup());
    wireServices(deps, { whatsapp: { socketFactory: fake.factory, typingMs: [0, 0], minChatGapMs: 0 }, keep: ['chatModel'] });
    // FD-30's assistant, played by a runner that answers through the gate as it will.
    const turns: number[] = [];
    const assistant: AssistantService = {
      async onConversation(id) {
        turns.push(id);
        await sendThroughGate(deps, { conversationId: id, content: { body: 'Hi! Friday at 9 is open.' }, author: { kind: 'assistant' }, kind: 'reply' });
      },
      runDry: noopAssistant.runDry,
    };
    deps.assistant = assistant;
    const app = await buildApp(deps);
    await app.ready();
    cleanups.push(async () => {
      deps.assistantTrigger.stop();
      await deps.waSessions.stopAll();
      await deps.connectors.close();
      await app.close();
    });

    // The WhatsApp channel as SEED_CONNECTORS=mocks seeds it, and the demo phone on the allowlist.
    const channel = createIntegration(deps.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
    setEnabled(deps.db, channel.id, true);
    deps.channels.reload();
    addToDemoAllowlist(deps.db, { phone: PATIENT, label: 'Demo phone' }, null);

    // The admin links the business number.
    await deps.waSessions.link('business');
    const business = fake.last('business');
    business.emit({ type: 'open', number: deps.env.WA_BUSINESS_NUMBER });
    expect(deps.waSender.status().status).toBe('linked');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const until = async (what: string, ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await vi.advanceTimersByTimeAsync(1_000);
      expect(ok(), what).toBe(true);
    };
    const message = (id: string, from: string, text: string) => ({
      type: 'message' as const,
      msg: { owner: 'business' as const, wa_message_id: id, chat_kind: 'user' as const, remote_phone: from, from_me: false, text, media_kind: null, timestamp: new Date().toISOString() },
    });

    // Three messages in a row from the demo phone, and one from a number off the allowlist.
    business.emit(message('WA-1', PATIENT, 'Hi'));
    business.emit(message('WA-2', PATIENT, 'Can I move my cleaning'));
    business.emit(message('WA-3', PATIENT, 'to Friday?'));
    business.emit(message('WA-4', STRANGER, 'Hello, is this the dentist?'));

    await until('answered', () => business.sent.some((m) => m.phone === PATIENT));
    await vi.advanceTimersByTimeAsync(30_000);
    await deps.assistantTrigger.idle();
    expect(turns).toHaveLength(1);
    expect(business.sent.map((m) => [m.phone, m.text])).toEqual([[PATIENT, 'Hi! Friday at 9 is open.']]);
    const bodies = deps.db.prepare('SELECT direction, author_kind, body FROM conversation_messages ORDER BY id').all();
    expect(bodies).toEqual([
      { direction: 'in', author_kind: 'patient', body: 'Hi' },
      { direction: 'in', author_kind: 'patient', body: 'Can I move my cleaning' },
      { direction: 'in', author_kind: 'patient', body: 'to Friday?' },
      { direction: 'out', author_kind: 'assistant', body: 'Hi! Friday at 9 is open.' },
    ]);

    // The stranger left a count, and nothing else.
    vi.useRealTimers();
    const owner = authCookie(app, deps.db, { kind: 'owner' });
    const drops = (await app.inject({ url: '/api/gate/drops', headers: { cookie: owner } })).json() as { days: InboundDropDay[] };
    expect(drops.days).toEqual([{ day: practiceToday(), channel: 'whatsapp', reason: 'not_allowlisted', count: 1 }]);
    expect(deps.db.prepare("SELECT COUNT(*) FROM conversations WHERE address = ?").pluck().get(STRANGER)).toBe(0);
  });
});
