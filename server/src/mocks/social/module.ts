import { z } from 'zod';
import { SOCIAL_NETWORK_NAMES, SOCIAL_TOOLS, type SocialAccount, type SocialComment, type SocialMessage } from '../../integrations/contracts/social.js';
import { now, nowIso } from '../../lib/clock.js';
import type { MockContext, MockModule } from '../app.js';
import { MockToolError, mountMcpServer, type MockTool } from '../mcp.js';
import { enqueueEvent, MESSAGING_RETRY_DELAYS_MS, newId, startDelivery } from '../messaging/outbox.js';
import { postUrl, socialSeed, userIdOf, type MockAccount, type MockComment, type MockDmReply, type MockMessage, type MockPost } from './seed.js';

// The mock social networks (FD-77, spec §6.2 role `social`): an MCP server at /mcp/social behind MOCK_SOCIAL_TOKEN that
// lists the practice's accounts, their comments and DMs, publishes posts, replies (in public under a comment, or by DM
// within 24 hours of the user's last message) and hides comments; and a signed webhook to the app's connector webhook
// (`/webhooks/connectors/social/mock`, MOCK_SOCIAL_WEBHOOK_SECRET) when a comment or DM arrives or a post is published.
// list_comments and list_messages page by the store's own change sequence. Reset reseeds: what was written since boot
// is gone. Fictional throughout; nothing here is logged but ids and codes.

export const ACCOUNT_KIND = 'social.account';
export const POST_KIND = 'social.post';
export const COMMENT_KIND = 'social.comment';
export const MESSAGE_KIND = 'social.message';
export const DM_REPLY_KIND = 'social.dm_reply';
const KEY_KIND = 'social.key';
/** Every kind the module writes: a test compares them across a reset. */
export const SOCIAL_KINDS = [ACCOUNT_KIND, POST_KIND, COMMENT_KIND, MESSAGE_KIND, DM_REPLY_KIND, KEY_KIND] as const;

const PRACTICE_NAME = 'Atlantic Dental';
const DM_WINDOW_MS = 24 * 3_600_000;
const POLL_MS = 1000;
const MAX_PAGE = 200;

/** Writes the dataset in one transaction; runs on first boot and after every reset. */
function seedSocial(ctx: MockContext): void {
  const data = socialSeed(now().getTime(), PRACTICE_NAME);
  ctx.store.transaction(() => {
    for (const a of data.accounts) ctx.store.put<MockAccount>(ACCOUNT_KIND, a.id, a);
    for (const p of data.posts) ctx.store.put<MockPost>(POST_KIND, p.id, p);
    for (const c of data.comments) ctx.store.put<MockComment>(COMMENT_KIND, c.id, c);
    for (const m of data.messages) ctx.store.put<MockMessage>(MESSAGE_KIND, m.id, m);
  });
}

function accountOf(ctx: MockContext, id: string): MockAccount {
  const a = ctx.store.get<MockAccount>(ACCOUNT_KIND, id);
  if (!a) throw new MockToolError('not_found', 'account not found');
  return a;
}

function connectedAccount(ctx: MockContext, id: string): MockAccount {
  const a = accountOf(ctx, id);
  if (!a.connected) throw new MockToolError('unavailable', 'the account is not connected');
  return a;
}

const accountView = (a: MockAccount): SocialAccount => ({ id: a.id, network: a.network, handle: a.handle, name: a.name, connected: a.connected, followers: a.followers });

function setConnected(ctx: MockContext, id: string, connected: boolean): SocialAccount {
  return ctx.store.transaction(() => {
    const a = { ...accountOf(ctx, id), connected };
    ctx.store.put<MockAccount>(ACCOUNT_KIND, id, a);
    return accountView(a);
  });
}

/** One key answers once: the first result, or a conflict when it was used for something else. */
function remembered<T extends object>(ctx: MockContext, key: string, same: (seen: T & { owner: string }) => boolean): (T & { owner: string }) | null {
  const seen = ctx.store.get<T & { owner: string }>(KEY_KIND, key);
  if (!seen) return null;
  if (!same(seen)) throw new MockToolError('conflict', 'the idempotency key belongs to another request');
  return seen;
}

/** The top-level comment a comment belongs to: itself, or the one it is under. */
function rootOf(ctx: MockContext, comment: MockComment): MockComment {
  if (comment.parent_id === null) return comment;
  return ctx.store.get<MockComment>(COMMENT_KIND, comment.parent_id) ?? comment;
}

type Args<N extends keyof typeof SOCIAL_TOOLS> = z.output<(typeof SOCIAL_TOOLS)[N]['input']>;

/** A page of one kind's changes on one account, after `since`, oldest change first. */
function pageOf<T extends { id: string; account_id: string }, V>(ctx: MockContext, kind: string, accountId: string, since: number, limit: number, view: (row: T, seq: number) => V) {
  let next = since;
  const page = new Map<string, V>();
  for (const change of ctx.store.changesSince(since, [kind])) {
    if (page.size >= limit) break;
    next = change.seq;
    const row = ctx.store.get<T>(kind, change.id);
    if (!row || row.account_id !== accountId) continue;
    page.delete(row.id);
    page.set(row.id, view(row, change.seq));
  }
  return { items: [...page.values()], next_seq: next };
}

const handlers = {
  list_accounts(_args: Args<'list_accounts'>, ctx: MockContext) {
    return { accounts: ctx.store.list<MockAccount>(ACCOUNT_KIND).map(accountView).sort((a, b) => order(a) - order(b)) };
  },

  connect_account(args: Args<'connect_account'>, ctx: MockContext) {
    return { account: setConnected(ctx, args.account_id, true) };
  },

  disconnect_account(args: Args<'disconnect_account'>, ctx: MockContext) {
    return { account: setConnected(ctx, args.account_id, false) };
  },

  publish_post(args: Args<'publish_post'>, ctx: MockContext) {
    return ctx.store.transaction(() => {
      const key = `post:${args.idempotency_key}`;
      const seen = remembered<{ post_id: string; url: string; published_at: string }>(ctx, key, (s) => s.owner === args.account_id);
      if (seen) return { post_id: seen.post_id, url: seen.url, published_at: seen.published_at };
      const account = connectedAccount(ctx, args.account_id);
      const id = newId('post');
      const post: MockPost = { id, account_id: account.id, text: args.text, visual: args.visual, url: postUrl(account.network, id), published_at: nowIso(), scheduled_at: null };
      ctx.store.put<MockPost>(POST_KIND, id, post);
      ctx.store.put(KEY_KIND, key, { owner: account.id, post_id: id, url: post.url, published_at: post.published_at });
      enqueueEvent(ctx, 'social', { id, type: 'post.published', account_id: account.id, at: post.published_at });
      return { post_id: id, url: post.url, published_at: post.published_at };
    });
  },

  schedule_post(args: Args<'schedule_post'>, ctx: MockContext) {
    return ctx.store.transaction(() => {
      const key = `schedule:${args.idempotency_key}`;
      const seen = remembered<{ post_id: string; scheduled_at: string }>(ctx, key, (s) => s.owner === args.account_id);
      if (seen) return { post_id: seen.post_id, scheduled_at: seen.scheduled_at };
      const account = connectedAccount(ctx, args.account_id);
      const id = newId('post');
      ctx.store.put<MockPost>(POST_KIND, id, { id, account_id: account.id, text: args.text, visual: args.visual, url: postUrl(account.network, id), published_at: args.at, scheduled_at: args.at });
      ctx.store.put(KEY_KIND, key, { owner: account.id, post_id: id, scheduled_at: args.at });
      return { post_id: id, scheduled_at: args.at };
    });
  },

  list_comments(args: Args<'list_comments'>, ctx: MockContext) {
    connectedAccount(ctx, args.account_id);
    const page = pageOf<MockComment, SocialComment>(ctx, COMMENT_KIND, args.account_id, args.since_seq ?? 0, args.limit ?? MAX_PAGE, (c, seq) => ({
      id: c.id,
      seq,
      post_id: c.post_id,
      parent_id: c.parent_id,
      author_id: c.author_id,
      author_name: c.author_name,
      text: c.text,
      at: c.at,
    }));
    return { comments: page.items, next_seq: page.next_seq };
  },

  list_messages(args: Args<'list_messages'>, ctx: MockContext) {
    connectedAccount(ctx, args.account_id);
    const page = pageOf<MockMessage, SocialMessage>(ctx, MESSAGE_KIND, args.account_id, args.since_seq ?? 0, args.limit ?? MAX_PAGE, (m, seq) => ({
      id: m.id,
      seq,
      user_id: m.user_id,
      user_name: m.user_name,
      text: m.text,
      at: m.at,
    }));
    return { messages: page.items, next_seq: page.next_seq };
  },

  reply(args: Args<'reply'>, ctx: MockContext) {
    return ctx.store.transaction(() => {
      const key = `reply:${args.idempotency_key}`;
      const target = args.target.kind === 'comment' ? `comment:${args.target.comment_id}` : `dm:${args.target.user_id}`;
      const seen = remembered<{ id: string; at: string; target: string }>(ctx, key, (s) => s.owner === args.account_id && s.target === target);
      if (seen) return { id: seen.id, at: seen.at };
      const account = connectedAccount(ctx, args.account_id);
      const at = nowIso();
      let id: string;
      if (args.target.kind === 'comment') {
        const under = ctx.store.get<MockComment>(COMMENT_KIND, args.target.comment_id);
        if (!under || under.account_id !== account.id) throw new MockToolError('not_found', 'comment not found');
        const root = rootOf(ctx, under);
        id = newId('cmt');
        ctx.store.put<MockComment>(COMMENT_KIND, id, { id, account_id: account.id, post_id: root.post_id, parent_id: root.id, author_id: account.id, author_name: account.name, text: args.text, at, hidden: false });
      } else {
        const userId = args.target.user_id;
        const last = ctx.store
          .list<MockMessage>(MESSAGE_KIND)
          .filter((m) => m.account_id === account.id && m.user_id === userId)
          .reduce<MockMessage | null>((newest, m) => (newest === null || Date.parse(m.at) > Date.parse(newest.at) ? m : newest), null);
        if (!last) throw new MockToolError('not_found', 'no conversation with that user');
        // The networks' messaging window: a business answers within 24 hours of the user's last message, never later.
        if (now().getTime() - Date.parse(last.at) > DM_WINDOW_MS) throw new MockToolError('conflict', 'window_closed');
        id = newId('dmr');
        ctx.store.put<MockDmReply>(DM_REPLY_KIND, id, { id, account_id: account.id, user_id: userId, text: args.text, at });
      }
      ctx.store.put(KEY_KIND, key, { owner: account.id, target, id, at });
      return { id, at };
    });
  },

  hide_comment(args: Args<'hide_comment'>, ctx: MockContext) {
    return ctx.store.transaction(() => {
      const account = connectedAccount(ctx, args.account_id);
      const c = ctx.store.get<MockComment>(COMMENT_KIND, args.comment_id);
      if (!c || c.account_id !== account.id) throw new MockToolError('not_found', 'comment not found');
      if (!c.hidden) ctx.store.put<MockComment>(COMMENT_KIND, c.id, { ...c, hidden: true });
      return { hidden: true as const, at: nowIso() };
    });
  },
};

const NETWORK_ORDER = Object.keys(SOCIAL_NETWORK_NAMES);
const order = (a: { network: string }): number => NETWORK_ORDER.indexOf(a.network);

function toMockTool<N extends keyof typeof handlers & keyof typeof SOCIAL_TOOLS>(name: N): MockTool {
  const def = SOCIAL_TOOLS[name];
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

// ───────────── the simulator's side ─────────────

const Text = z.string().min(1).max(2000).refine((v) => v.trim() !== '');
const DisplayName = z.string().trim().min(1).max(60);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

/** What the simulator's comment form posts: a comment on a recent post, or a reply under a comment. */
export const SimulatedComment = z.strictObject({ account_id: Id, post_id: Id, parent_id: Id.nullable(), author_name: DisplayName, text: Text });
export type SimulatedComment = z.infer<typeof SimulatedComment>;
/** What the simulator's DM form posts. */
export const SimulatedMessage = z.strictObject({ account_id: Id, user_name: DisplayName, text: Text });
export type SimulatedMessage = z.infer<typeof SimulatedMessage>;

export class NotConnectedError extends Error {
  override name = 'NotConnectedError';
}
export class NoSuchPostError extends Error {
  override name = 'NoSuchPostError';
}

function simAccount(ctx: MockContext, id: string): MockAccount {
  const a = ctx.store.get<MockAccount>(ACCOUNT_KIND, id);
  if (!a?.connected) throw new NotConnectedError('the account is not connected');
  return a;
}

/** Stores a comment by an invented user and queues the network's `comment.created` webhook (ids only). */
export function simulateComment(ctx: MockContext, input: SimulatedComment): MockComment {
  return ctx.store.transaction(() => {
    const account = simAccount(ctx, input.account_id);
    const post = ctx.store.get<MockPost>(POST_KIND, input.post_id);
    if (!post || post.account_id !== account.id) throw new NoSuchPostError('post not found');
    const parent = input.parent_id === null ? null : ctx.store.get<MockComment>(COMMENT_KIND, input.parent_id);
    if (input.parent_id !== null && (!parent || parent.post_id !== post.id)) throw new NoSuchPostError('comment not found');
    const name = input.author_name.trim();
    const comment: MockComment = {
      id: newId('cmt'),
      account_id: account.id,
      post_id: post.id,
      parent_id: parent ? rootOf(ctx, parent).id : null,
      author_id: userIdOf(account.id, name),
      author_name: name,
      text: input.text,
      at: nowIso(),
      hidden: false,
    };
    ctx.store.put<MockComment>(COMMENT_KIND, comment.id, comment);
    enqueueEvent(ctx, 'social', { id: comment.id, type: 'comment.created', account_id: account.id, at: comment.at });
    return comment;
  });
}

/** Stores a DM from an invented user (the same name is the same user) and queues `message.created` (ids only). */
export function simulateMessage(ctx: MockContext, input: SimulatedMessage): MockMessage {
  return ctx.store.transaction(() => {
    const account = simAccount(ctx, input.account_id);
    const name = input.user_name.trim();
    const message: MockMessage = { id: newId('dm'), account_id: account.id, user_id: userIdOf(account.id, name), user_name: name, text: input.text, at: nowIso() };
    ctx.store.put<MockMessage>(MESSAGE_KIND, message.id, message);
    enqueueEvent(ctx, 'social', { id: message.id, type: 'message.created', account_id: account.id, at: message.at });
    return message;
  });
}

export interface SimSocialView {
  accounts: { id: string; network: string; network_name: string; handle: string }[];
  posts: { id: string; account_id: string; network_name: string; text: string; published_at: string; comments: { id: string; parent_id: string | null; author_name: string; text: string; at: string; own: boolean; hidden: boolean }[] }[];
  dms: { account_id: string; network_name: string; user_id: string; user_name: string; messages: { from: 'user' | 'practice'; text: string; at: string }[] }[];
}

const byTime = <T extends { at: string }>(a: T, b: T): number => a.at.localeCompare(b.at);

/**
 * What the simulator's Social tab shows: the connected accounts, their newest posts with every comment (the practice's
 * replies marked), and each DM thread with the practice's replies. Throws MockToolError('unavailable') when the
 * accounts were never seeded (the social module is not loaded).
 */
export function simSocialView(ctx: MockContext, limit: number): SimSocialView {
  const all = ctx.store.list<MockAccount>(ACCOUNT_KIND);
  if (all.length === 0) throw new MockToolError('unavailable', 'the accounts have not been seeded');
  const connected = all.filter((a) => a.connected).sort((a, b) => order(a) - order(b));
  const names = new Map(connected.map((a) => [a.id, SOCIAL_NETWORK_NAMES[a.network]]));
  const comments = ctx.store.list<MockComment>(COMMENT_KIND);
  const posts = ctx.store
    .list<MockPost>(POST_KIND)
    .filter((p) => names.has(p.account_id) && p.scheduled_at === null)
    .sort((a, b) => b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id))
    .slice(0, limit)
    .map((p) => ({
      id: p.id,
      account_id: p.account_id,
      network_name: names.get(p.account_id) ?? '',
      text: p.text,
      published_at: p.published_at,
      comments: comments
        .filter((c) => c.post_id === p.id)
        .sort(byTime)
        .map((c) => ({ id: c.id, parent_id: c.parent_id, author_name: c.author_name, text: c.text, at: c.at, own: c.author_id === c.account_id, hidden: c.hidden })),
    }));
  const threads = new Map<string, SimSocialView['dms'][number]>();
  for (const m of ctx.store.list<MockMessage>(MESSAGE_KIND).filter((x) => names.has(x.account_id)).sort(byTime)) {
    const key = `${m.account_id}:${m.user_id}`;
    const t = threads.get(key) ?? { account_id: m.account_id, network_name: names.get(m.account_id) ?? '', user_id: m.user_id, user_name: m.user_name, messages: [] };
    t.messages.push({ from: 'user', text: m.text, at: m.at });
    threads.set(key, t);
  }
  for (const r of ctx.store.list<MockDmReply>(DM_REPLY_KIND)) threads.get(`${r.account_id}:${r.user_id}`)?.messages.push({ from: 'practice', text: r.text, at: r.at });
  const dms = [...threads.values()].map((t) => ({ ...t, messages: t.messages.sort(byTime) })).sort((a, b) => (b.messages.at(-1)?.at ?? '').localeCompare(a.messages.at(-1)?.at ?? ''));
  return { accounts: connected.map((a) => ({ id: a.id, network: a.network, network_name: SOCIAL_NETWORK_NAMES[a.network], handle: a.handle })), posts, dms };
}

/** `retryDelaysMs` and `pollMs` are options so a test need not wait seconds. */
export function createSocialModule(opts: { retryDelaysMs?: readonly number[]; pollMs?: number } = {}): MockModule {
  return {
    name: 'social',
    secrets: ['MOCK_SOCIAL_WEBHOOK_SECRET'],
    seed: seedSocial,
    register(app, ctx) {
      // A store that already holds the accounts keeps what it has; reset reseeds it.
      if (ctx.store.list(ACCOUNT_KIND).length === 0) seedSocial(ctx);
      mountMcpServer(app, ctx, { path: '/mcp/social', name: 'social', token: ctx.token('social'), tools: TOOLS });
      const delivery = startDelivery(ctx, {
        channels: ['social'],
        retryDelaysMs: opts.retryDelaysMs ?? MESSAGING_RETRY_DELAYS_MS,
        pollMs: opts.pollMs ?? POLL_MS,
        webhookSecret: () => ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET'),
        path: (channel) => `connectors/${channel}/mock`,
      });
      app.addHook('onClose', async () => {
        await delivery.stop();
      });
    },
  };
}

export const socialModule: MockModule = createSocialModule();
