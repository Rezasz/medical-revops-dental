// Push notifications, the notifier and the badge count.


export interface PushKeyResponse {
  /** VAPID public key, base64url: the browser's applicationServerKey */
  public_key: string;
}

/** The browser's PushSubscription.toJSON(); the owner always comes from the session, never the body. */
export interface PushSubscribeRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushUnsubscribeRequest {
  endpoint: string;
}

export interface PushTestResponse {
  /** devices of the signed-in user that accepted the test */
  sent: number;
}

export interface BadgeResponse {
  /** the caller's open inbox items: Mine plus Unassigned (the owner holds none, so sees the unassigned) */
  count: number;
}

/** What a notification shows; url is an in-app path opened on tap. */
export interface PushMessage {
  title: string;
  body: string;
  url: string;
  /** same tag replaces the earlier notification (one per conversation) */
  tag: string;
}

/**
 * Whose devices a push goes to: `admin` is the owner's devices, `agent` one staff member's. Kept in the pre-FD-6 shape
 * the push_subscriptions table stores; routes map a SessionUser onto it.
 */
export type PushRecipient = { role: 'admin' } | { role: 'agent'; agent_id: number };

export interface Notifier {
  /** Sends to every device of that user. Never throws; failures are logged without endpoints or text. */
  notify(to: PushRecipient, msg: PushMessage): Promise<number>;
}

export interface PushApi {
  'GET /api/push/key': { res: PushKeyResponse };
  'POST /api/push/subscribe': { body: PushSubscribeRequest; res: { ok: true } };
  'POST /api/push/unsubscribe': { body: PushUnsubscribeRequest; res: { ok: true } };
  'POST /api/push/test': { res: PushTestResponse };
  'GET /api/badge': { res: BadgeResponse };
}

export const PUSH_ROUTES = [
  'GET /api/push/key',
  'POST /api/push/subscribe',
  'POST /api/push/unsubscribe',
  'POST /api/push/test',
  'GET /api/badge',
] as const satisfies readonly (keyof PushApi)[];
