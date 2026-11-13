import { z } from 'zod';
import { IsoTime } from './mockProvider.js';
import type { PmsTool } from './pms.js';

/**
 * The social networks' role contract (FD-77, spec §6.2 role `social`), shared by the mock networks and the app's
 * connector. Every tool has FD-9's `PmsTool` shape. In the app, `publish_post` is called only by `social/publish.ts`,
 * `reply` only by the social channel provider (behind the send gate and the public reply check), and `hide_comment`
 * only by `social/moderate.ts`. `schedule_post` is the networks' own, and the app never calls it: its clock drives
 * timing, so demo-time jumps and the approval checks hold.
 */

function tool<K extends PmsTool<z.ZodObject, z.ZodType>['kind'], I extends z.ZodObject, O extends z.ZodType>(
  kind: K,
  description: string,
  input: I,
  output: O,
): PmsTool<I, O> & { kind: K } {
  return { kind, input, output, description };
}

/** Equal to CONTENT_CHANNELS' first nine (a test pins it). */
export const SOCIAL_NETWORKS = ['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x', 'pinterest', 'nextdoor'] as const;
export const SocialNetwork = z.enum(SOCIAL_NETWORKS);
export type SocialNetwork = z.infer<typeof SocialNetwork>;

export const SOCIAL_NETWORK_NAMES: Readonly<Record<SocialNetwork, string>> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  google_business: 'Google Business Profile',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  x: 'X',
  pinterest: 'Pinterest',
  nextdoor: 'Nextdoor',
};

/** An account, post, comment or user id: it becomes part of a conversation's address, so it is kept to these characters. */
export const SocialId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const Key = z.string().min(1).max(128);

export const SocialAccount = z.object({
  id: SocialId,
  network: SocialNetwork,
  handle: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  connected: z.boolean(),
  followers: z.number().int().min(0),
});
export type SocialAccount = z.infer<typeof SocialAccount>;

export const SocialComment = z.object({
  id: SocialId,
  /** the network's change sequence: list_comments' since_seq resumes after it */
  seq: z.number().int().min(0),
  post_id: SocialId,
  /** the top-level comment a reply is under; null for a top-level comment */
  parent_id: SocialId.nullable(),
  /** the account's own id when the practice wrote it */
  author_id: SocialId,
  author_name: z.string().min(1).max(100),
  text: z.string().max(10_000),
  at: IsoTime,
});
export type SocialComment = z.infer<typeof SocialComment>;

export const SocialMessage = z.object({
  id: SocialId,
  seq: z.number().int().min(0),
  user_id: SocialId,
  user_name: z.string().min(1).max(100),
  text: z.string().max(10_000),
  at: IsoTime,
});
export type SocialMessage = z.infer<typeof SocialMessage>;

const AccountArg = z.strictObject({ account_id: SocialId });
const Page = { since_seq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(200).optional() };

export const SOCIAL_TOOLS = {
  list_accounts: tool('read', 'List every account of the practice on each network, whether it is connected, and its followers.', z.strictObject({}), z.object({ accounts: z.array(SocialAccount) })),
  connect_account: tool('write', 'Connect an account, so the app may read and post on it.', AccountArg, z.object({ account: SocialAccount })),
  disconnect_account: tool('write', 'Disconnect an account.', AccountArg, z.object({ account: SocialAccount })),
  publish_post: tool(
    'write',
    'Publish a post on a connected account now. The same idempotency key answers the first result.',
    z.strictObject({ account_id: SocialId, text: z.string().min(1).max(2200), visual: z.string().max(300).nullable(), idempotency_key: Key }),
    z.object({ post_id: SocialId, url: z.url().max(500), published_at: IsoTime }),
  ),
  schedule_post: tool(
    'write',
    "Schedule a post on a connected account for a later time, on the network's own clock.",
    z.strictObject({ account_id: SocialId, text: z.string().min(1).max(2200), visual: z.string().max(300).nullable(), at: IsoTime, idempotency_key: Key }),
    z.object({ post_id: SocialId, scheduled_at: IsoTime }),
  ),
  list_comments: tool(
    'read',
    "Comments on a connected account's posts that changed after since_seq, oldest change first, the practice's own included.",
    z.strictObject({ account_id: SocialId, ...Page }),
    z.object({ comments: z.array(SocialComment), next_seq: z.number().int().min(0) }),
  ),
  list_messages: tool(
    'read',
    "Direct messages people sent a connected account after since_seq, oldest first.",
    z.strictObject({ account_id: SocialId, ...Page }),
    z.object({ messages: z.array(SocialMessage), next_seq: z.number().int().min(0) }),
  ),
  reply: tool(
    'write',
    "Reply as the account: in public under a comment, or by direct message to a user (only within 24 hours of the user's last message). The same idempotency key answers the first result.",
    z.strictObject({
      account_id: SocialId,
      target: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('comment'), comment_id: SocialId }), z.strictObject({ kind: z.literal('dm'), user_id: SocialId })]),
      text: z.string().min(1).max(2000),
      idempotency_key: Key,
    }),
    z.object({ id: SocialId, at: IsoTime }),
  ),
  hide_comment: tool(
    'write',
    "Hide a comment on one of the account's posts from public view.",
    z.strictObject({ account_id: SocialId, comment_id: SocialId }),
    z.object({ hidden: z.literal(true), at: IsoTime }),
  ),
};

/**
 * What the networks post to `/webhooks/connectors/social/mock`: ids only, never a name or text. `id` is the comment's,
 * message's or post's id; `event_id` is the event's own, which the webhook remembers to answer a repeat as a duplicate.
 * The handler only nudges the account's sync, which reads the comment or message itself. Strict: a key it does not name
 * is refused (FD-146).
 */
export const SocialWebhookEvent = z.strictObject({
  event_id: z.string().min(1).max(128),
  id: SocialId,
  type: z.enum(['comment.created', 'message.created', 'post.published']),
  account_id: SocialId,
  at: IsoTime,
});
export type SocialWebhookEvent = z.infer<typeof SocialWebhookEvent>;
