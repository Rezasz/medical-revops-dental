// Push notifications for Medical RevOps, imported by the generated service worker (vite.config.ts → workbox.importScripts).
// Payload from the server (server/src/push): { title, body, url, tag, badge }.

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const shown = self.registration.showNotification(data.title || 'Medical RevOps', {
    body: data.body || '',
    tag: data.tag || undefined,
    // A newer notification for the same conversation replaces the old one and still alerts.
    renotify: Boolean(data.tag),
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  });
  const nav = self.navigator;
  const badge =
    typeof data.badge === 'number' && nav.setAppBadge
      ? (data.badge > 0 ? nav.setAppBadge(data.badge) : nav.clearAppBadge()).catch(() => {})
      : Promise.resolve();
  event.waitUntil(Promise.all([shown, badge]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  // In-app paths only.
  if (url.origin !== self.location.origin) return;
  const path = url.pathname + url.search;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows[0];
      if (open) {
        await open.focus();
        // The page routes itself (src/main.tsx), so the app does not reload.
        open.postMessage({ type: 'open', path });
        return;
      }
      await self.clients.openWindow(path);
    })(),
  );
});
