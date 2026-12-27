/*
 * Service worker for the installable customer app.
 *
 * Two jobs, and they are deliberately kept together because a page can only be
 * controlled by one worker per scope:
 *
 *   1. **Flutter's own worker** is imported below. It owns the asset cache and
 *      the build id, which is what makes an update atomic: a half-downloaded
 *      build never replaces a working one. Re-implementing that by hand is how
 *      PWAs end up serving a stale `main.dart.js` against a new `index.html`.
 *
 *   2. **What Flutter's worker does not do**: Web Push (a notification has to be
 *      shown by the worker when no tab is open — that is the only path iOS
 *      supports), the click target for that notification, an offline shell for
 *      navigations, and the delivery ack the server needs to stop retrying.
 */
const SHELL_CACHE = 'pishkan-webapp-shell-v1';
const SESSION_CACHE = 'pishkan-webapp-session-v1';
const SHELL_ASSETS = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-180.png'];

importScripts('./flutter_service_worker.js');

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('pishkan-webapp-shell-') && name !== SHELL_CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  // The page hands over the session so a push delivered while no tab is open
  // can still confirm delivery. Signed out → empty string → the copy is dropped.
  if (data.type === 'pishkan:session') event.waitUntil(rememberToken(data.token || ''));
});

/* ------------------------------ session hand-off ------------------------------ */

async function rememberToken(token) {
  try {
    const cache = await caches.open(SESSION_CACHE);
    if (!token) {
      await cache.delete('/session-token');
      return;
    }
    await cache.put('/session-token', new Response(String(token), { headers: { 'content-type': 'text/plain' } }));
  } catch (_) {
    /* An ack is best-effort; never let it break a notification. */
  }
}

async function sessionToken() {
  try {
    const cache = await caches.open(SESSION_CACHE);
    const response = await cache.match('/session-token');
    return response ? (await response.text()).trim() : '';
  } catch (_) {
    return '';
  }
}

/**
 * Tell the server the notice reached this device.
 *
 * `delivered_at` is what ends the retry chain and cancels the SMS escalation, so
 * a device that showed the notice and stayed silent keeps the office chasing a
 * customer who already knows. It needs the bearer token because a PWA on its own
 * subdomain has no cookie session with the API.
 */
async function ack(notificationId) {
  if (!notificationId) return undefined;
  const token = await sessionToken();
  if (!token) return undefined;
  return fetch('/api/notifications/ack', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ ids: [notificationId], channel: 'web' }),
  }).catch(() => undefined);
}

/* ---------------------------------- push ---------------------------------- */

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    try {
      payload = { body: event.data ? event.data.text() : '' };
    } catch (_) {
      payload = {};
    }
  }
  const title = payload.title || 'تک پیشخوان';
  const url = payload.url || '/';
  const options = {
    body: payload.body || '',
    // The server's tag collapses a case's stages into one notice, exactly like
    // the Android tray does; without it every stage stacks up.
    tag: payload.tag || (payload.notificationId ? 'pishkan:' + payload.notificationId : undefined),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    dir: 'rtl',
    lang: 'fa-IR',
    data: { url: url, notificationId: payload.notificationId || null },
  };
  event.waitUntil(
    self.registration
      .showNotification(title, options)
      .then(() => ack(payload.notificationId))
      .catch(() => undefined),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = data.url || '/';
  // The Flutter app routes on its own; a tapped notice hands it the same link
  // shape the Android build receives (e.g. `/app/requests/<id>`).
  const queryUrl = '/?link=' + encodeURIComponent(target);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        // An app already on screen gets the link in-process: reloading the page
        // would drop the customer back to the splash for a notification tap.
        client.postMessage({ type: 'pishkan:link', link: target });
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(queryUrl);
      return undefined;
    })(),
  );
});

/* ------------------------------- navigation ------------------------------- */

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.mode !== 'navigate') return;
  // Never answer an API or download navigation with the app shell: an APK, a
  // delivered PDF or an `/api` JSON must fail as itself, not as HTML.
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (['/api', '/uploads', '/downloads'].some(function (prefix) { return url.pathname === prefix || url.pathname.indexOf(prefix + '/') === 0; })) return;
  event.respondWith(
    (async () => {
      try {
        const network = await fetch(request);
        return network;
      } catch (_) {
        const cache = await caches.open(SHELL_CACHE);
        const cached = (await cache.match('/')) || (await caches.match('index.html'));
        return cached || new Response('<!doctype html><meta charset="utf-8"><title>تک پیشخوان</title><p style="font-family:sans-serif;padding:24px">اتصال اینترنت برقرار نیست.</p>', {
          status: 503,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
    })(),
  );
});
