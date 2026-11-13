// FD-77's Hide comment against FD-7's mock social networks, the `social` connector seeded from env. The clock is frozen
// on Tuesday 2026-11-10 at 10:00 in Phoenix; the comments are the mock's fictional ones, picked by text.
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY } from '../../test/helpers.js';
import { inboundIdle } from '../channels/inbound.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { startMocks } from '../mocks/harness.js';
import { createSocialModule } from '../mocks/social/module.js';
import type { MockComment } from '../mocks/social/seed.js';
import { syncAccounts } from './accounts.js';
import { syncSocialInbox } from './inbox.js';
import { hideComment } from './moderate.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const IG = 'acct_instagram';

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

describe('hiding a public comment', () => {
  it('hide calls hide_comment once and marks the thread', async () => {
    setClockForTests(() => T0);
    const mocks = await startMocks({ modules: [createSocialModule()] });
    cleanups.push(() => mocks.close());
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_SOCIAL_TOKEN: mocks.token('social'), MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET') });
    const t = await buildTestApp({ env });
    cleanups.push(() => t.cleanup());
    const { db, deps } = t;
    seedConnectorsFromEnv(db, env, parseSettingsKey(TEST_SETTINGS_KEY));
    createTeam(db, { key: 'front_office', name: 'Front office' });
    await syncAccounts(deps, new AbortController().signal);
    await syncSocialInbox(deps, IG, new AbortController().signal);
    expect(await inboundIdle(5000)).toBe(true);
    const staff = { kind: 'staff' as const, id: seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' }).id };
    const calls: string[] = [];
    const forRole = deps.connectors.forRole.bind(deps.connectors);
    deps.connectors.forRole = ((role: Parameters<typeof forRole>[0]) => {
      const client = forRole(role);
      if (!client || role !== 'social') return client;
      return { ...client, call: (tool: string, ...rest: unknown[]) => (calls.push(tool), (client.call as (...a: unknown[]) => unknown)(tool, ...rest)) };
    }) as typeof deps.connectors.forRole;

    const crown = mocks.store.list<MockComment>('social.comment').find((c) => c.text.includes('crown'))!;
    const id = db.prepare("SELECT id FROM conversations WHERE channel = 'social' AND address = ?").pluck().get(`cm:${IG}:${crown.id}`) as number;
    const signal = new AbortController().signal;
    // Two at once: one call; the other is already_hidden.
    const both = await Promise.allSettled([hideComment(deps, id, staff, signal), hideComment(deps, id, staff, signal)]);
    expect(both.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(both.find((s) => s.status === 'rejected')).toMatchObject({ reason: { code: 'already_hidden' } });
    expect(calls).toEqual(['hide_comment']);
    expect(mocks.store.get<MockComment>('social.comment', crown.id)?.hidden).toBe(true);
    expect(db.prepare('SELECT hidden FROM social_threads WHERE conversation_id = ?').pluck().get(id)).toBe(1);
    expect(db.prepare("SELECT body, author_kind FROM conversation_messages WHERE conversation_id = ? AND kind = 'note' AND body LIKE 'Hidden%'").all(id)).toEqual([
      { body: 'Hidden on Instagram', author_kind: 'staff' },
    ]);
    expect(db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'social.comment_hide'").all()).toEqual([
      { actor_kind: 'staff', actor_id: staff.id, target_kind: 'conversation', target_id: String(id), detail: JSON.stringify({ conversation: id }) },
    ]);
    // Again later: already hidden, no call. A DM thread is not a comment.
    await expect(hideComment(deps, id, staff, signal)).rejects.toMatchObject({ code: 'already_hidden' });
    const dm = db.prepare("SELECT conversation_id FROM social_threads WHERE kind = 'dm' LIMIT 1").pluck().get() as number;
    await expect(hideComment(deps, dm, staff, signal)).rejects.toMatchObject({ code: 'not_a_comment' });
    await expect(hideComment(deps, 999_999, staff, signal)).rejects.toMatchObject({ code: 'not_found' });
    expect(calls).toEqual(['hide_comment']);
  });
});
