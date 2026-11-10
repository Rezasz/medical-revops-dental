import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, seedAgent, testEnv, tmpDb, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { getMessage, recordInbound } from '../conversations/core.js';
import { addToDemoAllowlist } from '../gate/allowlist.js';
import { sendThroughGate } from '../gate/gate.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import { fakeSocketFactory, type FakeSocket } from '../wa/fake-socket.js';
import { createWhatsApp, type WhatsAppOpts } from '../wa/index.js';
import { ChannelError } from './types.js';
import { createWhatsAppProvider } from './whatsapp.js';

// Invented numbers and a fictional patient's message.
const PATIENT = '+16025550142';

const open: { tmp: TmpDb; stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) {
    await o.stop();
    o.tmp.cleanup();
  }
});

/** The real WhatsApp services over the fake socket, in place of the fakes on deps. */
function setup(opts: WhatsAppOpts = {}): { deps: TestDeps; wa: ReturnType<typeof createWhatsApp>; socket: () => FakeSocket; link: () => Promise<void> } {
  const tmp = tmpDb();
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }) }, tmp);
  const fake = fakeSocketFactory();
  const wa = createWhatsApp(deps, { socketFactory: fake.factory, typingMs: [0, 0], minChatGapMs: 0, ...opts });
  deps.waSessions = wa.sessions as never;
  deps.waSender = wa.sender as never;
  open.push({ tmp, stop: () => wa.sessions.stopAll() });
  return {
    deps,
    wa,
    socket: () => fake.last('business'),
    async link() {
      await wa.sessions.link('business');
      fake.last('business').emit({ type: 'open', number: deps.env.WA_BUSINESS_NUMBER });
    },
  };
}

function addWhatsApp(deps: TestDeps, enabled = true): number {
  const view = createIntegration(deps.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
  if (enabled) setEnabled(deps.db, view.id, true);
  deps.channels.reload();
  return view.id;
}

/** The ChannelError code a send threw, or a marker for anything else: a refusal fails an assertion, never the test runner. */
async function codeOf(send: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await send();
  } catch (e) {
    return e instanceof ChannelError ? e.code : `other:${e instanceof Error ? e.constructor.name : typeof e}`;
  }
  return undefined;
}

describe('the WhatsApp provider', () => {
  it('a reply goes through the gate and the business socket and records the WhatsApp id', async () => {
    const s = setup();
    await s.link();
    addWhatsApp(s.deps);
    addToDemoAllowlist(s.deps.db, { phone: PATIENT, label: 'Demo phone' }, null);
    const member = seedAgent(s.deps.db, { first_name: 'Ilsa', email: 'ilsa.brannock@example.com', whatsapp: '+16025550171' });
    const c = recordInbound(s.deps.db, { channel: 'whatsapp', address: PATIENT, body: 'Can I come in on Friday?', provider_message_id: 'wa_in_1' }).conversation;

    expect(s.deps.channels.forChannel('whatsapp')).toMatchObject({ channel: 'whatsapp', from: s.deps.env.WA_BUSINESS_NUMBER });
    const decision = await sendThroughGate(s.deps, { conversationId: c.id, content: { body: 'Friday at 9 works.' }, author: { kind: 'staff', id: member.id }, kind: 'reply' });
    expect(decision.outcome).toBe('sent');
    const socket = s.socket();
    expect(socket.sent.map((m) => [m.phone, m.text])).toEqual([[PATIENT, 'Friday at 9 works.']]);
    expect(socket.typing.map((t) => t.phone)).toEqual([PATIENT]);
    const message = getMessage(s.deps.db, decision.message?.id ?? 0);
    expect(message).toMatchObject({ direction: 'out', delivery: 'sent', provider_message_id: socket.sent[0]?.id });
    expect(s.deps.db.prepare('SELECT outcome FROM send_log').pluck().all()).toEqual(['sent']);
  });

  it('not linked is unavailable', async () => {
    const s = setup();
    const id = addWhatsApp(s.deps);
    // Asked straight, as if the session dropped between the registry's check and the send.
    const provider = createWhatsAppProvider(s.deps, id);
    expect(await codeOf(() => provider.send(PATIENT, { body: 'Friday at 9 works.' }))).toBe('unavailable');

    // A full queue is unavailable too.
    const full = setup({ maxQueue: 0 });
    await full.link();
    const fullId = addWhatsApp(full.deps);
    expect(await codeOf(() => createWhatsAppProvider(full.deps, fullId).send(PATIENT, { body: 'Friday at 9 works.' }))).toBe('unavailable');
    expect(full.socket().sent).toEqual([]);
  });

  it('the registry offers WhatsApp only when the integration is enabled and the session linked', async () => {
    const s = setup();
    // Nothing set up, then an integration that is not enabled.
    expect(s.deps.channels.forChannel('whatsapp')).toBeNull();
    const id = addWhatsApp(s.deps, false);
    expect(s.deps.channels.forChannel('whatsapp')).toBeNull();
    // Enabled, but the business session is not linked.
    setEnabled(s.deps.db, id, true);
    s.deps.channels.reload();
    expect(s.deps.channels.forChannel('whatsapp')).toBeNull();
    // Linked: offered, with the business number as its address.
    await s.link();
    expect(s.deps.channels.forChannel('whatsapp')).toMatchObject({ channel: 'whatsapp', integrationId: id, from: s.deps.env.WA_BUSINESS_NUMBER });
    // Checked on every ask, though the provider is cached until reload: unlinking, or turning the integration off,
    // takes it away at once.
    await s.wa.sessions.unlink('business');
    expect(s.deps.channels.forChannel('whatsapp')).toBeNull();
    await s.link();
    expect(s.deps.channels.forChannel('whatsapp')).not.toBeNull();
    setEnabled(s.deps.db, id, false);
    expect(s.deps.channels.forChannel('whatsapp')).toBeNull();
  });
});
