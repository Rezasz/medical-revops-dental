import { z } from 'zod';
import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import { REVIEW_PLATFORM_NAMES, REVIEW_TOOLS, ReviewPlatform, type PlatformReview, type ReviewPlatformInfo } from '../../integrations/contracts/reviews.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext, MockModule } from '../app.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';
import { enqueueEvent, MESSAGING_RETRY_DELAYS_MS, newId, startDelivery } from '../messaging/outbox.js';
import { generateReviews, type MockPlatform, type MockReview } from './generate.js';

// The mock review platforms (FD-70, spec §6.2 role `reviews`): an MCP server at /mcp/reviews behind MOCK_REVIEWS_TOKEN
// that lists platforms and reviews and takes the practice's replies, and a signed webhook to the app's connector
// webhook (`/webhooks/connectors/reviews/mock`, MOCK_REVIEWS_WEBHOOK_SECRET) when a review arrives. list_reviews pages
// by the store's own change sequence, so a review that changes (a reply) is listed again. Reset reseeds: the reviews
// posted since boot and every reply the app posted are gone.

export const PLATFORM_KIND = 'reviews.platform';
export const REVIEW_KIND = 'reviews.review';
const REPLY_KEY_KIND = 'reviews.reply_key';
const POLL_MS = 1000;

/** Writes the dataset in one transaction; runs on first boot and after every reset (after the Dentrix module's seed). */
function seedReviews(ctx: MockContext): void {
  const { platforms, reviews } = generateReviews({
    seed: ctx.env.MOCKS_SEED,
    today: ctx.today(),
    zone: ctx.env.MOCKS_TIME_ZONE,
    patients: ctx.store.list<Patient>('patient'),
    appointments: ctx.store.list<Appointment>('appointment'),
  });
  ctx.store.transaction(() => {
    for (const p of platforms) ctx.store.put<MockPlatform>(PLATFORM_KIND, p.key, p);
    for (const r of reviews) ctx.store.put<MockReview>(REVIEW_KIND, r.id, r);
  });
}

function platformOf(ctx: MockContext, key: ReviewPlatform): MockPlatform {
  const p = ctx.store.get<MockPlatform>(PLATFORM_KIND, key);
  if (!p) throw new MockToolError('unavailable', 'the platforms have not been seeded');
  return p;
}

/** The platform as the tools answer: its own average and count over its stored reviews. */
function infoOf(ctx: MockContext, p: MockPlatform, all: readonly MockReview[] = ctx.store.list<MockReview>(REVIEW_KIND)): ReviewPlatformInfo {
  const mine = all.filter((r) => r.platform === p.key);
  const rating = mine.length === 0 ? null : Math.round((mine.reduce((s, r) => s + r.rating, 0) / mine.length) * 10) / 10;
  return { key: p.key, name: REVIEW_PLATFORM_NAMES[p.key], connected: p.connected, rating, review_count: mine.length, public_url: p.public_url, review_url: p.review_url };
}

function setConnected(ctx: MockContext, key: ReviewPlatform, connected: boolean): ReviewPlatformInfo {
  return ctx.store.transaction(() => {
    const p = { ...platformOf(ctx, key), connected };
    ctx.store.put<MockPlatform>(PLATFORM_KIND, key, p);
    // A platform connected again lists its reviews again: each is written anew, so it is a change after any cursor.
    if (connected) for (const r of ctx.store.list<MockReview>(REVIEW_KIND)) if (r.platform === key) ctx.store.put<MockReview>(REVIEW_KIND, r.id, r);
    return infoOf(ctx, p);
  });
}

type Args<N extends keyof typeof REVIEW_TOOLS> = z.output<(typeof REVIEW_TOOLS)[N]['input']>;

const handlers = {
  list_platforms(_args: Args<'list_platforms'>, ctx: MockContext) {
    const all = ctx.store.list<MockReview>(REVIEW_KIND);
    return { platforms: ctx.store.list<MockPlatform>(PLATFORM_KIND).map((p) => infoOf(ctx, p, all)) };
  },

  connect_platform(args: Args<'connect_platform'>, ctx: MockContext) {
    return { platform: setConnected(ctx, args.platform, true) };
  },

  disconnect_platform(args: Args<'disconnect_platform'>, ctx: MockContext) {
    return { platform: setConnected(ctx, args.platform, false) };
  },

  list_reviews(args: Args<'list_reviews'>, ctx: MockContext) {
    const limit = args.limit ?? 200;
    let next = args.since_seq ?? 0;
    const connected = new Set(ctx.store.list<MockPlatform>(PLATFORM_KIND).filter((p) => p.connected).map((p) => p.key));
    const page = new Map<string, PlatformReview>();
    for (const change of ctx.store.changesSince(next, [REVIEW_KIND])) {
      if (page.size >= limit) break;
      next = change.seq;
      const r = ctx.store.get<MockReview>(REVIEW_KIND, change.id);
      if (!r || !connected.has(r.platform)) continue;
      page.delete(r.id);
      page.set(r.id, { id: r.id, seq: change.seq, platform: r.platform, author: r.author, rating: r.rating, body: r.body, posted_at: r.posted_at, reply: r.reply });
    }
    return { reviews: [...page.values()], next_seq: next };
  },

  post_reply(args: Args<'post_reply'>, ctx: MockContext) {
    return ctx.store.transaction(() => {
      const seen = ctx.store.get<{ review_id: string; posted_at: string }>(REPLY_KEY_KIND, args.idempotency_key);
      if (seen) {
        if (seen.review_id !== args.review_id) throw new MockToolError('conflict', 'the idempotency key belongs to another review');
        return { posted_at: seen.posted_at };
      }
      const r = ctx.store.get<MockReview>(REVIEW_KIND, args.review_id);
      if (!r || r.platform !== args.platform) throw new MockToolError('not_found', 'review not found');
      if (!platformOf(ctx, r.platform).connected) throw new MockToolError('unavailable', 'the platform is not connected');
      if (r.reply) throw new MockToolError('conflict', 'the review already has a reply');
      const posted_at = nowIso();
      ctx.store.put<MockReview>(REVIEW_KIND, r.id, { ...r, reply: { body: args.body, at: posted_at } });
      ctx.store.put(REPLY_KEY_KIND, args.idempotency_key, { review_id: r.id, posted_at });
      return { posted_at };
    });
  },
};

function toMockTool<N extends keyof typeof handlers & keyof typeof REVIEW_TOOLS>(name: N): MockTool {
  const def = REVIEW_TOOLS[name];
  const run = handlers[name] as (args: Args<N>, ctx: MockContext) => unknown;
  return {
    name,
    description: def.description,
    input: def.input,
    // Held to the contract's own output schema, so the mock cannot drift from what the app parses.
    handler: (args, ctx) => def.output.parse(run(def.input.parse(args) as Args<N>, ctx)),
  };
}

const TOOLS: readonly MockTool[] = (Object.keys(handlers) as (keyof typeof handlers)[]).map((name) => toMockTool(name));

/** What the simulator's form posts: a new review on a connected platform. */
export const SimulatedReview = z.strictObject({
  platform: ReviewPlatform,
  author: z.string().trim().min(1).max(60),
  rating: z.number().int().min(1).max(5),
  body: z.string().min(1).max(2000).refine((v) => v.trim() !== ''),
});
export type SimulatedReview = z.infer<typeof SimulatedReview>;

export class NotConnectedError extends Error {
  override name = 'NotConnectedError';
}

/** Stores a new review and queues the platform's `review.created` webhook (ids only). */
export function simulateReview(ctx: MockContext, input: SimulatedReview): MockReview {
  return ctx.store.transaction(() => {
    if (!platformOf(ctx, input.platform).connected) throw new NotConnectedError('the platform is not connected');
    const review: MockReview = { id: newId('rv'), platform: input.platform, author: input.author.trim(), rating: input.rating, body: input.body, posted_at: nowIso(), reply: null };
    ctx.store.put<MockReview>(REVIEW_KIND, review.id, review);
    enqueueEvent(ctx, 'reviews', { id: review.id, type: 'review.created', platform: review.platform, at: review.posted_at });
    return review;
  });
}

/** The newest reviews, with their replies, for the simulator's list. */
export function recentReviews(ctx: MockContext, limit: number): (MockReview & { platform_name: string })[] {
  return ctx.store
    .list<MockReview>(REVIEW_KIND)
    .sort((a, b) => b.posted_at.localeCompare(a.posted_at) || b.id.localeCompare(a.id))
    .slice(0, limit)
    .map((r) => ({ ...r, platform_name: REVIEW_PLATFORM_NAMES[r.platform] }));
}

/** Throws MockToolError('unavailable') when the platforms were never seeded (the reviews module is not loaded). */
export function listMockPlatforms(ctx: MockContext): ReviewPlatformInfo[] {
  const { platforms } = handlers.list_platforms({}, ctx);
  if (platforms.length === 0) throw new MockToolError('unavailable', 'the platforms have not been seeded');
  return platforms;
}

/** `retryDelaysMs` and `pollMs` are options so a test need not wait seconds. */
export function createReviewsModule(opts: { retryDelaysMs?: readonly number[]; pollMs?: number } = {}): MockModule {
  return {
    name: 'reviews',
    secrets: ['MOCK_REVIEWS_WEBHOOK_SECRET'],
    seed: seedReviews,
    register(app, ctx) {
      // A store that already holds the platforms keeps what it has; reset reseeds it.
      if (ctx.store.get(PLATFORM_KIND, 'google') === null) seedReviews(ctx);
      mountMcpServer(app, ctx, { path: '/mcp/reviews', name: 'reviews', token: ctx.token('reviews'), tools: TOOLS });
      const delivery = startDelivery(ctx, {
        channels: ['reviews'],
        retryDelaysMs: opts.retryDelaysMs ?? MESSAGING_RETRY_DELAYS_MS,
        pollMs: opts.pollMs ?? POLL_MS,
        webhookSecret: () => ctx.secret('MOCK_REVIEWS_WEBHOOK_SECRET'),
        path: (channel) => `connectors/${channel}/mock`,
      });
      app.addHook('onClose', async () => {
        await delivery.stop();
      });
    },
  };
}

export const reviewsModule: MockModule = createReviewsModule();
