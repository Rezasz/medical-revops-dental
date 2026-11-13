// The social channel provider (FD-77, spec §6.3, §6.9): replies to a social thread, a DM or a public comment, through
// the `social` connector's `reply` tool. Only the send gate calls `send`, and this is the one module that names that
// tool. For a comment it runs FD-70's public reply check on the text first, whoever asked for the send (a draft
// approval, a staff reply, the assistant, any later caller): a hit is refused as `blocked`, and the connector is
// never called. The account must be connected with its comments and DMs routed to the inbox. Logs carry nothing here;
// the gate logs the outcome by ids.

import { createHash } from 'node:crypto';
import type { ConnectorErrorCode } from '../connectors/client.js';
import type { ChannelErrorCode } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { publicReplyHits } from '../reputation/draft.js';
import { ChannelError, type ChannelProvider } from './types.js';

/** The practice's side of a social thread: the account is in the address. */
const SOCIAL_FROM = 'social';
const MAX_ADDRESS = 128;
const MAX_REPLY = 2000;
const MAX_KEY = 128;
const SEND_TIMEOUT_MS = 10_000;
const ADDRESS = /^(dm|cm):([A-Za-z0-9_-]{1,40}):([A-Za-z0-9_-]{1,40})$/;

/**
 * A social thread's address: `dm:<account>:<user>` for a DM, `cm:<account>:<top-level comment>` for a comment thread;
 * each id 1 to 40 of A-Z, a-z, 0-9, `_` and `-`, the whole at most 128 characters. Anything else is null.
 */
export function parseSocialAddress(a: string): { kind: 'dm' | 'comment'; account_id: string; ref: string } | null {
  if (typeof a !== 'string' || a.length > MAX_ADDRESS) return null;
  const m = ADDRESS.exec(a);
  if (!m) return null;
  return { kind: m[1] === 'dm' ? 'dm' : 'comment', account_id: m[2] as string, ref: m[3] as string };
}

/** The connector's code as the gate records it: the code is the whole message. */
function channelCodeOf(code: ConnectorErrorCode): ChannelErrorCode {
  switch (code) {
    case 'invalid_args':
    case 'not_found':
      return 'invalid_request';
    // The network refused it: past the 24-hour DM window, or a key it already holds for another reply.
    case 'conflict':
      return 'blocked';
    case 'timeout':
      return 'timeout';
    default:
      return 'unavailable';
  }
}

/** A key the network keeps for one reply: the gate's own send id, else the address and words. */
function keyOf(to: string, body: string, clientRef: string | undefined): string {
  if (clientRef !== undefined && clientRef !== '' && clientRef.length <= MAX_KEY) return clientRef;
  return `msg:${createHash('sha256').update(`${to}\n${body}`).digest('hex')}`;
}

/**
 * `connectors` is read at send time, so the provider uses the registry the app wired; a registry built without one (a
 * test's) has a provider whose every send is unavailable.
 */
export function createSocialProvider(deps: Pick<AppDeps, 'db'> & Partial<Pick<AppDeps, 'connectors'>>, integrationId: number): ChannelProvider {
  return {
    channel: 'social',
    integrationId,
    from: SOCIAL_FROM,
    async send(to, content, opts, signal) {
      const address = parseSocialAddress(to);
      if (!address) throw new ChannelError('invalid_request');
      const body = content.body;
      if (body.trim() === '' || body.length > MAX_REPLY) throw new ChannelError('invalid_request');
      const account = deps.db.prepare('SELECT connected, route_inbox FROM social_accounts WHERE id = ?').get(address.account_id) as
        | { connected: number; route_inbox: number }
        | undefined;
      if (!account || account.connected !== 1 || account.route_inbox !== 1) throw new ChannelError('unavailable');
      // Public words: FD-70's check, on every send to a comment, before anything leaves.
      if (address.kind === 'comment' && publicReplyHits(deps, body, null).length > 0) throw new ChannelError('blocked');
      const client = deps.connectors?.forRole('social') ?? null;
      if (!client) throw new ChannelError('unavailable');
      const target = address.kind === 'comment' ? { kind: 'comment' as const, comment_id: address.ref } : { kind: 'dm' as const, user_id: address.ref };
      const res = await client.call(
        'reply',
        { account_id: address.account_id, target, text: body, idempotency_key: keyOf(to, body, opts?.client_ref) },
        signal ?? AbortSignal.timeout(SEND_TIMEOUT_MS),
      );
      if (!res.ok) throw new ChannelError(channelCodeOf(res.code));
      return { provider_message_id: res.value.id };
    },
  };
}
