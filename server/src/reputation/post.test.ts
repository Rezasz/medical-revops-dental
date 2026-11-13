import type { FastifyInstance } from 'fastify';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, makeDeps, seedAgent, testEnv, type TestApp, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import { getConversation } from '../conversations/core.js';
import { REVIEW_REPLY_APPROVAL_SEED, requestApproval } from '../exceptions/approvals.js';
import { getCheck } from '../exceptions/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setDemoOffsetMs } from '../lib/clock.js';
import type { MockModule } from '../mocks/app.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import type { MockReview } from '../mocks/reviews/generate.js';
import { createReviewsModule, REVIEW_KIND } from '../mocks/reviews/module.js';
import { seedWorkflows } from '../workflows/store.js';
import { SIGN_IN_TO_POST, reviewReplyApproval } from './approval.js';
import { dismissReview, postReviewReply, ReviewError } from './post.js';
import { getReviewRow, saveDraft, storeReviewPage } from './store.js';

const T0 = '2026-11-10T17:00:00.000Z';
const CLEAN = 'Thank you for letting us know. We would like to talk with you directly. Please call our office manager.';
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
const apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

/** The reviews module, counting the post_reply calls it receives, whoever sends them (a hook in the module's own scope). */
function countingReviews(): { module: MockModule; count(): number } {
  let n = 0;
  const base = createReviewsModule({ pollMs: 60_000 });
  return {
    count: () => n,
    module: {
      ...base,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const body = req.body as { method?: string; params?: { name?: string } } | undefined;
          if (body?.method === 'tools/call' && body.params?.name === 'post_reply') n += 1;
        });
        return base.register(app, ctx);
      },
    },
  };
}

interface Rig {
  deps: TestDeps;
  env: ReturnType<typeof testEnv>;
  mocks: RunningMocks;
  posts(): number;
  /** the mock's 2★ review of the last days, stored in the app with a clean draft and its approval item */
  low: number;
  staff: { id: number };
  app: TestApp | null;
}

async function rig(opts: { app?: boolean } = {}): Promise<Rig> {
  restore = freezeClock(T0);
  const counter = countingReviews();
  const mocks = await startMocks({ modules: [counter.module] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_REVIEWS_TOKEN: mocks.token('reviews') });
  const app = opts.app ? await buildTestApp({ env }) : null;
  if (app) apps.push(app);
  const deps = app ? app.deps : makeDeps({ env }).deps;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(deps.db, 'atlantic', [REVIEW_REPLY_APPROVAL_SEED]);
  const fresh = mocks.store
    .list<MockReview>(REVIEW_KIND)
    .filter((r) => r.reply === null)
    .sort((a, b) => b.posted_at.localeCompare(a.posted_at))
    .slice(0, 3);
  const { added } = storeReviewPage(deps.db, fresh.map((r, i) => ({ ...r, seq: i + 1 })), 3);
  const low = added[fresh.findIndex((r) => r.rating === 2)] as number;
  saveDraft(deps.db, low, { body: CLEAN, source: 'template' });
  requestApproval(deps.db, 'review_reply', { ref: String(low), title: '2★ review on Google', patient_id: null, preview: [] }, { kind: 'system' });
  const staff = seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
  return { deps, env, mocks, posts: counter.count, low, staff, app };
}

const refusal = async (p: Promise<unknown>): Promise<ReviewError> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ReviewError);
  return err as ReviewError;
};
const itemOf = (r: Rig) => getCheck(r.deps.db, 'review_reply_approval', `review_reply:${r.low}`)!;

describe('posting a public reply', () => {
  it('an unsafe body is refused with its hits and the connector is not called', async () => {
    const r = await rig();
    const me = { kind: 'staff' as const, id: r.staff.id };
    // The stored draft is clean; the body being posted is not.
    const unsafe = 'Sorry about your crown, Odo will refund the $120 copay.';
    const err = await refusal(postReviewReply(r.deps, r.low, unsafe, me, 'c1', AbortSignal.timeout(5000)));
    expect([err.code, err.status]).toEqual(['reply_unsafe', 400]);
    expect(err.hits.map((h) => h.key)).toEqual(expect.arrayContaining(['treatment', 'billing', 'staff_name', 'amount']));
    expect(err.hits.find((h) => h.key === 'amount')?.label).toBe('Mentions a price');
    expect(r.posts()).toBe(0);
    expect(r.deps.db.prepare('SELECT COUNT(*) FROM review_posts').pluck().get()).toBe(0);
    expect(getReviewRow(r.deps.db, r.low)?.reply_body).toBeNull();

    // A clean body posts once, as the staff member, and closes the item; a second post is already_replied.
    const view = await postReviewReply(r.deps, r.low, `  ${CLEAN}  `, me, 'c2', AbortSignal.timeout(5000));
    expect(view).toMatchObject({ state: 'replied', reply: { body: CLEAN, by: 'app', staff_name: 'Odo Quarry' } });
    expect(r.posts()).toBe(1);
    expect(getConversation(r.deps.db, itemOf(r).conversation_id!)?.status).toBe('resolved');
    expect(r.deps.db.prepare("SELECT detail FROM audit_log WHERE action = 'review.reply_post'").pluck().all()).toEqual([
      JSON.stringify({ review: r.low, platform: 'google' }),
    ]);
    expect((await postReviewReply(r.deps, r.low, CLEAN, me, 'c2', AbortSignal.timeout(5000))).state).toBe('replied');
    expect((await refusal(postReviewReply(r.deps, r.low, CLEAN, me, 'c3', AbortSignal.timeout(5000)))).code).toBe('already_replied');
    expect(r.posts()).toBe(1);
  });

  it('two posts at once call post_reply once', async () => {
    const r = await rig();
    const start = new Int32Array(new SharedArrayBuffer(4));
    const other = seedAgent(r.deps.db, { first_name: 'Vela', last_name: 'Strand' });
    const workers = [r.staff.id, other.id].map(
      (staffId, i) =>
        new Worker(new URL('./post.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: r.deps.db.name, clock: Date.parse(T0), env: r.env, reviewId: r.low, body: CLEAN, staffId, clientRef: `race${i}`, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ state?: string; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (msg: unknown) => {
            if (msg !== 'ready') resolve(msg as { state?: string; error?: string });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);
    expect(results.filter((x) => x.state === 'replied')).toHaveLength(1);
    expect(results.map((x) => x.error).filter(Boolean)).toEqual([expect.stringMatching(/^(post_in_progress|already_replied)$/)]);
    expect(r.posts()).toBe(1);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'review.reply_post'").pluck().get()).toBe(1);
  });

  it('a platform error leaves the post retryable', async () => {
    const r = await rig();
    const me = { kind: 'staff' as const, id: r.staff.id };
    const real = r.deps.connectors;
    let fail = true;
    r.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'reviews' || client === null) return client;
        return { ...client, call: async (...args: Parameters<typeof client.call>) => (fail ? { ok: false, code: 'unavailable' } : client.call(...args)) };
      }) as typeof real.forRole,
    };
    const err = await refusal(postReviewReply(r.deps, r.low, CLEAN, me, 'c1', AbortSignal.timeout(5000)));
    expect([err.code, err.status, err.connectorCode]).toEqual(['platform_error', 502, 'unavailable']);
    expect(r.deps.db.prepare('SELECT state FROM review_posts WHERE review_id = ?').pluck().get(r.low)).toBe('failed');
    expect(getReviewRow(r.deps.db, r.low)?.reply_body).toBeNull();
    expect(itemOf(r).state).toBe('pending');
    fail = false;
    expect((await postReviewReply(r.deps, r.low, CLEAN, me, 'c1', AbortSignal.timeout(5000))).state).toBe('replied');
    expect(r.posts()).toBe(1);
    expect(r.deps.db.prepare('SELECT state FROM review_posts WHERE review_id = ?').pluck().get(r.low)).toBe('posted');
  });

  it('the approval kind posts the stored draft as the staff member, and its decline dismisses', async () => {
    const r = await rig();
    expect(reviewReplyApproval).toMatchObject({ kind: 'review_reply', workflow_key: 'review_reply_approval', due: { hours: 24 } });
    const res = await reviewReplyApproval.approve(r.deps, String(r.low), { kind: 'staff', id: r.staff.id }, AbortSignal.timeout(5000));
    expect(res).toEqual({ ok: true, outcome: 'posted' });
    expect(getReviewRow(r.deps.db, r.low)).toMatchObject({ reply_body: CLEAN, reply_by: 'app', reply_staff_id: r.staff.id });
    expect(r.posts()).toBe(1);

    const other = r.deps.db.prepare('SELECT id FROM reviews WHERE id != ? AND reply_body IS NULL ORDER BY id LIMIT 1').pluck().get(r.low) as number;
    requestApproval(r.deps.db, 'review_reply', { ref: String(other), title: '5★ review on Facebook', patient_id: null, preview: [] }, { kind: 'system' });
    await reviewReplyApproval.decline(r.deps, String(other), null, { kind: 'staff', id: r.staff.id });
    expect(getReviewRow(r.deps.db, other)?.dismissed_at).toBe(T0);
    expect(getCheck(r.deps.db, 'review_reply_approval', `review_reply:${other}`)?.state).toBe('cleared');
    expect(() => dismissReview(r.deps.db, r.low, { kind: 'staff', id: r.staff.id })).toThrow('already_replied');
    expect(SIGN_IN_TO_POST).toBe('Sign in as yourself to post a public reply.');
  });

  it('the owner gets 403; the approval kind refuses a non-staff actor', async () => {
    const r = await rig({ app: true });
    const { app } = r.app!;
    const owner = authCookie(app, r.deps.db, { kind: 'owner' });
    const staff = authCookie(app, r.deps.db, { kind: 'staff', staff_id: r.staff.id, role: 'staff' });
    const post = (cookie: string) =>
      app.inject({ method: 'POST', url: `/api/reviews/${r.low}/reply`, headers: { cookie }, payload: { body: CLEAN, client_ref: 'web1' } });
    const refused = await post(owner);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: 'forbidden' });

    // The approval item's Approve route is open to the owner; the kind refuses, and the item stays with its sentence.
    const item = itemOf(r);
    const approve = await app.inject({ method: 'POST', url: `/api/exceptions/${item.conversation_id}/actions/approve`, headers: { cookie: owner }, payload: {} });
    expect(approve.statusCode).toBe(200);
    expect(approve.json()).toMatchObject({ ok: true, outcome: 'approve_failed' });
    expect(itemOf(r)).toMatchObject({ state: 'pending', data: expect.objectContaining({ approve_message: SIGN_IN_TO_POST }) });
    await expect(postReviewReply(r.deps, r.low, CLEAN, { kind: 'break_glass' }, 'x', AbortSignal.timeout(5000))).rejects.toThrow('forbidden');
    expect(await reviewReplyApproval.approve(r.deps, String(r.low), { kind: 'system' }, AbortSignal.timeout(5000))).toEqual({ ok: false, message: SIGN_IN_TO_POST });
    expect(r.posts()).toBe(0);
    expect(getReviewRow(r.deps.db, r.low)?.reply_body).toBeNull();

    // A staff member posts through the same route, once.
    const ok = await post(staff);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ review: { id: r.low, state: 'replied', reply: { by: 'app', staff_name: 'Odo Quarry' } } });
    expect(r.posts()).toBe(1);
  });

  it('two posts at once call post_reply once while the demo clock is set back', async () => {
    const r = await rig();
    setDemoOffsetMs(-10 * 60_000);
    const other = seedAgent(r.deps.db, { first_name: 'Vela', last_name: 'Strand' });
    const results = await Promise.allSettled([
      postReviewReply(r.deps, r.low, CLEAN, { kind: 'staff', id: r.staff.id }, 'clock-a', AbortSignal.timeout(5000)),
      postReviewReply(r.deps, r.low, CLEAN, { kind: 'staff', id: other.id }, 'clock-b', AbortSignal.timeout(5000)),
    ]);
    expect(results.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(r.posts()).toBe(1);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'review.reply_post'").pluck().get()).toBe(1);
  });

  it.each([
    [10, 6, 'taken'],
    [10, 1, 'post_in_progress'],
    [-10, 6, 'taken'],
    [-10, 1, 'post_in_progress'],
  ] as const)('at a demo offset of %i min, a claim left posting %i real minutes ago is %s', async (offsetMin, ageMin, outcome) => {
    const r = await rig();
    setDemoOffsetMs(offsetMin * 60_000);
    // The first post_reply never answers, as if its process died mid-call: its claim stays `posting`.
    const real = r.deps.connectors;
    let calls = 0;
    r.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (role !== 'reviews' || client === null) return client;
        return { ...client, call: (...args: Parameters<typeof client.call>) => (++calls === 1 ? new Promise<never>(() => {}) : client.call(...args)) };
      }) as typeof real.forRole,
    };
    void postReviewReply(r.deps, r.low, CLEAN, { kind: 'staff', id: r.staff.id }, 'died', AbortSignal.timeout(5000));
    expect(r.deps.db.prepare('SELECT state FROM review_posts WHERE review_id = ?').pluck().get(r.low)).toBe('posting');

    freezeClock(new Date(Date.parse(T0) + ageMin * 60_000).toISOString());
    const other = seedAgent(r.deps.db, { first_name: 'Vela', last_name: 'Strand' });
    const got = await postReviewReply(r.deps, r.low, CLEAN, { kind: 'staff', id: other.id }, 'later', AbortSignal.timeout(5000)).then(
      (v) => v.state,
      (e: unknown) => (e instanceof ReviewError ? `${e.status} ${e.code}` : 'threw'),
    );
    expect({ got, posts: r.posts() }).toEqual(outcome === 'taken' ? { got: 'replied', posts: 1 } : { got: '409 post_in_progress', posts: 0 });
  });
});
