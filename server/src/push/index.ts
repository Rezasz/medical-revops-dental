import webpush from 'web-push';
import type { Notifier, PushMessage, PushRecipient, SessionUser } from '../contracts.js';
import {
  dropPushEndpoint,
  ensureVapidKeys,
  getAgent,
  listPushSubscriptions,
  type Db,
  type PushSubscriptionRow,
  type VapidKeys,
} from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { inboxCounts } from '../inbox/queries.js';

// The server POSTs to whatever URL a browser hands it, so only real push services are accepted.
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.notify.windows.com'];

const SEND_TIMEOUT_MS = 10_000;
const TTL_SECONDS = 24 * 3600;
const BODY_MAX = 200;

/** https on a known push service, default port, no credentials in the URL. */
export function allowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

/** Only the host is safe to log: the endpoint path is a capability for that device. */
function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid';
  }
}

export function vapidKeys(db: Db): VapidKeys {
  return ensureVapidKeys(db, () => webpush.generateVAPIDKeys());
}

export interface PushSend {
  sub: PushSubscriptionRow;
  payload: string;
  vapid: VapidKeys & { subject: string };
}

/** Rejects with an error carrying statusCode when the push service refuses. Seam for tests. */
export type PushTransport = (send: PushSend) => Promise<void>;

export const webPushTransport: PushTransport = async ({ sub, payload, vapid }) => {
  await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
    vapidDetails: vapid,
    TTL: TTL_SECONDS,
    urgency: 'high',
    timeout: SEND_TIMEOUT_MS,
  });
};

function statusOf(err: unknown): number | null {
  const code = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : null;
}

/** Whose devices a signed-in user's push rows belong to: the owner's are `admin`, a staff member's their own. */
export function pushRecipientOf(user: SessionUser): PushRecipient {
  return user.kind === 'owner' ? { role: 'admin' } : { role: 'agent', agent_id: user.staff_id };
}

/**
 * The count a user's app icon shows: their open inbox items, Mine plus Unassigned (FD-24's counts). `staffId` is null
 * for the owner, who holds no conversation, so sees the unassigned ones only.
 */
export function badgeCount(db: Db, staffId: number | null): number {
  const counts = inboxCounts(db, staffId);
  return counts.mine + counts.unassigned;
}

/**
 * The devices a push goes to, grouped by the person whose badge they show (`staffId` null for the owner). An `admin`
 * push reaches the owner's devices and every active staff admin's (FD-6's Q1); an `agent` push, that one person's.
 */
function devicesOf(db: Db, to: PushRecipient): { staffId: number | null; subs: PushSubscriptionRow[] }[] {
  if (to.role === 'agent') return [{ staffId: to.agent_id, subs: listPushSubscriptions(db, to) }];
  const admins = db.prepare("SELECT id FROM agents WHERE role = 'admin' AND active = 1 ORDER BY id").pluck().all() as number[];
  return [
    { staffId: null, subs: listPushSubscriptions(db, to) },
    ...admins.map((id) => ({ staffId: id, subs: listPushSubscriptions(db, { role: 'agent', agent_id: id }) })),
  ];
}

export function createNotifier(deps: AppDeps, transport: PushTransport = webPushTransport): Notifier {
  // VAPID subject must be https: or mailto:; a local http PUBLIC_URL falls back to a placeholder address.
  const subject = () => (deps.env.PUBLIC_URL.startsWith('https://') ? deps.env.PUBLIC_URL : 'mailto:noreply@example.com');

  return {
    async notify(to: PushRecipient, msg: PushMessage): Promise<number> {
      try {
        if (to.role === 'agent' && !getAgent(deps.db, to.agent_id)?.active) return 0;
        const groups = devicesOf(deps.db, to);
        if (groups.every((g) => g.subs.length === 0)) return 0;
        const vapid = { ...vapidKeys(deps.db), subject: subject() };
        let sent = 0;
        for (const { staffId, subs } of groups) {
          if (subs.length === 0) continue;
          // Each person's own count: an admin push is one message to several people.
          const payload = JSON.stringify({ ...msg, body: msg.body.slice(0, BODY_MAX), badge: badgeCount(deps.db, staffId) });
          for (const sub of subs) {
            if (!allowedEndpoint(sub.endpoint)) {
              dropPushEndpoint(deps.db, sub.endpoint);
              continue;
            }
            try {
              await transport({ sub, payload, vapid });
              sent += 1;
            } catch (err) {
              const status = statusOf(err);
              // 404/410: the browser unsubscribed or the subscription expired; it will never work again.
              if (status === 404 || status === 410) dropPushEndpoint(deps.db, sub.endpoint);
              deps.log.warn({ host: hostOf(sub.endpoint), status, err: err instanceof Error ? err.name : 'error' }, 'push not delivered');
            }
          }
        }
        return sent;
      } catch (err) {
        deps.log.error({ err: err instanceof Error ? err.name : 'error' }, 'push notify failed');
        return 0;
      }
    },
  };
}
