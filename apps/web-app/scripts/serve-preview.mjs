#!/usr/bin/env node
/**
 * Local preview server for the built PWA.
 *
 * Serves `build/web` exactly the way the production host does, and proxies
 * `/api`, `/uploads` and `/downloads` to the API — the same contract as
 * `worker/index.js`, so what is tested here is what ships. It also sets the two
 * headers a PWA cannot live without: a `no-cache` service worker and a
 * revalidating `index.html`.
 *
 *   node scripts/serve-preview.mjs [--port 8080] [--api http://127.0.0.1:3000]
 *                                  [--auto-login=09359998877] [--no-auto-login]
 *
 * ## Auto-login (preview only)
 *
 * A customer signs in with an SMS code, and a preview has no phone. With
 * auto-login on (the default) an HTML response is served with a tiny script that
 * asks this server for a session, writes it into the same encrypted storage the
 * app itself uses, and reloads. The app then starts signed in; the login screen
 * and the code are skipped. Nothing of this exists in the build, in
 * `worker/index.js` or in production — it is a handful of lines in this file.
 *
 * The credentials come from the API's own dev path: `sms.provider` must be
 * `console` (the development simulator), which is what makes the server hand the
 * code back instead of sending an SMS. If the provider is a real one, this
 * replies 501 and the preview shows the normal login screen.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'web');
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const port = Number(argOf('--port', process.env.PORT || 8080));
const api = argOf('--api', process.env.API_ORIGIN || 'http://127.0.0.1:3000');
const autoLoginMobile = (() => {
  if (args.includes('--no-auto-login')) return '';
  const inline = args.find((value) => value.startsWith('--auto-login='));
  if (inline) return inline.slice('--auto-login='.length);
  const spaced = argOf('--auto-login', '');
  if (spaced && !spaced.startsWith('--')) return spaced;
  return process.env.PREVIEW_MOBILE || '09300000000';
})();

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error(`No build found at ${root}. Run: flutter build web --release --no-web-resources-cache`);
  process.exit(1);
}

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.symbols': 'text/plain; charset=utf-8',
};

/* --------------------------------- session --------------------------------- */

// One preview session is reused for the life of the token. Minting a new one on
// every load would leave a trail of throwaway customers, and a few wrong codes
// would trip the API's customer captcha policy — which is exactly the "login is
// rejected" a preview should never show.
const sessionFile = path.join(root, '..', '.preview-session.json');

function readSessionFile() {
  try {
    return JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeSessionFile(value) {
  try {
    fs.writeFileSync(sessionFile, JSON.stringify(value));
  } catch (_) {
    /* The preview still works, it just mints a session next time. */
  }
}

async function apiPost(pathname, body) {
  const response = await fetch(new URL(pathname, api), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: api },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function apiGet(pathname, token) {
  const response = await fetch(new URL(pathname, api), {
    headers: { origin: api, authorization: `Bearer ${token}` },
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

/** Returns the stored session when the API still accepts its token. */
async function cachedSession(mobile) {
  const cached = readSessionFile();
  if (!cached || cached.mobile !== mobile || !cached.token) return null;
  const me = await apiGet('/api/auth/me', cached.token).catch(() => null);
  if (!me || me.status !== 200) return null;
  const user = me.json?.data?.user || me.json?.data || cached.user;
  const session = { token: cached.token, user };
  writeSessionFile({ mobile, token: cached.token, user, at: new Date().toISOString() });
  return session;
}

/** Runs the customer OTP path against the dev API and returns a live session. */
async function previewSession(mobile) {
  const cached = await cachedSession(mobile);
  if (cached) return cached;
  // `register` never asks for a captcha and creates the preview customer once;
  // `login` is the path for every later mint of the same number.
  let requested = await apiPost('/api/auth/otp/request', { mobile, kind: 'customer', purpose: 'register' });
  if (!requested.json?.data?.debugCode) {
    requested = await apiPost('/api/auth/otp/request', { mobile, kind: 'customer', purpose: 'login' });
  }
  const code = requested.json?.data?.debugCode;
  if (!code) {
    const error = new Error(
      requested.json?.error?.message ||
        'کد آزمایشی برنگشت؛ در تنظیمات توسعه sms.provider باید console باشد.',
    );
    error.status = 501;
    throw error;
  }
  const verified = await apiPost('/api/auth/otp/customer/verify', { mobile, code });
  const data = verified.json?.data || {};
  if (data.token && data.user) {
    writeSessionFile({ mobile, token: data.token, user: data.user, at: new Date().toISOString() });
    return { token: data.token, user: data.user };
  }
  if (data.flow === 'register' && data.registrationToken) {
    const completed = await apiPost('/api/auth/otp/registration/complete', {
      registrationToken: data.registrationToken,
      fullName: 'مشتری پیش‌نمایش',
    });
    const done = completed.json?.data || {};
    if (done.token && done.user) {
      writeSessionFile({ mobile, token: done.token, user: done.user, at: new Date().toISOString() });
      return { token: done.token, user: done.user };
    }
    const error = new Error('این شماره به تأیید دفتر نیاز دارد و در پیش‌نمایش وارد نمی‌شود.');
    error.status = 409;
    throw error;
  }
  const message = verified.json?.error?.message || 'پاسخ غیرمنتظره از سرویس ورود.';
  const error = new Error(
    /اعتبارسنجی امنیتی/.test(message)
      ? `${message} (پیش‌نمایش برای این شماره چند بار کد اشتباه دیده است؛ با --auto-login=<شمارهٔ دیگر> اجرا کنید یا captcha.customer_mode را در تنظیمات توسعه off بگذارید.)`
      : message,
  );
  error.status = 502;
  throw error;
}

/**
 * Written into the served HTML. It stores the session the way
 * `flutter_secure_storage` does on the web — AES-GCM with a key kept in
 * `localStorage` under `FlutterSecureStorage`, values as `base64(iv).base64(ct)`.
 */
const autoLoginScript = (mobile) => `<script>
(function () {
  var KEY = 'FlutterSecureStorage';
  var TOKEN = KEY + '.pishkan.session.token';
  var USER = KEY + '.pishkan.user.json';
  function b64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return btoa(out);
  }
  function unb64(text) {
    var raw = atob(text), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  (async function () {
    try {
      if (localStorage.getItem(TOKEN)) return;                     // already signed in
      if (sessionStorage.getItem('pishkan.preview.autologin')) return; // one attempt per tab
      sessionStorage.setItem('pishkan.preview.autologin', '1');
      var response = await fetch('/__preview/session', { method: 'POST' });
      var body = await response.json().catch(function () { return {}; });
      if (!response.ok || !body.token) {
        console.warn('[preview] ورود خودکار ممکن نشد:', body && body.error);
        return;
      }
      var stored = localStorage.getItem(KEY);
      var raw = stored ? unb64(stored) : crypto.getRandomValues(new Uint8Array(32));
      if (!stored) localStorage.setItem(KEY, b64(raw));
      var key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
      var encrypt = async function (value) {
        var iv = crypto.getRandomValues(new Uint8Array(12));
        var cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, new TextEncoder().encode(value));
        return b64(iv) + '.' + b64(new Uint8Array(cipher));
      };
      localStorage.setItem(TOKEN, await encrypt(body.token));
      localStorage.setItem(USER, await encrypt(JSON.stringify(body.user)));
      location.replace(location.pathname + location.search + location.hash);
    } catch (error) {
      console.warn('[preview] ورود خودکار شکست خورد:', error);
    }
  })();
})();
</script>`;

/**
 * Dev-only eyes on the app. A Flutter canvas says nothing in a browser console
 * the customer can reach, so every error, rejection and failed request is
 * forwarded to this server's log, where whoever runs the preview can read it.
 */
const diagnosticsScript = `<script>
(function () {
  var seen = 0;
  function report(kind, message, extra) {
    if (seen++ > 60) return;
    try {
      fetch('/__preview/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: kind, message: String(message).slice(0, 600), extra: extra || null, at: new Date().toISOString() }),
      }).catch(function () {});
    } catch (_) {}
  }
  window.addEventListener('error', function (event) {
    report('error', (event && event.message) || 'unknown error', event && event.filename ? event.filename + ':' + event.lineno : null);
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    report('rejection', (reason && (reason.message || reason.stack)) || String(reason));
  });
  ['error', 'warn'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      var parts = Array.prototype.map.call(arguments, function (value) {
        if (value instanceof Error) return value.message;
        if (typeof value === 'object') { try { return JSON.stringify(value).slice(0, 300); } catch (_) { return '[object]'; } }
        return String(value);
      });
      report('console.' + level, parts.join(' '));
      return original.apply(console, arguments);
    };
  });
  var originalFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var request = originalFetch.apply(this, arguments);
    if (url.indexOf('/api/') === -1) return request;
    return request.then(function (response) {
      if (!response.ok) {
        response.clone().text().then(function (body) { report('http', response.status + ' ' + url, body.slice(0, 400)); }).catch(function () {});
      }
      return response;
    });
  };
})();
</script>`;

const injectPreviewScripts = (html, withAutoLogin) => {
  const scripts = withAutoLogin ? diagnosticsScript + autoLoginScript(autoLoginMobile) : diagnosticsScript;
  return html.includes('</body>') ? html.replace('</body>', `${scripts}\n</body>`) : html + scripts;
};

/* --------------------------------- server --------------------------------- */

const reported = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/__preview/log') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy(); });
      req.on('end', () => {
        try {
          const entry = JSON.parse(body);
          reported.push(entry);
          if (reported.length > 400) reported.shift();
          console.log(`[app ${entry.kind}] ${entry.message}${entry.extra ? ' | ' + entry.extra : ''}`);
        } catch (_) {
          /* ignore malformed reports */
        }
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(reported.slice(-100)));
    return;
  }

  if (url.pathname === '/__preview/session' && req.method === 'POST') {
    if (!autoLoginMobile) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'auto-login is off' }));
      return;
    }
    previewSession(autoLoginMobile)
      .then((session) => {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(session));
      })
      .catch((error) => {
        res.writeHead(error.status || 500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: String(error.message || error) }));
      });
    return;
  }

  if (/^\/(api|uploads|downloads)(\/|$)/.test(url.pathname)) {
    const target = new URL(url.pathname + url.search, api);
    // Dev-only: the local API enforces a CORS_ORIGINS allowlist, and a sandbox
    // preview URL is not on it. The browser's Origin is replaced with the API's
    // own so this *local* preview can sign in. Production does not do this — see
    // worker/index.js, which forwards the real Origin and therefore needs the
    // PWA host in the server's CORS_ORIGINS.
    const headers = { ...req.headers, host: target.host, origin: api };
    const proxied = http.request(
      target,
      { method: req.method, headers },
      (upstream) => {
        res.writeHead(upstream.statusCode || 502, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxied.on('error', () => {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: { message: 'API server is not reachable from the preview.' } }));
    });
    req.pipe(proxied);
    return;
  }

  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let file = path.join(root, relative);
  if (!file.startsWith(root)) file = path.join(root, 'index.html');
  // A directory that holds its own page (/install/) is served as that page, the
  // way the production asset server does; only then does SPA routing take over.
  if (relative && fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    const index = path.join(file, 'index.html');
    if (index.startsWith(root) && fs.existsSync(index)) file = index;
  }
  if (!relative || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // Single-page application fallback: a deep link or a refresh must open the
    // app, not a directory listing.
    file = path.join(root, 'index.html');
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'content-type': types[ext] || 'application/octet-stream' };
  if (path.basename(file) === 'index.html') {
    headers['cache-control'] = 'no-cache';
    // The diagnostics hook always goes in; the session hand-off only when
    // auto-login is on, so nobody has to own an Iranian mobile number to look
    // at the app.
    const html = injectPreviewScripts(fs.readFileSync(file, 'utf8'), Boolean(autoLoginMobile));
    res.writeHead(200, { ...headers, 'content-length': Buffer.byteLength(html) });
    res.end(html);
    return;
  } else if (path.basename(file).includes('service_worker') || path.basename(file) === 'sw.js') headers['cache-control'] = 'no-cache';
  else headers['cache-control'] = 'public, max-age=3600';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`PWA preview: http://0.0.0.0:${port}  (API → ${api})`);
  console.log(
    autoLoginMobile
      ? `Auto-login: on (${autoLoginMobile}) — the login screen is skipped in the preview.`
      : 'Auto-login: off — the app starts on its login screen.',
  );
});
