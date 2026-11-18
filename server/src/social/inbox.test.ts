// FD-77's social inbox end to end: FD-7's mock social networks, the `social` connector and channel seeded from env,
// FD-15's inbound chains, FD-16's gate and FD-30's engine with a scripted model. The clock is frozen on Tuesday
// 2026-11-10 at 10:00 in Phoenix. Commenters and DM senders are invented; the mock's own are picked by age or text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, fakeChatModel, testEnv, TEST_SETTINGS_KEY, type FakeAssistantTrigger, type TestApp } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { inboundIdle } from '../channels/inbound.js';
import { seedChannelsFromEnv } from '../channels/seed.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { setOutreachPaused } from '../gate/gate.js';
import { getInboxItem } from '../inbox/queries.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createSocialModule, simulateComment, simulateMessage } from '../mocks/social/module.js';
import type { MockComment, MockDmReply, MockMessage } from '../mocks/social/seed.js';
import { getPracticeProfile } from '../practice/profile.js';
import { publicReplyHits } from '../reputation/draft.js';
import { connectAccount, disconnectAccount, syncAccounts, updateAccountSettings } from './accounts.js';
import { emergencyDraft, OPT_OUT_NOTE, PRIVATE_NOTE, privateDraft } from './comments.js';
import { startSocialSync, syncSocialInbox } from './inbox.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const IG = 'acct_instagram';
const ADMIN = { kind: 'break_glass' as const, id: null };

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
  sync(account?: string): Promise<{ dms: number; comments: number }>;
  /** the conversation on an address, or undefined */
  conv(address: string): { id: number; assistant: string; priority: string; team: string | null } | undefined;
  messages(id: number): { kind: string; direction: string; author_kind: string; body: string }[];
  heard(): number[];
  phone: string;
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
  seedConnectorsFromEnv(db, env, KEY);
  seedChannelsFromEnv(db, env, KEY);
  deps.channels.reload();
  setOutreachPaused(db, false);
  createTeam(db, { key: 'front_office', name: 'Front office' });
  createTeam(db, { key: 'clinical', name: 'Clinical' });
  await syncAccounts(deps, new AbortController().signal);
  return {
    t,
    db,
    mocks,
    async sync(account = IG) {
      const res = await syncSocialInbox(deps, account, new AbortController().signal);
      expect(await inboundIdle(5000)).toBe(true);
      return res;
    },
    conv(address) {
      return db
        .prepare('SELECT c.id, c.assistant, c.priority, t.key AS team FROM conversations c LEFT JOIN teams t ON t.id = c.team_id WHERE c.channel = ? AND c.address = ?')
        .get('social', address) as ReturnType<Rig['conv']>;
    },
    messages(id) {
      return db.prepare('SELECT kind, direction, author_kind, body FROM conversation_messages WHERE conversation_id = ? ORDER BY id').all(id) as ReturnType<Rig['messages']>;
    },
    heard() {
      return (deps.assistantTrigger as FakeAssistantTrigger).heard.map((r) => r.conversation.id);
    },
    phone: readablePhone(getPracticeProfile(db).phone),
  };
}

/** FD-30's engine with a scripted model: every message is a practice question, answered with `reply`. */
function scriptedAssistant(r: Rig, reply: string): void {
  upsertScenario(
    r.db,
    ScenarioInput.parse({ key: 'practice_question', title: 'Practice question', when_applies: 'A general question about the practice.', steps: '1. Answer it plainly.', policy: 'auto', team_key: 'front_office' }),
  );
  r.t.deps.chatModel = fakeChatModel(async (req) => {
    const system = req.messages[0]?.content ?? '';
    if (system.startsWith('You sort the new messages')) {
      const flags = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
      return { content: JSON.stringify({ scenario_key: 'practice_question', confidence: 'high', language: 'en', reason: 'fits', flags, summary: 'Asks a question.' }), tool_calls: [] };
    }
    if (system.startsWith('You check a reply')) {
      return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
    }
    return { content: reply, tool_calls: [] };
  });
}

const comment = (r: Rig, author: string, text: string, parent: string | null = null) => {
  const post = r.mocks.store.list<{ id: string; account_id: string; published_at: string }>('social.post').filter((p) => p.account_id === IG).sort((a, b) => b.published_at.localeCompare(a.published_at))[0]!;
  return simulateComment(r.mocks.ctx, { account_id: IG, post_id: post.id, parent_id: parent, author_name: author, text });
};

describe('the social inbox', () => {
  it('a DM opens a social thread and the assistant answers through the gate', async () => {
    const r = await rig();
    const dm = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Pell T.', text: 'Do you see kids on Saturdays?' });
    const res = await r.sync();
    // The seeded 30-hour and 3-hour DMs, and the new one.
    expect(res).toMatchObject({ dms: 3 });
    const c = r.conv(`dm:${IG}:${dm.user_id}`)!;
    expect(c).toMatchObject({ assistant: 'on' });
    expect(getInboxItem(r.db, c.id)?.title).toBe('Pell T. · Instagram DM');
    expect(r.db.prepare('SELECT account_id, kind, external_ref, author_name FROM social_threads WHERE conversation_id = ?').get(c.id)).toEqual({
      account_id: IG,
      kind: 'dm',
      external_ref: dm.user_id,
      author_name: 'Pell T.',
    });
    // The default chain: FD-30's trigger heard it.
    expect(r.heard()).toContain(c.id);

    scriptedAssistant(r, 'Yes, we see children on Saturday mornings.');
    const turn = await createAssistantEngine(r.t.deps).runTurn(c.id, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    expect(r.db.prepare("SELECT author_kind, outcome FROM send_log WHERE conversation_id = ? AND channel = 'social'").all(c.id)).toEqual([{ author_kind: 'assistant', outcome: 'sent' }]);
    expect(r.mocks.store.list<MockDmReply>('social.dm_reply').map((d) => [d.user_id, d.text])).toEqual([[dm.user_id, 'Yes, we see children on Saturday mornings.']]);
  });

  it("'stop messaging me' in a DM hands off to the front office and records no opt-out", async () => {
    const r = await rig();
    const dm = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Pell T.', text: 'Please stop messaging me.' });
    await r.sync();
    const c = r.conv(`dm:${IG}:${dm.user_id}`)!;
    expect(r.heard()).toContain(c.id);
    scriptedAssistant(r, 'This reply must never be sent.');
    await createAssistantEngine(r.t.deps).runTurn(c.id, { signal: new AbortController().signal });
    expect(r.conv(`dm:${IG}:${dm.user_id}`)).toMatchObject({ team: 'front_office' });
    expect(r.messages(c.id).filter((m) => m.kind === 'note').map((m) => m.body)).toContain('Asked not to be contacted on social.');
    expect(r.db.prepare('SELECT count(*) FROM channel_opt_outs').pluck().get()).toBe(0);
    expect(r.mocks.store.list('social.dm_reply')).toEqual([]);
  });

  it('a comment opens a thread with the assistant off, for the front office, with a drafted reply, and no assistant turn', async () => {
    const r = await rig();
    const made = comment(r, 'Pell T.', 'Do you take walk-ins on Saturdays?');
    await r.sync();
    const c = r.conv(`cm:${IG}:${made.id}`)!;
    expect(c).toMatchObject({ assistant: 'off', team: 'front_office', priority: 'normal' });
    expect(getInboxItem(r.db, c.id)?.title).toBe('Pell T. · Instagram comment');
    const msgs = r.messages(c.id);
    expect(msgs.map((m) => [m.kind, m.direction, m.author_kind])).toEqual([
      ['message', 'in', 'patient'],
      ['draft', 'internal', 'assistant'],
    ]);
    expect(publicReplyHits(r.t.deps, msgs[1]!.body, null)).toEqual([]);
    // No comment thread reached FD-30's trigger, and nothing was said in public.
    const comments = (r.db.prepare("SELECT conversation_id FROM social_threads WHERE kind = 'comment'").pluck().all() as number[]);
    expect(comments.length).toBeGreaterThan(1);
    expect(r.heard().filter((id) => comments.includes(id))).toEqual([]);
    expect(r.db.prepare("SELECT count(*) FROM send_log WHERE channel = 'social'").pluck().get()).toBe(0);
  });

  it('a comment about a crown gets high priority, the note and the fixed private draft, which repeats nothing', async () => {
    const r = await rig();
    await r.sync();
    const crown = r.mocks.store.list<MockComment>('social.comment').find((c) => c.text.includes('crown'))!;
    const c = r.conv(`cm:${IG}:${crown.id}`)!;
    expect(c).toMatchObject({ assistant: 'off', team: 'front_office', priority: 'high' });
    const msgs = r.messages(c.id);
    expect(msgs.filter((m) => m.kind === 'note').map((m) => m.body)).toEqual([PRIVATE_NOTE]);
    const drafts = msgs.filter((m) => m.kind === 'draft').map((m) => m.body);
    expect(drafts).toEqual([privateDraft(r.phone)]);
    expect(publicReplyHits(r.t.deps, drafts[0]!, null)).toEqual([]);
    for (const word of ['crown', 'loose', 'month']) expect(drafts[0]!.toLowerCase()).not.toContain(word);
  });

  it('an emergency comment is urgent for clinical', async () => {
    const r = await rig();
    const made = comment(r, 'Pell T.', "My face is swollen and I can't stop the bleeding after my extraction yesterday.");
    await r.sync();
    const c = r.conv(`cm:${IG}:${made.id}`)!;
    expect(c).toMatchObject({ assistant: 'off', team: 'clinical', priority: 'urgent' });
    const drafts = r.messages(c.id).filter((m) => m.kind === 'draft').map((m) => m.body);
    expect(drafts).toEqual([emergencyDraft(r.phone)]);
    expect(publicReplyHits(r.t.deps, drafts[0]!, null)).toEqual([]);
    // An opt-out sentence in a comment is a note, with no draft.
    const quiet = comment(r, 'Quill R.', 'Please stop messaging me.');
    await r.sync();
    const q = r.conv(`cm:${IG}:${quiet.id}`)!;
    expect(r.messages(q.id).map((m) => [m.kind, m.body])).toEqual([
      ['message', 'Please stop messaging me.'],
      ['note', OPT_OUT_NOTE],
    ]);
  });

  it("replies under a comment join its thread; own comments are skipped", async () => {
    const r = await rig();
    const top = comment(r, 'Pell T.', 'Is the lot free to park in?');
    const under = comment(r, 'Quill R.', 'I parked there last week.', top.id);
    const nested = comment(r, 'Pell T.', 'Thanks!', under.id);
    await r.sync();
    const c = r.conv(`cm:${IG}:${top.id}`)!;
    expect(r.messages(c.id).filter((m) => m.direction === 'in').map((m) => m.body)).toEqual(['Is the lot free to park in?', 'I parked there last week.', 'Thanks!']);
    expect(r.conv(`cm:${IG}:${under.id}`)).toBeUndefined();
    expect(r.conv(`cm:${IG}:${nested.id}`)).toBeUndefined();
    // The thread keeps its first author.
    expect(getInboxItem(r.db, c.id)?.title).toBe('Pell T. · Instagram comment');
    // The practice's own seeded reply under a Facebook compliment is not a message in its thread.
    await r.sync('acct_facebook');
    const own = r.mocks.store.list<MockComment>('social.comment').find((x) => x.author_id === x.account_id)!;
    const thread = r.conv(`cm:${own.account_id}:${own.parent_id}`)!;
    expect(r.messages(thread.id).filter((m) => m.direction === 'in')).toHaveLength(1);
    expect(r.db.prepare('SELECT count(*) FROM conversation_messages WHERE body = ?').pluck().get(own.text)).toBe(0);
    // A second sync imports nothing new.
    expect(await r.sync()).toEqual({ dms: 0, comments: 0 });
  });

  it('with routing off nothing is imported, and turning it on imports 7 days', async () => {
    const r = await rig();
    updateAccountSettings(r.db, IG, { route_inbox: false }, ADMIN);
    comment(r, 'Pell T.', 'Hello from a quiet account.');
    simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Pell T.', text: 'Hi there.' });
    expect(await r.sync()).toEqual({ dms: 0, comments: 0 });
    expect(r.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social'").pluck().get()).toBe(0);
    expect(r.db.prepare('SELECT comments_seq, messages_seq FROM social_accounts WHERE id = ?').get(IG)).toEqual({ comments_seq: null, messages_seq: null });

    updateAccountSettings(r.db, IG, { route_inbox: true }, ADMIN);
    const weekAgo = T0 - 7 * 86_400_000;
    const recent = r.mocks.store.list<MockComment>('social.comment').filter((c) => c.account_id === IG && c.author_id !== IG && Date.parse(c.at) >= weekAgo);
    const older = r.mocks.store.list<MockComment>('social.comment').filter((c) => c.account_id === IG && Date.parse(c.at) < weekAgo);
    expect(older.length).toBeGreaterThan(0);
    expect(await r.sync()).toEqual({ dms: 3, comments: recent.length });
    for (const c of older) expect(r.db.prepare('SELECT count(*) FROM conversation_messages WHERE provider_message_id = ?').pluck().get(c.id)).toBe(0);
    // Then only what is new.
    comment(r, 'Quill R.', 'One more question.');
    expect(await r.sync()).toEqual({ dms: 0, comments: 1 });
  });

  it('two syncs at once import each message once', async () => {
    const r = await rig();
    for (let i = 0; i < 5; i++) comment(r, `Pell ${i}.`, `Question number ${i}?`);
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([syncSocialInbox(r.t.deps, IG, signal), syncSocialInbox(r.t.deps, IG, signal)]);
    expect(await inboundIdle(5000)).toBe(true);
    const ids = r.db.prepare("SELECT m.provider_message_id FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.channel = 'social' AND m.direction = 'in'").pluck().all() as string[];
    expect(new Set(ids).size).toBe(ids.length);
    expect(a.comments + b.comments).toBe(ids.length - (a.dms + b.dms));
    expect(r.db.prepare("SELECT count(*) FROM social_threads").pluck().get()).toBe(r.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social'").pluck().get());
    // Each comment's handler ran once: one draft per comment in its thread.
    for (const id of r.db.prepare("SELECT conversation_id FROM social_threads WHERE kind = 'comment'").pluck().all() as number[]) {
      const msgs = r.messages(id);
      expect(msgs.filter((m) => m.kind === 'draft').length, String(id)).toBe(msgs.filter((m) => m.direction === 'in').length);
    }
  });

  it('stop() waits for a round in flight, and no tick follows', async () => {
    const r = await rig();
    const { deps } = r.t;
    // Every list call hangs until its signal aborts, then answers timeout 20 ms later.
    const real = deps.connectors;
    let calls = 0;
    let settled = 0;
    deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'social' || client === null) return client;
        return {
          ...client,
          call: (name: string, args: unknown, s: AbortSignal) => {
            if (name !== 'list_messages' && name !== 'list_comments') return (client.call as (...a: unknown[]) => unknown)(name, args, s);
            calls += 1;
            return new Promise((resolve) => {
              const done = () => {
                settled += 1;
                resolve({ ok: false, code: 'timeout' });
              };
              // Like a network, it answers a little after the abort, so only a stop() that waits sees it.
              const later = () => setTimeout(done, 20);
              if (s.aborted) later();
              else s.addEventListener('abort', later, { once: true });
            });
          },
        };
      }) as typeof real.forRole,
    };
    const job = startSocialSync(deps, { accountsEveryMs: 20, inboxEveryMs: 20, nudgeMs: 5 });
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) await job.stop();
    });
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(1), { timeout: 4000, interval: 10 });
    await job.stop();
    stopped = true;
    // Every call in flight has answered by the time stop() resolves.
    expect(settled).toBe(calls);
    const after = calls;
    job.nudge(IG);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toBe(after);
    expect(r.db.prepare("SELECT count(*) FROM conversations WHERE channel = 'social'").pluck().get()).toBe(0);
  });
});

describe('the social inbox: the backfill is history (PM consult 51, ruling 2)', () => {
  it('DMs from before routing was turned on are imported with no assistant turn and nothing sent; a new DM gets the chain', async () => {
    const r = await rig();
    updateAccountSettings(r.db, IG, { route_inbox: false }, ADMIN);
    // Two DMs while routing is off, an hour and 30 hours before now, and a comment (the seed also holds a 3-hour and a
    // 30-hour DM). The clock is moved by hand so each carries its own time.
    setClockForTests(() => T0 - 30 * 3_600_000);
    const old30 = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Rusk V.', text: 'Are you open on holidays?' });
    setClockForTests(() => T0 - 3_600_000);
    const old1 = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Sorrel W.', text: 'Do you validate parking?' });
    comment(r, 'Tamsin X.', 'Lovely team, thank you.');
    setClockForTests(() => T0);
    expect(await r.sync()).toEqual({ dms: 0, comments: 0 });

    updateAccountSettings(r.db, IG, { route_inbox: true }, ADMIN);
    const backfill = await r.sync();
    // Imported all the same: the threads and their messages.
    expect(backfill.dms).toBeGreaterThanOrEqual(2);
    const c30 = r.conv(`dm:${IG}:${old30.user_id}`)!;
    const c1 = r.conv(`dm:${IG}:${old1.user_id}`)!;
    expect(r.messages(c30.id).filter((m) => m.direction === 'in').map((m) => m.body)).toEqual(['Are you open on holidays?']);
    expect(r.messages(c1.id).filter((m) => m.direction === 'in').map((m) => m.body)).toEqual(['Do you validate parking?']);
    // History: no backfilled DM reaches the assistant, and nothing is sent.
    const dms = r.db.prepare("SELECT conversation_id FROM social_threads WHERE kind = 'dm'").pluck().all() as number[];
    expect(dms.length).toBe(backfill.dms);
    expect(r.heard().filter((id) => dms.includes(id))).toEqual([]);
    expect(r.db.prepare("SELECT count(*) FROM send_log WHERE channel = 'social'").pluck().get()).toBe(0);

    // A DM that arrives once routing is on gets FD-15's chain: one hand-off to the trigger.
    const fresh = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Umber Y.', text: 'Can I book a cleaning?' });
    expect(await r.sync()).toEqual({ dms: 1, comments: 0 });
    const cf = r.conv(`dm:${IG}:${fresh.user_id}`)!;
    expect(r.heard().filter((id) => id === cf.id)).toHaveLength(1);
    expect(r.heard().filter((id) => id !== cf.id && dms.includes(id))).toEqual([]);
  });
});

describe('the social inbox: a DM from before routing went on is history (PM consult 51, ruling 2)', () => {
  it("the first sync after an account is mirrored imports the seed's DMs as history; a DM after the mirror gets the chain", async () => {
    const r = await rig();
    // The rig mirrored the account at T0; the seed's DMs on it are 30 and 3 hours older. The new one is stamped at T0.
    const seeded = r.mocks.store.list<MockMessage>('social.message').filter((m) => m.account_id === IG);
    expect(seeded.map((m) => (T0 - Date.parse(m.at)) / 3_600_000).sort((a, b) => b - a)).toEqual([30, 3]);
    const fresh = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Pell T.', text: 'Do you see kids on Saturdays?' });
    expect(await r.sync()).toEqual({ dms: 3, comments: expect.any(Number) });
    const old = seeded.map((m) => r.conv(`dm:${IG}:${m.user_id}`)!.id);
    expect(r.heard().filter((id) => old.includes(id))).toEqual([]);
    const c = r.conv(`dm:${IG}:${fresh.user_id}`)!;
    expect(r.heard().filter((id) => id === c.id)).toHaveLength(1);
  });

  it("after a reconnect, the backfill's DMs are history; a DM after it gets the chain", async () => {
    const r = await rig();
    const signal = new AbortController().signal;
    await r.sync();
    // One DM between the last sync and the reconnect, an hour later; the reconnect an hour after that.
    setClockForTests(() => T0 + 3_600_000);
    const between = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Rusk V.', text: 'Are you open on holidays?' });
    setClockForTests(() => T0 + 2 * 3_600_000);
    await disconnectAccount(r.t.deps, IG, ADMIN, signal);
    await connectAccount(r.t.deps, IG, ADMIN, signal);
    expect(await r.sync()).toMatchObject({ dms: 1 });
    const cb = r.conv(`dm:${IG}:${between.user_id}`)!;
    expect(r.messages(cb.id).filter((m) => m.direction === 'in').map((m) => m.body)).toEqual(['Are you open on holidays?']);
    expect(r.heard().filter((id) => id === cb.id)).toEqual([]);

    // Stamped at the reconnect's own time: new.
    const fresh = simulateMessage(r.mocks.ctx, { account_id: IG, user_name: 'Umber Y.', text: 'Can I book a cleaning?' });
    expect(await r.sync()).toEqual({ dms: 1, comments: 0 });
    const cf = r.conv(`dm:${IG}:${fresh.user_id}`)!;
    expect(r.heard().filter((id) => id === cf.id)).toHaveLength(1);
    expect(r.heard().filter((id) => id === cb.id)).toEqual([]);
  });
});
