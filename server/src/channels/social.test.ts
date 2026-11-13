// FD-77's social channel: FD-16's gate sending through the social provider to the mock networks' `reply` tool. The
// clock is frozen on Tuesday 2026-11-10 at 10:00 in Phoenix; the mock's DMs and comments are its fictional ones, picked
// by age, never by name.
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { Db } from '../db/core.js';
import { sendThroughGate, setOutreachPaused } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createSocialModule } from '../mocks/social/module.js';
import type { MockComment, MockDmReply, MockMessage } from '../mocks/social/seed.js';
import { publicReplyHits } from '../reputation/draft.js';
import { handleInbound } from './inbound.js';
import { seedChannelsFromEnv } from './seed.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const HOUR = 3_600_000;
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const IG = 'acct_instagram';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  db: Db;
  mocks: RunningMocks;
  /** the `social` connector's calls by tool, counted at the registry */
  calls: string[];
  /** a conversation on the address, opened by an inbound message, its handlers off */
  thread(address: string): number;
  reply(conversationId: number, body: string, ref?: string): ReturnType<typeof sendThroughGate>;
}

async function rig(): Promise<Rig> {
  setClockForTests(() => T0);
  const mocks = await startMocks({ modules: [createSocialModule()] });
  cleanups.push(() => mocks.close());
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_SOCIAL_TOKEN: mocks.token('social'),
    MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET'),
  });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const { db, deps } = t;
  expect(seedConnectorsFromEnv(db, env, KEY).created).toEqual(['social']);
  expect(seedChannelsFromEnv(db, env, KEY).created).toContain('social');
  deps.channels.reload();
  setOutreachPaused(db, false);
  // The mirror the accounts sync keeps: the mock's four connected accounts, routed to the inbox.
  for (const network of ['instagram', 'facebook']) {
    db.prepare("INSERT INTO social_accounts (id, network, handle, name, connected, route_inbox, synced_at) VALUES (?, ?, '@atlanticdental.demo', 'Atlantic Dental', 1, 1, ?)").run(
      `acct_${network}`,
      network,
      new Date(T0).toISOString(),
    );
  }
  const calls: string[] = [];
  const forRole = deps.connectors.forRole.bind(deps.connectors);
  deps.connectors.forRole = ((role: Parameters<typeof forRole>[0]) => {
    const client = forRole(role);
    if (!client || role !== 'social') return client;
    return { ...client, call: (tool: string, ...rest: unknown[]) => (calls.push(tool), (client.call as (...a: unknown[]) => unknown)(tool, ...rest)) };
  }) as typeof deps.connectors.forRole;
  const staff = { kind: 'staff' as const, id: seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' }).id };
  let n = 0;
  return {
    t,
    db,
    mocks,
    calls,
    thread(address) {
      n += 1;
      const inbound = { channel: 'social' as const, from: address, to: IG, body: 'Hello', subject: null, media: [], provider_message_id: `in_${n}`, received_at: new Date(T0).toISOString() };
      return handleInbound(deps, inbound, []).conversation.id;
    },
    reply(conversationId, body, ref) {
      return sendThroughGate(deps, { conversationId, content: { body }, author: staff, kind: 'reply', ...(ref ? { client_ref: ref } : {}) });
    },
  };
}

/** The mock's seeded DMs on Instagram, newest last. */
const dmsOf = (r: Rig): MockMessage[] =>
  r.mocks.store
    .list<MockMessage>('social.message')
    .filter((m) => m.account_id === IG)
    .sort((a, b) => a.at.localeCompare(b.at));

/** What a failed or blocked send carries, or 'sent'. */
const outcomeOf = (d: Awaited<ReturnType<typeof sendThroughGate>>): string =>
  d.outcome === 'sent' ? 'sent' : d.outcome === 'failed' ? `failed:${d.error}` : `blocked:${d.reason}`;

describe('the social channel', () => {
  it('addresses parse; a bad one is invalid_request', async () => {
    const r = await rig();
    const provider = r.t.deps.channels.forChannel('social');
    expect(provider).toMatchObject({ channel: 'social', from: 'social' });
    const fresh = dmsOf(r).at(-1)!;
    for (const bad of [
      'dm:acct_instagram',
      'xx:acct_instagram:u_1',
      `dm:acct_instagram:${fresh.user_id}:extra`,
      'dm:acct instagram:u_1',
      'dm::u_1',
      `dm:${'a'.repeat(41)}:u_1`,
      `cm:acct_instagram:${'c'.repeat(41)}`,
      'dm:acct_instagram:u_1\n',
    ]) {
      await expect(provider!.send(bad, { body: 'Hi' }, {}), JSON.stringify(bad)).rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(r.calls).toEqual([]);
    // A good one reaches the network.
    expect(await provider!.send(`dm:${IG}:${fresh.user_id}`, { body: 'Happy to help.' }, { client_ref: 'send_1' })).toEqual({ provider_message_id: expect.stringMatching(/^dmr_/) });
    expect(r.calls).toEqual(['reply']);
  });

  it('a DM reply goes gate → provider → reply once', async () => {
    const r = await rig();
    const fresh = dmsOf(r).at(-1)!;
    expect(T0 - Date.parse(fresh.at)).toBeLessThan(24 * HOUR);
    const id = r.thread(`dm:${IG}:${fresh.user_id}`);
    const sent = await r.reply(id, 'Yes, we have openings next week. Call us to book.', 'r1');
    expect(outcomeOf(sent)).toBe('sent');
    // A retry with the same reference is the same send: the gate answers it, and the network holds one reply.
    const again = await r.reply(id, 'Yes, we have openings next week. Call us to book.', 'r1');
    expect(outcomeOf(again)).toBe('sent');
    expect(r.calls).toEqual(['reply']);
    const stored = r.mocks.store.list<MockDmReply>('social.dm_reply');
    expect(stored.map((d) => [d.account_id, d.user_id, d.text])).toEqual([[IG, fresh.user_id, 'Yes, we have openings next week. Call us to book.']]);
    if (sent.outcome === 'sent') expect(sent.message.provider_message_id).toBe(stored[0]!.id);
  });

  it('an unsafe comment reply is blocked and the connector is not called', async () => {
    const r = await rig();
    const top = r.mocks.store.list<MockComment>('social.comment').find((c) => c.account_id === IG && c.parent_id === null && c.author_id !== IG)!;
    const id = r.thread(`cm:${IG}:${top.id}`);
    const before = r.mocks.store.list('social.comment').length;
    const unsafe = 'Sorry your crown feels loose, Jasper. We will fix it at your visit on Tuesday.';
    expect(publicReplyHits(r.t.deps, unsafe, null).length).toBeGreaterThan(0);
    const d = await r.reply(id, unsafe, 'c1');
    expect(outcomeOf(d)).toBe('failed:blocked');
    expect(r.calls).toEqual([]);
    expect(r.mocks.store.list('social.comment')).toHaveLength(before);
    // A safe one goes, under the top-level comment, by the account.
    const safe = 'Thanks for the kind words! Send us a message any time.';
    expect(publicReplyHits(r.t.deps, safe, null)).toEqual([]);
    expect(outcomeOf(await r.reply(id, safe, 'c2'))).toBe('sent');
    expect(r.calls).toEqual(['reply']);
    expect(r.mocks.store.list<MockComment>('social.comment').filter((c) => c.text === safe).map((c) => [c.parent_id, c.author_id])).toEqual([[top.id, IG]]);
  });

  it('a DM past 24 h is blocked', async () => {
    const r = await rig();
    const old = dmsOf(r)[0]!;
    expect(T0 - Date.parse(old.at)).toBeGreaterThan(24 * HOUR);
    const id = r.thread(`dm:${IG}:${old.user_id}`);
    const d = await r.reply(id, 'Parking is free in our lot.', 'w1');
    expect(outcomeOf(d)).toBe('failed:blocked');
    // The network refused it: called once, nothing stored.
    expect(r.calls).toEqual(['reply']);
    expect(r.mocks.store.list('social.dm_reply')).toEqual([]);
  });

  it('an unrouted account is unavailable', async () => {
    const r = await rig();
    const fresh = dmsOf(r).at(-1)!;
    const id = r.thread(`dm:${IG}:${fresh.user_id}`);
    r.db.prepare('UPDATE social_accounts SET route_inbox = 0 WHERE id = ?').run(IG);
    expect(outcomeOf(await r.reply(id, 'Happy to help.', 'u1'))).toBe('failed:unavailable');
    // Disconnected, and one the mirror does not hold: the same.
    r.db.prepare('UPDATE social_accounts SET route_inbox = 1, connected = 0 WHERE id = ?').run(IG);
    expect(outcomeOf(await r.reply(id, 'Happy to help.', 'u2'))).toBe('failed:unavailable');
    const other = r.thread(`dm:acct_tiktok:${fresh.user_id}`);
    expect(outcomeOf(await r.reply(other, 'Happy to help.', 'u3'))).toBe('failed:unavailable');
    expect(r.calls).toEqual([]);
    expect(r.mocks.store.list('social.dm_reply')).toEqual([]);
  });
});
