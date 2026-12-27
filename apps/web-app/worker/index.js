/**
 * Cloudflare Worker in front of the static Flutter build.
 *
 * The app is served from its own subdomain, but it must talk to the existing API
 * on the office's own origin. Two ways to do that:
 *
 *   1. build the app with `API_BASE_URL=https://takpishkhan.com` and let the
 *      browser make a cross-origin request — which needs the API's
 *      `CORS_ORIGINS` widened and every image request turned into a CORS fetch;
 *   2. keep the app **same-origin** and proxy the API paths through this worker.
 *
 * (2) is what happens here, and it is the reason the port needs no backend
 * change at all: the session token, the file downloads, the banner images and
 * the push subscription endpoints behave exactly as they do for the app when it
 * runs on the office's own domain. Cookies stay first-party too, which is what
 * iOS Safari is strictest about.
 *
 * Everything that is not an API path is served from the static `ASSETS` binding,
 * with `not_found_handling: single-page-application` in wrangler.jsonc, so a
 * deep link and a refresh both land on the app instead of a 404.
 *
 * Deploying this file is described step by step in docs/DEPLOY-CLOUDFLARE-FA.md.
 */

/** Paths that belong to the API and must reach the office server untouched. */
const PROXIED = ['/api', '/uploads', '/downloads'];

function isProxied(pathname) {
  return PROXIED.some((prefix) => pathname === prefix || pathname.startsWith(prefix + '/'));
}

function jsonError(status, message, extra) {
  return new Response(JSON.stringify({ ok: false, error: { code: 'gateway_error', message, ...(extra || {}) } }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (!isProxied(url.pathname)) {
      if (!env.ASSETS) return new Response('Static assets are not bound to this Worker', { status: 500 });
      return env.ASSETS.fetch(request);
    }

    const origin = (env.API_ORIGIN || '').trim().replace(/\/+$/, '');
    // A Worker deployed without the variable would otherwise return a blank 500
    // that looks like an outage on the customer's screen.
    if (!origin) {
      return jsonError(500, 'آدرس سرویس (API_ORIGIN) در تنظیمات Worker تعیین نشده است.');
    }

    const target = new URL(url.pathname + url.search, origin);
    // A new Request keeps the method, headers and body (including multipart
    // uploads); the Host header must be the API's, not this subdomain's.
    const headers = new Headers(request.headers);
    headers.set('X-Forwarded-Host', url.host);
    headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));
    // The API rejects an unknown Origin. Two supported answers:
    //   - recommended: add this app's host to CORS_ORIGINS on the server and
    //     leave this flag off, so the API's own allowlist stays authoritative;
    //   - ALLOW_ORIGIN_REWRITE=true: this Worker (which is operated by the
    //     office) presents the request as coming from the API's own origin. It
    //     is opt-in, and it must never be turned on for a host the office does
    //     not control.
    if (String(env.ALLOW_ORIGIN_REWRITE || '').toLowerCase() === 'true') {
      headers.set('Origin', origin);
    }

    const init = { method: request.method, headers, redirect: 'manual' };
    // A GET/HEAD request may not carry a body; uploads (multipart) must.
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      init.body = request.body;
      init.duplex = 'half';
    }

    let response;
    try {
      response = await fetch(new Request(target, init));
    } catch (error) {
      // The office server is down, or Cloudflare cannot reach it: say so in the
      // customer's language instead of letting the app show a generic failure.
      return jsonError(502, 'ارتباط با سرویس برقرار نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.', {
        detail: String((error && error.message) || error).slice(0, 200),
      });
    }

    const out = new Headers();
    response.headers.forEach((value, key) => {
      // `set-cookie` is special: joining several cookies with a comma corrupts
      // them, so they are copied one by one below.
      if (key.toLowerCase() !== 'set-cookie') out.set(key, value);
    });
    if (typeof response.headers.getSetCookie === 'function') {
      for (const cookie of response.headers.getSetCookie()) out.append('set-cookie', cookie);
    }
    // An API redirect that points at the office's own host (a payment return, an
    // OAuth callback) must keep the customer inside the installed app rather
    // than sending them to a browser tab on another domain.
    const location = out.get('location');
    if (location && location.startsWith(origin + '/')) {
      out.set('location', url.origin + location.slice(origin.length));
    }

    // Redirects the API issues for payment gateways must reach the browser as
    // redirects, not be followed here.
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: out,
    });
  },
};
