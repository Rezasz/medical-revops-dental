import { api } from './api';

/** What the Notifications row can offer on this device. */
export type PushState = 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on';

export interface PushEnv {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  /** iPhone/iPad: web push exists only for an app added to the Home Screen (iOS 16.4+) */
  ios: boolean;
  standalone: boolean;
  permission: NotificationPermission | null;
  subscribed: boolean;
}

export function pushState(e: PushEnv): PushState {
  // iOS Safari hides PushManager until the app runs from the Home Screen, so check that first.
  if (e.ios && !e.standalone) return 'needs-install';
  if (!e.hasServiceWorker || !e.hasPushManager || !e.hasNotification) return 'unsupported';
  if (e.permission === 'denied') return 'blocked';
  return e.subscribed && e.permission === 'granted' ? 'on' : 'off';
}

/** VAPID public key (base64url) to the bytes PushManager.subscribe wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function isIos(): boolean {
  // iPadOS reports itself as a Mac; touch points tell them apart.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

async function subscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function readPushState(): Promise<PushState> {
  const hasNotification = 'Notification' in window;
  const env: PushEnv = {
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification,
    ios: isIos(),
    standalone: isStandalone(),
    permission: hasNotification ? Notification.permission : null,
    subscribed: false,
  };
  const early = pushState(env);
  if (early === 'needs-install' || early === 'unsupported' || early === 'blocked') return early;
  return pushState({ ...env, subscribed: (await subscription()) !== null });
}

function toBody(sub: PushSubscription) {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } };
}

/** Must run from a tap: browsers only show the permission prompt for a user gesture. */
export async function turnOnPush(): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';
  const { public_key } = await api('GET /api/push/key');
  const reg = await navigator.serviceWorker.ready;
  // A subscription made with another key cannot be reused: subscribe() would throw.
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe().catch(() => false);
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(public_key) });
  await api('POST /api/push/subscribe', { body: toBody(sub) });
  return 'on';
}

export async function turnOffPush(): Promise<PushState> {
  const sub = await subscription();
  if (sub) {
    await api('POST /api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => false);
  }
  return 'off';
}

/** After sign-in: a device that already has a subscription is re-registered to whoever is signed in now. */
export async function syncPush(): Promise<void> {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const sub = await subscription().catch(() => null);
  if (sub) await api('POST /api/push/subscribe', { body: toBody(sub) }).catch(() => {});
}

/** Before sign-out: this device stops getting the signed-out user's notifications. */
export async function forgetPush(): Promise<void> {
  const sub = await subscription().catch(() => null);
  if (sub) await api('POST /api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => {});
}

type BadgeNavigator = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export function setBadge(count: number): void {
  const nav = navigator as BadgeNavigator;
  if (!nav.setAppBadge || !nav.clearAppBadge) return;
  void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge()).catch(() => {});
}
