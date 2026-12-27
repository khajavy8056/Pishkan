/*
 * Service worker for the installable customer app.
 *
 * A page can only be controlled by one worker per scope, so everything this
 * app needs from a worker lives here:
 *
 *   1. **Offline start.** The shell (index, manifest, icons) is precached and
 *      the hashed Flutter bundles are cached as they are used, so an installed
 *      app opens from the home screen with no network instead of a white page.
 *
 *   2. **Web Push.** A notification has to be shown by the worker when no tab
 *      is open — that is the only path iOS supports — plus the click target for
 *      that notification and the delivery ack the server needs to stop retrying.
 *
 * It is deliberately self-contained. Flutter's generated
 * `flutter_service_worker.js` is a tombstone in current Flutter releases: it
 * calls `self.registration.unregister()` on activate. Importing it — which an
 * earlier version of this file did — therefore made the browser throw this
 * worker away moments after it activated, and with it push and offline. Nothing
 * here imports it, and `index.html` never loads Flutter's bootstrap for the same
 * reason.
 */
const VERSION = 'v3';
const SHELL_CACHE = 'pishkan-webapp-shell-' + VERSION;
const ASSET_CACHE = 'pishkan-webapp-assets-' + VERSION;
// Session hand-off is not versioned: a new build must still be able to ack the
// notification that launched it.
const SESSION_CACHE = 'pishkan-webapp-session-v1';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-180.png',
  '/icons/icon-512.png',
];
// Never cached, never answered with the app shell: an API response, an uploaded
// document or a download must fail as itself, and a stale `version.json` would
// hide a new build from the update check.
const BYPASS_PREFIXES = ['/api', '/uploads', '/downloads', '/sw.js', '/version.json'];
// Cached as they are fetched. Both are content-hashed by the build, so a stale
// entry can never be served against a newer index.
const ASSET_PREFIXES = ['/assets/', '/canvaskit/', '/icons/', '/splash/'];

function bypassesCache(pathname) {
  return BYPASS_PREFIXES.some(function (prefix) {
    return pathname === prefix || pathname.indexOf(prefix + '/') === 0;
  });
}

function isStaticAsset(pathname) {
  if (ASSET_PREFIXES.some(function (prefix) { return pathname.indexOf(prefix) === 0; })) return true;
  return /\.(js|wasm|json|css|png|jpg|jpeg|svg|webp|woff2?|ttf)$/.test(pathname);
}

// The entry scripts keep their names between builds, so serving them from cache
// first shows yesterday's app for one load after every deploy — and a preview
// that is supposed to prove a fix would keep proving the old bug. They are
// small: ask the network, fall back to the cache when offline.
function isEntryScript(pathname) {
  return pathname === '/main.dart.js' || pathname === '/flutter.js' || pathname === '/flutter_bootstrap.js';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // One missing optional file must not fail the whole install: addAll is
      // all-or-nothing and a single 404 would leave the app with no worker.
      await Promise.all(
        SHELL_ASSETS.map((url) => cache.add(url).catch(() => undefined)),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => (name.indexOf('pishkan-webapp-shell-') === 0 || name.indexOf('pishkan-webapp-assets-') === 0))
          .filter((name) => name !== SHELL_CACHE && name !== ASSET_CACHE)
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

/** Network-first: a navigation must always try for the freshest shell. */
async function navigationResponse(request) {
  try {
    return await fetch(request);
  } catch (_) {
    const cache = await caches.open(SHELL_CACHE);
    const cached = (await cache.match('/')) || (await cache.match('/index.html')) || (await caches.match('index.html'));
    return cached || new Response('<!doctype html><meta charset="utf-8"><title>تک پیشخوان</title><p style="font-family:sans-serif;padding:24px">اتصال اینترنت برقرار نیست.</p>', {
      status: 503,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }
}

/** Network-first for the entry scripts, with the cached copy for offline. */
async function entryResponse(request) {
  const cache = await caches.open(ASSET_CACHE);
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') {
      cache.put(request, fresh.clone()).catch(() => undefined);
    }
    return fresh;
  } catch (_) {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response('', { status: 504, statusText: 'offline' });
  }
}

/** Cache-first with a background refresh: the bundles are content-hashed. */
async function assetResponse(request, url) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      // `response.ok` alone would cache a 206 or an opaque error page.
      if (response && response.status === 200 && response.type === 'basic') {
        cache.put(request, response.clone()).catch(() => undefined);
      }
      return response;
    })
    .catch(() => undefined);
  if (cached) return cached;
  const fresh = await network;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'offline' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (bypassesCache(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigationResponse(request));
    return;
  }
  if (isEntryScript(url.pathname)) {
    event.respondWith(entryResponse(request));
    return;
  }
  if (isStaticAsset(url.pathname)) {
    event.respondWith(assetResponse(request, url));
  }
});
