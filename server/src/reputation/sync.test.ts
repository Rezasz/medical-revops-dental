import type { FastifyInstance } from 'fastify';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { REVIEW_REPLY_APPROVAL_SEED } from '../exceptions/approvals.js';
import { getCheck } from '../exceptions/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { PlatformReview } from '../integrations/contracts/reviews.js';
import type { MockModule } from '../mocks/app.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import type { MockReview } from '../mocks/reviews/generate.js';
import { createReviewsModule, REVIEW_KIND, simulateReview } from '../mocks/reviews/module.js';
import { seedWorkflows } from '../workflows/store.js';
import { reputationSummary } from './store.js';
import { nudgeReviewSync, startReviewSync, syncReviews } from './sync.js';

const T0 = '2026-11-10T17:00:00.000Z';
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
afterEach(async () => {
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

/** The reviews module, counting each tool call it receives by name (a hook in the module's own scope). */
function countingReviews(): { module: MockModule; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  const base = createReviewsModule({ pollMs: 60_000 });
  return {
    calls,
    module: {
      ...base,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const body = req.body as { method?: string; params?: { name?: string } } | undefined;
          const name = body?.params?.name;
          if (body?.method === 'tools/call' && name) calls.set(name, (calls.get(name) ?? 0) + 1);
        });
        return base.register(app, ctx);
      },
    },
  };
}

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  calls: Map<string, number>;
  items(): { id: number; ref: string; state: string; conversation_id: number | null }[];
  count(sql: string): number;
}

async function rig(opts: { connector?: boolean } = {}): Promise<Rig> {
  restore = freezeClock(T0);
  const counter = countingReviews();
  const mocks = await startMocks({ modules: [dentrixModule, counter.module] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_REVIEWS_TOKEN: opts.connector === false ? undefined : mocks.token('reviews') });
  const { deps } = makeDeps({ env });
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(deps.db, 'atlantic', [REVIEW_REPLY_APPROVAL_SEED]);
  return {
    deps,
    mocks,
    calls: counter.calls,
    items: () =>
      deps.db.prepare("SELECT id, ref, state, conversation_id FROM exception_checks WHERE check_key = 'review_reply_approval' ORDER BY id").all() as ReturnType<Rig['items']>,
    count: (sql) => deps.db.prepare(sql).pluck().get() as number,
  };
}

const signal = () => AbortSignal.timeout(20_000);

describe('the reviews sync', () => {
  it('a first sync stores 799 reviews and 4 connected platforms', async () => {
    const r = await rig();
    expect(await syncReviews(r.deps, signal())).toEqual({ added: 799, drafted: 3 });
    expect(r.count('SELECT COUNT(*) FROM reviews')).toBe(799);
    expect(r.deps.db.prepare('SELECT key, connected, review_count, rating FROM review_platforms WHERE connected = 1 ORDER BY key').all()).toEqual([
      { key: 'facebook', connected: 1, review_count: 140, rating: 4.8 },
      { key: 'google', connected: 1, review_count: 520, rating: 4.9 },
      { key: 'healthgrades', connected: 1, review_count: 51, rating: 4.7 },
      { key: 'yelp', connected: 1, review_count: 88, rating: 4.4 },
    ]);
    expect(r.count('SELECT COUNT(*) FROM review_platforms')).toBe(9);
    expect(r.count("SELECT COUNT(*) FROM reviews WHERE topics != '[]'")).toBeGreaterThan(700);
    // Only the 3 unreplied reviews of the last days get a draft and an item; older ones get neither.
    expect(r.items().map((i) => i.state)).toEqual(['pending', 'pending', 'pending']);
    expect(r.count("SELECT COUNT(*) FROM reviews WHERE draft_body IS NOT NULL AND draft_source = 'model'")).toBe(3);
    const summary = reputationSummary(r.deps.db, new Date(T0));
    expect(summary).toMatchObject({ connector: true, average: 4.8, total: 799 });
    expect(summary.platforms.map((p) => p.key)).toEqual(['google', 'facebook', 'yelp', 'healthgrades']);
    expect(summary.needs_reply).toBe(r.count('SELECT COUNT(*) FROM reviews WHERE reply_body IS NULL'));
    expect(summary.topics.length).toBeGreaterThan(0);
    // A second sync reads only what changed since: nothing.
    expect(await syncReviews(r.deps, signal())).toEqual({ added: 0, drafted: 0 });
    expect(r.items()).toHaveLength(3);
  });

  it('a new 2★ review gets a draft, one high-priority approval item and an admin push with no name or text', async () => {
    const r = await rig();
    await syncReviews(r.deps, signal());
    const pushes = r.deps.notifier.sent.length;
    const review = simulateReview(r.mocks.ctx, { platform: 'google', author: 'Pell T.', rating: 2, body: 'Zebracake waited an hour and the bill was wrong.' });
    expect(await syncReviews(r.deps, signal())).toEqual({ added: 1, drafted: 1 });
    const row = r.deps.db.prepare('SELECT id, draft_body FROM reviews WHERE external_id = ?').get(review.id) as { id: number; draft_body: string | null };
    expect(row.draft_body).not.toBeNull();
    const item = getCheck(r.deps.db, 'review_reply_approval', `review_reply:${row.id}`)!;
    const conv = getConversation(r.deps.db, item.conversation_id!)!;
    expect(conv).toMatchObject({ priority: 'high', status: 'open', title: '2★ review on Google', patient_id: null });
    expect(item.data.preview).toEqual([
      { label: 'Review', value: 'Zebracake waited an hour and the bill was wrong.' },
      { label: 'Draft reply', value: row.draft_body },
    ]);
    expect(r.deps.notifier.sent.slice(pushes)).toEqual([
      { to: { role: 'admin' }, msg: { title: 'New 2★ review on Google', body: 'A low rating needs a reply and a private follow-up.', url: '/reputation?filter=low', tag: `review:${row.id}` } },
    ]);
    expect(JSON.stringify(r.deps.notifier.sent)).not.toMatch(/Pell|Zebracake/);
    // Again: one item, one push.
    await syncReviews(r.deps, signal());
    expect(r.items()).toHaveLength(4);
    expect(r.deps.notifier.sent.length).toBe(pushes + 1);
    // A 5★ review gets its item at normal priority and no push.
    simulateReview(r.mocks.ctx, { platform: 'yelp', author: 'Pell T.', rating: 5, body: 'Lovely.' });
    await syncReviews(r.deps, signal());
    const five = getConversation(r.deps.db, r.items().at(-1)!.conversation_id!)!;
    expect(five.priority).not.toBe('high');
    expect(r.deps.notifier.sent.length).toBe(pushes + 1);
  });

  it('two syncs at once store each review once and open one item', async () => {
    const r = await rig();
    const [a, b] = await Promise.all([syncReviews(r.deps, signal()), syncReviews(r.deps, signal())]);
    expect(a).toEqual(b);
    expect(r.calls.get('list_platforms')).toBe(1);
    expect(r.count('SELECT COUNT(*) FROM reviews')).toBe(799);
    expect(r.items()).toHaveLength(3);
  });

  it("two processes' syncs store each review once and open one item", async () => {
    const r = await rig();
    const page: PlatformReview[] = r.mocks.store
      .list<MockReview>(REVIEW_KIND)
      .slice(0, 50)
      .map((m, i) => ({ ...m, seq: i + 1, platform: m.platform }));
    const target = page.find((p) => p.platform === 'google')!.id;
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = [0, 1].map(
      () =>
        new Worker(new URL('./sync.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: r.deps.db.name, clock: Date.parse(T0), reviews: page, nextSeq: 50, externalId: target, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ added?: number; item?: number; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (msg: unknown) => {
            if (msg !== 'ready') resolve(msg as { added?: number; item?: number; error?: string });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);
    expect(results.map((x) => x.error ?? null)).toEqual([null, null]);
    expect(results.map((x) => x.added).sort()).toEqual([0, 50]);
    expect(new Set(results.map((x) => x.item)).size).toBe(1);
    expect(r.count('SELECT COUNT(*) FROM reviews')).toBe(50);
    expect(r.items()).toHaveLength(1);
    expect(r.count("SELECT COUNT(*) FROM conversations WHERE ops_type = 'exc_review_reply_approval'")).toBe(1);
  });

  it('a reply made on the platform resolves the item as replied_elsewhere', async () => {
    const r = await rig();
    await syncReviews(r.deps, signal());
    const item = r.items()[0]!;
    const id = Number(item.ref.slice('review_reply:'.length));
    const ext = r.deps.db.prepare('SELECT external_id FROM reviews WHERE id = ?').pluck().get(id) as string;
    const m = r.mocks.store.get<MockReview>(REVIEW_KIND, ext)!;
    r.mocks.store.put<MockReview>(REVIEW_KIND, ext, { ...m, reply: { body: 'Thanks from the platform app.', at: '2026-11-10T16:00:00.000Z' } });
    await syncReviews(r.deps, signal());
    expect(r.deps.db.prepare('SELECT reply_body, reply_by, replied_at FROM reviews WHERE id = ?').get(id)).toEqual({
      reply_body: 'Thanks from the platform app.',
      reply_by: 'platform',
      replied_at: '2026-11-10T16:00:00.000Z',
    });
    expect(getConversation(r.deps.db, item.conversation_id!)?.status).toBe('resolved');
    expect(listEvents(r.deps.db, item.conversation_id!).filter((e) => e.type === 'exception').map((e) => e.detail)).toContainEqual(
      expect.objectContaining({ outcome: 'replied_elsewhere' }),
    );
  });

  it('no reviews connector, no run', async () => {
    const r = await rig({ connector: false });
    expect(await syncReviews(r.deps, signal())).toEqual({ added: 0, drafted: 0 });
    expect(r.calls.size).toBe(0);
    expect(r.count('SELECT COUNT(*) FROM review_sync_state')).toBe(0);
    expect(reputationSummary(r.deps.db, new Date(T0))).toMatchObject({ connector: false, average: null, total: 0, needs_reply: 0, platforms: [] });
    // The job starts and does nothing on each tick; a nudge with no job does nothing.
    nudgeReviewSync();
    const job = startReviewSync(r.deps, 20, 10);
    job.nudge();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await job.stop();
    expect(r.calls.size).toBe(0);
  });

  it('the job syncs at start and after a nudge, and stop waits for a running sync', async () => {
    const r = await rig();
    const job = startReviewSync(r.deps, 3_600_000, 30);
    for (let i = 0; i < 500 && r.items().length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.count('SELECT COUNT(*) FROM reviews')).toBe(799);
    simulateReview(r.mocks.ctx, { platform: 'google', author: 'Pell T.', rating: 1, body: 'No.' });
    nudgeReviewSync();
    nudgeReviewSync();
    for (let i = 0; i < 500 && r.count('SELECT COUNT(*) FROM reviews') < 800; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(r.calls.get('list_platforms')).toBe(2);
    nudgeReviewSync();
    await job.stop();
    // A nudge after stop starts nothing.
    nudgeReviewSync();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(r.calls.get('list_platforms')).toBe(2);
  });
});
