// FD-77's publishing end to end: FD-75's content items, FD-7's mock social networks (and mock Dentrix for the photo
// consent), the `social` connector seeded from env. The clock starts on Tuesday 2026-11-10 at 10:00 in Phoenix and is
// moved by hand. Patients are the mock's fictional ones, chosen by query; the posts are invented.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTestApp, seedAgent, testEnv, TEST_SETTINGS_KEY, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ContentChannel } from '../contracts.js';
import { getItem } from '../content/core.js';
import { createItem, transition } from '../content/store.js';
import { deleteItem as deleteContent, updateItem as updateContent } from '../content/store.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import type { PatientDocument } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createSocialModule } from '../mocks/social/module.js';
import type { MockAccount, MockPost } from '../mocks/social/seed.js';
import { syncAccounts, updateAccountSettings } from './accounts.js';
import { publishDue, publishNow, socialPublisher, startPublishTick } from './publish.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const HOUR = 3_600_000;
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const ADMIN = { kind: 'break_glass' as const, id: null };
const BODY = 'Five small habits for a brighter smile, from our hygiene team.';

let clockMs = T0;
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
  staff: { kind: 'staff'; id: number };
  /** publish_post calls, by account, counted at the registry */
  calls: string[];
  /** an item moved straight to approved, or scheduled at `at` */
  item(channels: ContentChannel[], opts?: { at?: number; patient?: string | null; body?: string }): number;
  tick(): Promise<number>;
  /** the mock's posts with the item's text, by account */
  posted(body?: string): string[];
  auto(account: string, on: boolean): void;
  /** connects or disconnects an account on the network's side only: the app's mirror still thinks it is connected */
  networkConnected(account: string, connected: boolean): void;
  rows(id: number): { account_id: string; state: string; attempts: number; error_code: string | null }[];
}

async function rig(opts: { dentrix?: boolean } = {}): Promise<Rig> {
  clockMs = T0;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: opts.dentrix ? [dentrixModule, createSocialModule()] : [createSocialModule()] });
  cleanups.push(() => mocks.close());
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_SOCIAL_TOKEN: mocks.token('social'),
    MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET'),
    ...(opts.dentrix ? { MOCK_DENTRIX_TOKEN: mocks.token('dentrix') } : {}),
  });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  const { db, deps } = t;
  seedConnectorsFromEnv(db, env, KEY);
  if (opts.dentrix) expect((await runFullSync(deps)).ok).toBe(true);
  await syncAccounts(deps, new AbortController().signal);
  const staff = { kind: 'staff' as const, id: seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' }).id };
  const calls: string[] = [];
  const forRole = deps.connectors.forRole.bind(deps.connectors);
  deps.connectors.forRole = ((role: Parameters<typeof forRole>[0]) => {
    const client = forRole(role);
    if (!client || role !== 'social') return client;
    return {
      ...client,
      call: (tool: string, args: { account_id?: string }, ...rest: unknown[]) => {
        if (tool === 'publish_post') calls.push(args.account_id ?? '');
        return (client.call as (...a: unknown[]) => unknown)(tool, args, ...rest);
      },
    };
  }) as typeof deps.connectors.forRole;
  let n = 0;
  return {
    t,
    db,
    mocks,
    staff,
    calls,
    item(channels, o = {}) {
      n += 1;
      const id = createItem(
        db,
        {
          type: 'social_post',
          title: `Smile tips ${n}`,
          body: o.body ?? BODY,
          visual: 'A toothbrush on a sink',
          channels,
          tags: [],
          featured_patient_id: o.patient ?? null,
          source: 'manual',
          source_ref: null,
          ai: false,
        },
        staff,
      ).id;
      transition(db, id, ['drafting'], 'in_review', {}, staff);
      transition(db, id, ['in_review'], 'approved', {}, staff);
      if (o.at !== undefined) transition(db, id, ['approved'], 'scheduled', { scheduled_for: new Date(o.at).toISOString() }, staff);
      return id;
    },
    tick: () => publishDue(deps, new Date(clockMs), new AbortController().signal),
    posted(body = BODY) {
      return mocks.store
        .list<MockPost>('social.post')
        .filter((p) => p.text === body)
        .map((p) => p.account_id)
        .sort();
    },
    auto(account, on) {
      updateAccountSettings(db, account, { auto_publish: on }, ADMIN);
    },
    networkConnected(account, connected) {
      const a = mocks.store.get<MockAccount>('social.account', account)!;
      mocks.store.put<MockAccount>('social.account', account, { ...a, connected });
    },
    rows(id) {
      return db.prepare('SELECT account_id, state, attempts, error_code FROM social_posts WHERE item_id = ? ORDER BY account_id').all(id) as ReturnType<Rig['rows']>;
    },
  };
}

describe('publishing to social', () => {
  it('a due item on an auto-publish account posts once, even with two ticks at once', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const due = r.item(['instagram'], { at: T0 + HOUR });
    // Approved with no time, and scheduled for later: never the tick's.
    const unscheduled = r.item(['instagram'], { body: 'Approved, waiting for a time.' });
    const later = r.item(['instagram'], { at: T0 + 5 * HOUR, body: 'Scheduled for this afternoon.' });
    clockMs = T0 + 2 * HOUR;
    await Promise.all([r.tick(), r.tick()]);
    expect(r.calls).toEqual(['acct_instagram']);
    expect(r.posted()).toEqual(['acct_instagram']);
    expect(r.rows(due)).toEqual([{ account_id: 'acct_instagram', state: 'published', attempts: 1, error_code: null }]);
    const item = getItem(r.db, due)!;
    expect(item.status).toBe('published');
    expect(item.posts).toEqual([{ account_id: 'acct_instagram', network: 'instagram', state: 'published', url: expect.stringMatching(/^https:\/\/instagram\.demo\//), error_code: null }]);
    expect(r.db.prepare("SELECT actor_kind, detail FROM audit_log WHERE action = 'social.publish'").all()).toEqual([
      { actor_kind: 'system', detail: JSON.stringify({ item: due, account: 'acct_instagram', outcome: 'published' }) },
    ]);
    for (const id of [unscheduled, later]) {
      expect(r.rows(id)).toEqual([]);
      expect(getItem(r.db, id)?.status).not.toBe('published');
    }
    // A later tick posts nothing more.
    await r.tick();
    expect(r.calls).toEqual(['acct_instagram']);
  });

  it('without auto-publish it waits; Publish now posts', async () => {
    const r = await rig();
    const id = r.item(['instagram', 'facebook', 'tiktok'], { at: T0 + HOUR });
    clockMs = T0 + 2 * HOUR;
    await r.tick();
    expect(r.calls).toEqual([]);
    expect(getItem(r.db, id)?.status).toBe('scheduled');

    const item = await publishNow(r.t.deps, id, r.staff, new AbortController().signal);
    expect(r.calls.sort()).toEqual(['acct_facebook', 'acct_instagram']);
    expect(item.status).toBe('published');
    // TikTok is not connected: skipped, with no row.
    expect(item.posts.map((p) => [p.network, p.state])).toEqual([
      ['facebook', 'published'],
      ['instagram', 'published'],
    ]);
    expect(r.db.prepare("SELECT DISTINCT actor_kind, actor_id FROM audit_log WHERE action = 'social.publish'").all()).toEqual([{ actor_kind: 'staff', actor_id: r.staff.id }]);
    // Publish now refuses an item in drafting, and one with no connected account.
    const drafting = r.item(['instagram']);
    transition(r.db, drafting, ['approved'], 'drafting', {}, r.staff);
    await expect(publishNow(r.t.deps, drafting, r.staff, new AbortController().signal)).rejects.toMatchObject({ code: 'bad_status' });
    const nowhere = r.item(['tiktok']);
    await expect(publishNow(r.t.deps, nowhere, r.staff, new AbortController().signal)).rejects.toMatchObject({ code: 'no_accounts' });
    expect(r.calls).toHaveLength(2);
  });

  it('consent gone sends it to needs_consent with nothing posted', async () => {
    const r = await rig({ dentrix: true });
    r.auto('acct_instagram', true);
    // An active mirror patient with no photo consent in the mock.
    const patient = r.db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id LIMIT 1").pluck().get() as string;
    const id = r.item(['instagram'], { at: T0 + HOUR, patient });
    clockMs = T0 + 2 * HOUR;
    await r.tick();
    const item = getItem(r.db, id)!;
    expect([item.status, item.scheduled_for]).toEqual(['needs_consent', null]);
    expect(r.calls).toEqual([]);
    expect(r.rows(id)).toEqual([]);
    expect(r.posted()).toEqual([]);
    expect(r.db.prepare("SELECT detail FROM audit_log WHERE action = 'content.consent_check'").pluck().all()).toEqual([JSON.stringify({ item: id, patient, result: 'needed' })]);
  });

  it('a hit sends it to drafting', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    // The text changed under the approval (an edit straight to the store): it now quotes a price.
    r.db.prepare('UPDATE content_items SET body = ? WHERE id = ?').run('Whitening this month for only $99!', id);
    clockMs = T0 + 2 * HOUR;
    await r.tick();
    const item = getItem(r.db, id)!;
    expect([item.status, item.scheduled_for, item.review_note]).toEqual(['drafting', null, 'Found before publishing: Mentions a price.']);
    expect(item.review_note).not.toContain('99');
    expect(r.calls).toEqual([]);
    expect(r.rows(id)).toEqual([]);
    // Publish now refuses it the same way, from approved.
    const other = r.item(['instagram'], { body: 'Call us at our new number for a free cleaning, $0 down.' });
    await expect(publishNow(r.t.deps, other, r.staff, new AbortController().signal)).rejects.toMatchObject({ code: 'content_unsafe' });
    expect(getItem(r.db, other)?.status).toBe('drafting');
    expect(r.calls).toEqual([]);
  });

  it('it is published when every connected channel has posted', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    r.auto('acct_facebook', true);
    r.networkConnected('acct_facebook', false);
    const id = r.item(['instagram', 'facebook', 'tiktok'], { at: T0 + HOUR });
    clockMs = T0 + 2 * HOUR;
    await r.tick();
    expect(r.rows(id)).toEqual([
      { account_id: 'acct_facebook', state: 'failed', attempts: 1, error_code: 'unavailable' },
      { account_id: 'acct_instagram', state: 'published', attempts: 1, error_code: null },
    ]);
    expect(getItem(r.db, id)?.status).toBe('scheduled');
    r.networkConnected('acct_facebook', true);
    clockMs += 60_000;
    await r.tick();
    expect(r.rows(id).map((p) => [p.account_id, p.state, p.attempts])).toEqual([
      ['acct_facebook', 'published', 2],
      ['acct_instagram', 'published', 1],
    ]);
    expect(r.posted()).toEqual(['acct_facebook', 'acct_instagram']);
    const item = getItem(r.db, id)!;
    expect([item.status, item.published_at]).toEqual(['published', new Date(clockMs).toISOString()]);
  });

  it('a failure retries at most 3 times', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    r.networkConnected('acct_instagram', false);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    clockMs = T0 + 2 * HOUR;
    for (let i = 0; i < 5; i++) {
      await r.tick();
      clockMs += 60_000;
    }
    expect(r.calls).toEqual(['acct_instagram', 'acct_instagram', 'acct_instagram']);
    expect(r.rows(id)).toEqual([{ account_id: 'acct_instagram', state: 'failed', attempts: 3, error_code: 'unavailable' }]);
    const item = getItem(r.db, id)!;
    expect(item.status).toBe('scheduled');
    expect(item.posts).toEqual([{ account_id: 'acct_instagram', network: 'instagram', state: 'failed', url: null, error_code: 'unavailable' }]);
  });

  it('stop() waits for a round in flight, and no tick follows', async () => {
    const r = await rig();
    const { deps } = r.t;
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    const other = r.item(['instagram'], { at: T0 + HOUR, body: 'A second post, due at the same time.' });
    clockMs = T0 + 2 * HOUR;
    // publish_post hangs until its signal aborts, then answers timeout 20 ms later.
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
            if (name !== 'publish_post') return (client.call as (...a: unknown[]) => unknown)(name, args, s);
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
    const job = startPublishTick(deps, 5);
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) await job.stop();
    });
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 4000, interval: 10 });
    await job.stop();
    stopped = true;
    expect(settled).toBe(1);
    // The aborted round recorded its one attempt and started no other item.
    expect([...r.rows(id), ...r.rows(other)]).toEqual([{ account_id: 'acct_instagram', state: 'failed', attempts: 1, error_code: 'timeout' }]);
    clockMs += 60_000;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toBe(1);
  });
});

describe('a public post is never lost (PM consult 51, ruling 3)', () => {
  it('an item holding a published post answers 409 to a delete, by every path to a deletable status, and its row stays', async () => {
    const r = await rig({ dentrix: true });
    r.auto('acct_instagram', true);
    r.auto('acct_facebook', true);
    // Facebook is down on the network's side: Instagram posts, Facebook fails, the item stays scheduled.
    r.networkConnected('acct_facebook', false);
    const signed = new Set(r.mocks.store.list<PatientDocument>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
    const patients = (r.db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id").pluck().all() as string[]).filter((p) => !signed.has(p));
    clockMs = T0 + 2 * HOUR;
    let n = 0;
    for (const path of ['consent gone', 'a hit', 'an edit'] as const) {
      n += 1;
      const patient = patients[n]!;
      const doc = `doc_ruling3_${n}`;
      r.mocks.store.put<PatientDocument>('document', doc, { id: doc, patient_id: patient, kind: 'consent', title: 'Photo and marketing consent', created_on: '2026-11-01' });
      const id = r.item(['instagram', 'facebook'], { at: T0 + HOUR, patient, body: `A partial post, number ${n}.` });
      await r.tick();
      expect(r.rows(id).map((p) => [p.account_id, p.state]), path).toEqual([
        ['acct_facebook', 'failed'],
        ['acct_instagram', 'published'],
      ]);
      if (path === 'consent gone') {
        r.mocks.store.remove('document', doc);
        clockMs += 60_000;
        await r.tick();
        expect(getItem(r.db, id)?.status, path).toBe('needs_consent');
      } else if (path === 'a hit') {
        r.db.prepare('UPDATE content_items SET body = ? WHERE id = ?').run('Whitening this month for only $99!', id);
        clockMs += 60_000;
        await r.tick();
        expect(getItem(r.db, id)?.status, path).toBe('drafting');
      } else {
        const cur = getItem(r.db, id)!;
        updateContent(r.db, id, { type: cur.type, title: cur.title, body: 'Edited after one network posted it.', visual: cur.visual, channels: cur.channels, tags: cur.tags, featured_patient_id: patient, version: cur.version }, r.staff);
        expect(getItem(r.db, id)?.status, path).toBe('drafting');
      }
      let refused: unknown = null;
      try {
        deleteContent(r.db, id, r.staff);
      } catch (err) {
        refused = err;
      }
      expect(refused, path).toMatchObject({ status: 409 });
      expect(r.db.prepare('SELECT count(*) FROM content_items WHERE id = ?').pluck().get(id), path).toBe(1);
      expect(r.rows(id).filter((p) => p.state === 'published').map((p) => p.account_id), path).toEqual(['acct_instagram']);
    }
  });
});

describe('a post that may be public keeps its item (PM consult 52, decision 2)', () => {
  it('a posting row also keeps the item; with only failed rows it deletes, and the rows go with it', async () => {
    const r = await rig();
    const drafting = (title: string) =>
      createItem(r.db, { type: 'social_post', title, body: BODY, visual: null, channels: ['instagram'], tags: [], featured_patient_id: null, source: 'manual', source_ref: null, ai: false }, r.staff).id;
    const row = r.db.prepare("INSERT INTO social_posts (item_id, account_id, state, attempts, error_code, updated_at) VALUES (?, 'acct_instagram', ?, 1, ?, ?)");
    // A call in flight: the network may already have taken it.
    const inFlight = drafting('In flight');
    row.run(inFlight, 'posting', null, new Date(T0).toISOString());
    let refused: unknown = null;
    try {
      deleteContent(r.db, inFlight, r.staff);
    } catch (err) {
      refused = err;
    }
    expect(refused).toMatchObject({ status: 409, code: 'posted' });
    expect(r.db.prepare('SELECT count(*) FROM content_items WHERE id = ?').pluck().get(inFlight)).toBe(1);
    expect(r.rows(inFlight).map((p) => [p.account_id, p.state])).toEqual([['acct_instagram', 'posting']]);

    // Only a failed attempt: nothing went public, so the item deletes and takes its row with it.
    const failed = drafting('Failed once');
    row.run(failed, 'failed', 'unavailable', new Date(T0).toISOString());
    deleteContent(r.db, failed, r.staff);
    expect(r.db.prepare('SELECT count(*) FROM content_items WHERE id = ?').pluck().get(failed)).toBe(0);
    expect(r.rows(failed)).toEqual([]);
  });
});

describe("FD-75's publisher list (PM consult 52, decision 4)", () => {
  it("FD-75's publisher list posts only where auto-publish is on", async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    r.auto('acct_facebook', false);
    const id = r.item(['instagram', 'facebook'], { at: T0 + HOUR });
    clockMs = T0 + 2 * HOUR;
    expect(await socialPublisher.publish(r.t.deps, getItem(r.db, id)!, new AbortController().signal)).toEqual({ ok: true });
    // The tick's reach, as the system: Publish now to every connected account stays a named staff member's act.
    expect(r.calls).toEqual(['acct_instagram']);
    expect(r.rows(id).map((p) => [p.account_id, p.state])).toEqual([['acct_instagram', 'published']]);
    expect(getItem(r.db, id)?.status).toBe('scheduled');
  });
});

describe('a post a dead process left (FD-145)', () => {
  /** A `posting` row written straight into the database: the process that claimed it died before the network answered. */
  const leftPosting = (r: Rig, id: number, attempts: number): void => {
    r.db.prepare("INSERT INTO social_posts (item_id, account_id, state, attempts, updated_at) VALUES (?, 'acct_instagram', 'posting', ?, ?)").run(id, attempts, new Date(T0 + HOUR).toISOString());
  };
  const row = (r: Rig, id: number) =>
    r.db.prepare('SELECT state, attempts, error_code, post_id, updated_at FROM social_posts WHERE item_id = ?').get(id) as {
      state: string;
      attempts: number;
      error_code: string | null;
      post_id: string | null;
      updated_at: string;
    };
  const start = (r: Rig) => {
    const job = startPublishTick(r.t.deps, 5);
    cleanups.push(() => job.stop());
    return job;
  };

  it('a post left posting by a dead process is failed as interrupted at start, then posted by the next tick', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    leftPosting(r, id, 1);
    clockMs = T0 + 2 * HOUR;
    const info = vi.spyOn(r.t.deps.log, 'info');
    start(r);
    // At start, before any tick: failed as interrupted, on the practice clock, with the claim's attempt still counted.
    expect(row(r, id)).toEqual({ state: 'failed', attempts: 1, error_code: 'interrupted', post_id: null, updated_at: new Date(clockMs).toISOString() });
    expect(info).toHaveBeenCalledWith({ count: 1, posts: [{ item: id, account_id: 'acct_instagram' }] }, 'social posts interrupted');
    expect(r.calls).toEqual([]);
    await vi.waitFor(() => expect(row(r, id)?.state).toBe('published'), { timeout: 4000, interval: 10 });
    expect(row(r, id)).toMatchObject({ attempts: 2, error_code: null, post_id: expect.stringMatching(/^post_/) });
    expect(r.calls).toEqual(['acct_instagram']);
    expect(r.posted()).toEqual(['acct_instagram']);
    expect(getItem(r.db, id)?.status).toBe('published');
  });

  it('a post the network took before the crash is not posted twice: the retry carries the first key', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    leftPosting(r, id, 1);
    // The dead process's call: the network took it, and the process died before it saved the answer.
    const key = `post:${id}:acct_instagram`;
    const first = await r.t.deps.connectors.forRole('social')!.call(
      'publish_post',
      { account_id: 'acct_instagram', text: BODY, visual: 'A toothbrush on a sink', idempotency_key: key },
      new AbortController().signal,
    );
    if (!first.ok) throw new Error('the first publish_post failed');
    expect(r.posted()).toEqual(['acct_instagram']);
    clockMs = T0 + 2 * HOUR;
    start(r);
    expect(row(r, id)).toMatchObject({ state: 'failed', attempts: 1, error_code: 'interrupted' });
    await vi.waitFor(() => expect(row(r, id)?.state).toBe('published'), { timeout: 4000, interval: 10 });
    // The retry went out with the same key: the network answered with the first post, and holds that one post only.
    expect(r.calls).toEqual(['acct_instagram', 'acct_instagram']);
    expect(r.posted()).toEqual(['acct_instagram']);
    expect(r.mocks.store.list<MockPost>('social.post').filter((p) => p.text === BODY).map((p) => p.id)).toEqual([first.value.post_id]);
    expect(r.mocks.store.get<{ post_id: string }>('social.key', `post:${key}`)?.post_id).toBe(first.value.post_id);
    expect(row(r, id)).toMatchObject({ state: 'published', attempts: 2, post_id: first.value.post_id });
    expect(getItem(r.db, id)?.status).toBe('published');
  });

  it('a post left posting on its last attempt stays failed', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    leftPosting(r, id, 3);
    clockMs = T0 + 2 * HOUR;
    const job = start(r);
    expect(row(r, id)).toEqual({ state: 'failed', attempts: 3, error_code: 'interrupted', post_id: null, updated_at: new Date(clockMs).toISOString() });
    // Many ticks of 5 ms: none claims it, so it waits for staff.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await job.stop();
    expect(r.calls).toEqual([]);
    expect(row(r, id)).toEqual({ state: 'failed', attempts: 3, error_code: 'interrupted', post_id: null, updated_at: new Date(clockMs).toISOString() });
    expect(getItem(r.db, id)?.status).toBe('scheduled');
  });
});

describe('a tick with nothing to post (FD-145)', () => {
  it('a tick with nothing left to claim reads no consent and writes no audit row', async () => {
    const r = await rig({ dentrix: true });
    r.auto('acct_instagram', true);
    // Facebook's account is connected with auto-publish off: the tick never posts there.
    const signed = new Set(r.mocks.store.list<PatientDocument>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
    const patient = (r.db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id").pluck().all() as string[]).find((p) => !signed.has(p))!;
    r.mocks.store.put<PatientDocument>('document', 'doc_fd145', { id: 'doc_fd145', patient_id: patient, kind: 'consent', title: 'Photo and marketing consent', created_on: '2026-11-01' });
    const reads: string[] = [];
    const forRole = r.t.deps.connectors.forRole.bind(r.t.deps.connectors);
    r.t.deps.connectors.forRole = ((role: Parameters<typeof forRole>[0]) => {
      const client = forRole(role);
      if (!client || role !== 'pms') return client;
      return {
        ...client,
        call: (tool: string, ...rest: unknown[]) => {
          if (tool === 'list_documents') reads.push(tool);
          return (client.call as (...a: unknown[]) => unknown)(tool, ...rest);
        },
      };
    }) as typeof forRole;
    const checks = (id: number): number => r.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'content.consent_check' AND target_id = ?").pluck().get(String(id)) as number;
    clockMs = T0 + 2 * HOUR;

    // Out of attempts: three ticks, each with its consent read, use up Instagram's 3 attempts.
    r.networkConnected('acct_instagram', false);
    const spent = r.item(['instagram', 'facebook'], { at: T0 + HOUR, patient });
    for (let i = 0; i < 3; i++) {
      await r.tick();
      clockMs += 60_000;
    }
    expect(r.rows(spent)).toEqual([{ account_id: 'acct_instagram', state: 'failed', attempts: 3, error_code: 'unavailable' }]);
    expect([reads.length, checks(spent)]).toEqual([3, 3]);
    for (let i = 0; i < 5; i++) {
      await r.tick();
      clockMs += 60_000;
    }
    expect([reads.length, checks(spent)]).toEqual([3, 3]);
    expect(r.calls).toHaveLength(3);
    expect(getItem(r.db, spent)?.status).toBe('scheduled');

    // Every auto-publish account posted, and Facebook waits for a person: one read, then none.
    r.networkConnected('acct_instagram', true);
    const waiting = r.item(['instagram', 'facebook'], { at: T0 + HOUR, patient, body: 'Posted where auto-publish is on.' });
    await r.tick();
    expect(r.rows(waiting).map((p) => [p.account_id, p.state])).toEqual([['acct_instagram', 'published']]);
    expect([reads.length, checks(waiting)]).toEqual([4, 1]);
    for (let i = 0; i < 5; i++) {
      clockMs += 60_000;
      await r.tick();
    }
    expect([reads.length, checks(waiting), checks(spent)]).toEqual([4, 1, 3]);
    expect(getItem(r.db, waiting)?.status).toBe('scheduled');

    // Publish now is a person's act: it reads consent again, and posts to Facebook.
    expect((await publishNow(r.t.deps, waiting, r.staff, new AbortController().signal)).status).toBe('published');
    expect([reads.length, checks(waiting)]).toEqual([5, 2]);
  });

  it('a tick with nothing left to claim still finishes an item whose every post is published', async () => {
    const r = await rig();
    r.auto('acct_instagram', true);
    const id = r.item(['instagram'], { at: T0 + HOUR });
    // The post was saved just before a crash, and the item was never moved.
    r.db
      .prepare("INSERT INTO social_posts (item_id, account_id, state, post_id, url, attempts, updated_at) VALUES (?, 'acct_instagram', 'published', 'post_saved', 'https://instagram.demo/p/post_saved', 1, ?)")
      .run(id, new Date(T0 + HOUR).toISOString());
    clockMs = T0 + 2 * HOUR;
    await r.tick();
    expect(r.calls).toEqual([]);
    const item = getItem(r.db, id)!;
    expect([item.status, item.published_at]).toEqual(['published', new Date(clockMs).toISOString()]);
  });
});
