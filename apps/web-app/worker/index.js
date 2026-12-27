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
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const proxied =
      url.pathname.startsWith('/api/') ||
      url.pathname === '/api' ||
      url.pathname.startsWith('/uploads/') ||
      url.pathname.startsWith('/downloads/');

    if (!proxied) return env.ASSETS.fetch(request);

    const origin = (env.API_ORIGIN || '').replace(/\/+$/, '');
    if (!origin) return new Response('API origin is not configured', { status: 500 });

    const target = new URL(url.pathname + url.search, origin);
    // A new Request keeps the method, headers and body (including multipart
    // uploads); the Host header must be the API's, not this subdomain's.
    const forwarded = new Request(target, request);
    forwarded.headers.set('X-Forwarded-Host', url.host);
    forwarded.headers.set('X-Forwarded-Proto', url.protocol.replace(':', ''));

    const response = await fetch(forwarded);
    // Redirects the API issues for payment gateways must reach the browser as
    // redirects, not be followed here.
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  },
};
