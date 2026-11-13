// Social (FD-77, spec §6.9 Connected accounts, §6.2 role `social`): the practice's accounts on the nine networks with
// their two toggles, Publish now on approved content, and Hide comment on a public comment's thread. Comments and DMs
// themselves are inbox conversations on the `social` channel. Error bodies carry codes only.

import type { SocialNetwork } from '../integrations/contracts/social.js';
import type { IsoTime } from './common.js';
import type { ContentItem } from './content.js';

export interface SocialAccountView {
  id: string;
  network: SocialNetwork;
  /** "Instagram", "Google Business Profile", … */
  network_label: string;
  handle: string;
  name: string;
  connected: boolean;
  followers: number;
  auto_publish: boolean;
  route_inbox: boolean;
  synced_at: IsoTime;
}

/** The codes a social route answers with, besides `invalid_request`, `not_found`, `unauthorized` and `forbidden`. */
export type SocialErrorCode =
  | 'no_connector'
  | 'not_connected'
  | 'connector_error'
  | 'already_hidden'
  | 'not_a_comment'
  | 'no_accounts'
  | 'bad_status'
  | 'stale'
  | 'consent_missing'
  | 'content_unsafe';

type Id = { params: { id: string } };

export interface SocialApi {
  'GET /api/social/accounts': { res: { connector: boolean; accounts: SocialAccountView[] } };
  'POST /api/social/accounts/:id/connect': Id & { res: { accounts: SocialAccountView[] } };
  'POST /api/social/accounts/:id/disconnect': Id & { res: { accounts: SocialAccountView[] } };
  'PUT /api/social/accounts/:id/settings': Id & { body: { auto_publish?: boolean; route_inbox?: boolean }; res: { account: SocialAccountView } };
  /** Publish now: every connected account among the item's networks, whatever auto-publish says. */
  'POST /api/content/:id/publish': Id & { res: { item: ContentItem } };
  /** `:id` is a conversation: a public comment's thread. */
  'POST /api/social/threads/:id/hide': Id & { res: { ok: true } };
}

export const SOCIAL_ROUTES = [
  'GET /api/social/accounts',
  'POST /api/social/accounts/:id/connect',
  'POST /api/social/accounts/:id/disconnect',
  'PUT /api/social/accounts/:id/settings',
  'POST /api/content/:id/publish',
  'POST /api/social/threads/:id/hide',
] as const satisfies readonly (keyof SocialApi)[];
