import { CLOSED_STATUSES, type PushRecipient } from '../contracts.js';
import { nowIso, parseJson, type Db } from './core.js';

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

// Kept out of AppSettings on purpose: GET /api/settings returns AppSettings, and the private key must not.
const VAPID_KEY = 'vapid_keys';

/** Returns the stored VAPID keys, storing `generate()` first if there are none yet. Concurrent first calls agree. */
export function ensureVapidKeys(db: Db, generate: () => VapidKeys): VapidKeys {
  const read = () => parseJson<VapidKeys | null>(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(VAPID_KEY) as string | undefined, null);
  const existing = read();
  if (existing) return existing;
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run(VAPID_KEY, JSON.stringify(generate()));
  return read()!;
}

function owner(user: PushRecipient): [role: string, agentId: number | null] {
  return user.role === 'agent' ? ['agent', user.agent_id] : ['admin', null];
}

/** One row per endpoint: a browser that re-subscribes under another sign-in now belongs to that user. */
export function savePushSubscription(db: Db, user: PushRecipient, sub: PushSubscriptionRow): void {
  const [role, agentId] = owner(user);
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, role, agent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, role = excluded.role, agent_id = excluded.agent_id`,
  ).run(sub.endpoint, sub.p256dh, sub.auth, role, agentId, nowIso());
}

/** Only the owner's own row: another user cannot switch off someone else's device. */
export function deletePushSubscription(db: Db, user: PushRecipient, endpoint: string): void {
  const [role, agentId] = owner(user);
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND role = ? AND agent_id IS ?').run(endpoint, role, agentId);
}

/** The push service said the subscription is gone (404/410). */
export function dropPushEndpoint(db: Db, endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

export function listPushSubscriptions(db: Db, user: PushRecipient): PushSubscriptionRow[] {
  const [role, agentId] = owner(user);
  return db
    .prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE role = ? AND agent_id IS ? ORDER BY id')
    .all(role, agentId) as PushSubscriptionRow[];
}

const CLOSED_SQL = `(${CLOSED_STATUSES.map((s) => `'${s}'`).join(', ')})`;

/** Admin: open leads flagged "Needs you" or waiting for an agent. Agent: their leads not yet contacted. */
export function badgeCount(db: Db, user: PushRecipient): number {
  if (user.role === 'agent') {
    return db.prepare(`SELECT COUNT(*) FROM leads WHERE agent_id = ? AND status = 'handed_over' AND demo = 0`).pluck().get(user.agent_id) as number;
  }
  return db
    .prepare(`SELECT COUNT(*) FROM leads WHERE demo = 0 AND status NOT IN ${CLOSED_SQL} AND (attention_reason IS NOT NULL OR status = 'needs_agent')`)
    .pluck()
    .get() as number;
}
