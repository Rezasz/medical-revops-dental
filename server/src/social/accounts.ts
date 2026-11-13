// The practice's social accounts (FD-77, spec §6.9 Connected accounts): the `social` connector's accounts mirrored in
// social_accounts with the app's two toggles, connect and disconnect through the connector, and the label an inbox
// thread from a social account carries. FD-77's inbox and publishing read this mirror; nothing here imports them, so
// the inbox's list can read the label without a cycle. Logs carry account ids and codes only, never a handle.

import { recordAudit, type AuditInput } from '../audit/index.js';
import type { ConversationRow, SocialAccountView } from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { SOCIAL_NETWORK_NAMES, SocialNetwork, type SocialAccount } from '../integrations/contracts/social.js';
import { nowIso, realNowMs } from '../lib/clock.js';

export type SocialErrorStatus = 404 | 409 | 502 | 503;

/** A refusal the routes answer with its code and status; the message is the code. */
export class SocialError extends Error {
  override name = 'SocialError';
  constructor(
    readonly code: string,
    readonly status: SocialErrorStatus,
  ) {
    super(code);
  }
}

interface AccountRow {
  id: string;
  network: string;
  handle: string;
  name: string;
  connected: number;
  followers: number;
  auto_publish: number;
  route_inbox: number;
  comments_seq: number | null;
  messages_seq: number | null;
  routed_at: string | null;
  synced_at: string;
}

const NETWORK_ORDER = Object.keys(SOCIAL_NETWORK_NAMES);
const networkOf = (n: string): SocialNetwork => SocialNetwork.parse(n);
export const networkLabel = (n: string): string => SOCIAL_NETWORK_NAMES[networkOf(n)];

const rowOf = (db: Db, id: string): AccountRow | undefined => db.prepare('SELECT * FROM social_accounts WHERE id = ?').get(id) as AccountRow | undefined;

function viewOf(r: AccountRow): SocialAccountView {
  return {
    id: r.id,
    network: networkOf(r.network),
    network_label: networkLabel(r.network),
    handle: r.handle,
    name: r.name,
    connected: r.connected === 1,
    followers: r.followers,
    auto_publish: r.auto_publish === 1,
    route_inbox: r.route_inbox === 1,
    synced_at: r.synced_at,
  };
}

/** The mirror, in the networks' order. */
export function listAccountViews(db: Db): SocialAccountView[] {
  const rows = db.prepare('SELECT * FROM social_accounts').all() as AccountRow[];
  return rows.map(viewOf).sort((a, b) => NETWORK_ORDER.indexOf(a.network) - NETWORK_ORDER.indexOf(b.network) || a.id.localeCompare(b.id));
}

export function getAccountView(db: Db, id: string): SocialAccountView | null {
  const r = rowOf(db, id);
  return r ? viewOf(r) : null;
}

/** The accounts the inbox sync reads: connected, with comments and DMs routed to the inbox. */
export function routedAccountIds(db: Db): string[] {
  return db.prepare('SELECT id FROM social_accounts WHERE connected = 1 AND route_inbox = 1 ORDER BY id').pluck().all() as string[];
}

/**
 * Writes what the network says of an account into the mirror. A new account, or one that became connected, is routed
 * to the inbox with fresh cursors (so the next sync imports its last 7 days) and routed_at now, on the practice clock
 * (a DM older than it is history); one that is no longer connected has both toggles off. auto_publish is never turned
 * on here.
 */
export function upsertAccount(db: Db, a: SocialAccount): void {
  const at = new Date(realNowMs()).toISOString();
  const before = rowOf(db, a.id);
  if (!before) {
    db.prepare(
      `INSERT INTO social_accounts (id, network, handle, name, connected, followers, auto_publish, route_inbox, routed_at, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(a.id, a.network, a.handle, a.name, a.connected ? 1 : 0, a.followers, a.connected ? 1 : 0, a.connected ? nowIso() : null, at);
    return;
  }
  db.prepare('UPDATE social_accounts SET network = ?, handle = ?, name = ?, connected = ?, followers = ?, synced_at = ? WHERE id = ?').run(
    a.network,
    a.handle,
    a.name,
    a.connected ? 1 : 0,
    a.followers,
    at,
    a.id,
  );
  if (!a.connected) db.prepare('UPDATE social_accounts SET auto_publish = 0, route_inbox = 0 WHERE id = ?').run(a.id);
  else if (before.connected === 0) db.prepare('UPDATE social_accounts SET route_inbox = 1, comments_seq = NULL, messages_seq = NULL, routed_at = ? WHERE id = ?').run(nowIso(), a.id);
}

function client(deps: Pick<AppDeps, 'connectors'>) {
  const c = deps.connectors.forRole('social');
  if (!c) throw new SocialError('no_connector', 503);
  return c;
}

/** The connector's accounts into the mirror. Throws SocialError no_connector or connector_error. */
export async function syncAccounts(deps: Pick<AppDeps, 'db' | 'connectors'>, signal: AbortSignal): Promise<void> {
  const res = await client(deps).call('list_accounts', {}, signal);
  if (!res.ok) throw new SocialError('connector_error', 502);
  tx(deps.db, () => {
    for (const a of res.value.accounts) upsertAccount(deps.db, a);
  });
}

async function setConnected(deps: Pick<AppDeps, 'db' | 'connectors'>, id: string, connected: boolean, actor: AuditInput['actor'], signal: AbortSignal): Promise<SocialAccountView[]> {
  if (!rowOf(deps.db, id)) throw new SocialError('not_found', 404);
  const c = client(deps);
  const res = connected ? await c.call('connect_account', { account_id: id }, signal) : await c.call('disconnect_account', { account_id: id }, signal);
  if (!res.ok) throw new SocialError(res.code === 'not_found' ? 'not_found' : 'connector_error', res.code === 'not_found' ? 404 : 502);
  const a = res.value.account;
  tx(deps.db, () => {
    upsertAccount(deps.db, a);
    recordAudit(deps.db, {
      actor,
      action: connected ? 'social.account_connect' : 'social.account_disconnect',
      target: { kind: 'social_account', id: a.id },
      detail: { account: a.id, network: a.network },
    });
  });
  return listAccountViews(deps.db);
}

/** Connect: the network's connect_account, then the mirror, routed to the inbox with fresh cursors. Admins only (routes). */
export function connectAccount(deps: Pick<AppDeps, 'db' | 'connectors'>, id: string, actor: AuditInput['actor'], signal: AbortSignal): Promise<SocialAccountView[]> {
  return setConnected(deps, id, true, actor, signal);
}

/** Disconnect: the network's disconnect_account, then the mirror with both toggles off. Admins only (routes). */
export function disconnectAccount(deps: Pick<AppDeps, 'db' | 'connectors'>, id: string, actor: AuditInput['actor'], signal: AbortSignal): Promise<SocialAccountView[]> {
  return setConnected(deps, id, false, actor, signal);
}

/**
 * The two toggles of a connected account. Turning routing on clears the cursors, so the next sync imports the last
 * 7 days, and stamps routed_at, so the DMs among them are history; nothing that arrived while it was off is imported
 * before then. Admins only (routes).
 */
export function updateAccountSettings(db: Db, id: string, patch: { auto_publish?: boolean; route_inbox?: boolean }, actor: AuditInput['actor']): SocialAccountView {
  return tx(db, () => {
    const r = rowOf(db, id);
    if (!r) throw new SocialError('not_found', 404);
    if (r.connected !== 1) throw new SocialError('not_connected', 409);
    const auto = patch.auto_publish ?? r.auto_publish === 1;
    const route = patch.route_inbox ?? r.route_inbox === 1;
    db.prepare('UPDATE social_accounts SET auto_publish = ?, route_inbox = ? WHERE id = ?').run(auto ? 1 : 0, route ? 1 : 0, id);
    if (route && r.route_inbox === 0) db.prepare('UPDATE social_accounts SET comments_seq = NULL, messages_seq = NULL, routed_at = ? WHERE id = ?').run(nowIso(), id);
    recordAudit(db, { actor, action: 'social.settings', target: { kind: 'social_account', id }, detail: { account: id, auto_publish: auto, route_inbox: route } });
    return viewOf(rowOf(db, id) as AccountRow);
  });
}

/**
 * A social thread's title in the inbox: the author's display name (the network's public words), then the network and
 * whether it is a comment or a DM: "Jordan K. · Instagram comment", "Jordan K. · Instagram DM". Null for any other
 * conversation, or a social one with no thread row yet.
 */
export function socialThreadLabel(db: Db, c: Pick<ConversationRow, 'id' | 'channel'>): string | null {
  if (c.channel !== 'social') return null;
  const t = db
    .prepare('SELECT t.kind, t.author_name, a.network FROM social_threads t LEFT JOIN social_accounts a ON a.id = t.account_id WHERE t.conversation_id = ?')
    .get(c.id) as { kind: 'dm' | 'comment'; author_name: string; network: string | null } | undefined;
  if (!t) return null;
  const parsed = t.network === null ? null : SocialNetwork.safeParse(t.network);
  const where = parsed?.success ? SOCIAL_NETWORK_NAMES[parsed.data] : 'Social';
  return `${t.author_name} · ${where} ${t.kind === 'dm' ? 'DM' : 'comment'}`;
}

export interface SocialFacts {
  connector: boolean;
  connected: number;
  routed: number;
  posts_week: number;
}

/** Today's "Social accounts" line: an enabled `social` connector, the accounts, and the posts of the last 7 days. */
export function socialFacts(db: Db, now: Date): SocialFacts {
  const connector = db.prepare("SELECT 1 FROM integrations WHERE kind = 'connector' AND role = 'social' AND enabled = 1 LIMIT 1").get() !== undefined;
  const a = db.prepare('SELECT COALESCE(SUM(connected = 1), 0) AS connected, COALESCE(SUM(connected = 1 AND route_inbox = 1), 0) AS routed FROM social_accounts').get() as {
    connected: number;
    routed: number;
  };
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const posts = db.prepare("SELECT COUNT(*) FROM social_posts WHERE state = 'published' AND updated_at >= ?").pluck().get(since) as number;
  return { connector, connected: a.connected, routed: a.routed, posts_week: posts };
}
