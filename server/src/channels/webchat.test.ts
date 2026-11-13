import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../../test/helpers.js';
import { sendThroughGate } from '../gate/gate.js';
import { setEnabled } from '../integrations/store.js';
import { seedSite } from '../site/seed.js';
import { handleInbound } from './inbound.js';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
});

const ADDRESS = 'wc_AAAAAAAAAAAAAAAAAAAAAA';
const rows = (a: TestApp) =>
  a.db.prepare("SELECT provider, role, name, enabled FROM integrations WHERE kind = 'channel' AND role = 'webchat'").all() as {
    provider: string;
    role: string;
    name: string;
    enabled: number;
  }[];

describe('the webchat channel', () => {
  it("the webchat channel is seeded enabled and the gate's rule 1 passes for it", async () => {
    t = await buildTestApp();
    const a = t;
    const conversation = handleInbound(
      a.deps,
      { channel: 'webchat', from: ADDRESS, to: 'site', body: 'Do you see children?', subject: null, media: [], provider_message_id: 'wc:0001', received_at: new Date().toISOString() },
      [],
    ).conversation.id;
    const reply = (n: number) => sendThroughGate(a.deps, { conversationId: conversation, content: { body: 'Yes, we see children of every age.' }, author: { kind: 'assistant' }, kind: 'reply', client_ref: `r${n}` });

    // No channel yet: rule 1 blocks.
    expect(rows(a)).toEqual([]);
    const before = await reply(1);
    expect(before.outcome === 'blocked' ? before.reason : before.outcome).toBe('no_channel');

    // Seeded, enabled, once; a second boot adds nothing.
    seedSite(a.db);
    seedSite(a.db);
    expect(rows(a)).toEqual([{ provider: 'webchat', role: 'webchat', name: 'Website chat', enabled: 1 }]);
    expect(a.db.prepare("SELECT action, actor_kind FROM audit_log WHERE action LIKE 'integration.%' ORDER BY id").all()).toEqual([
      { action: 'integration.create', actor_kind: 'system' },
      { action: 'integration.enable', actor_kind: 'system' },
    ]);
    a.deps.channels.reload();
    const provider = a.deps.channels.forChannel('webchat');
    expect(provider).toMatchObject({ channel: 'webchat', from: 'site' });

    // Through the gate: sent, stored as the thread's message, the provider's id local.
    const sent = await reply(2);
    expect(sent.outcome).toBe('sent');
    if (sent.outcome !== 'sent') return;
    expect(sent.message).toMatchObject({ direction: 'out', body: 'Yes, we see children of every age.', delivery: 'sent' });
    expect(sent.message.provider_message_id).toMatch(/^wc:[0-9a-f-]{36}$/);
    expect(a.db.prepare('SELECT count(*) FROM send_log WHERE conversation_id = ?').pluck().get(conversation)).toBeGreaterThan(0);

    // An admin who turns it off keeps it off: the seed only adds a missing channel.
    const id = a.db.prepare("SELECT id FROM integrations WHERE role = 'webchat'").pluck().get() as number;
    setEnabled(a.db, id, false);
    seedSite(a.db);
    expect(rows(a)[0]?.enabled).toBe(0);
  });
});
