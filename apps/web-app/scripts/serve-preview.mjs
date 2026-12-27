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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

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
  if (!relative || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    // Single-page application fallback: a deep link or a refresh must open the
    // app, not a directory listing.
    file = path.join(root, 'index.html');
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'content-type': types[ext] || 'application/octet-stream' };
  if (path.basename(file) === 'index.html') headers['cache-control'] = 'no-cache';
  else if (path.basename(file).includes('service_worker') || path.basename(file) === 'sw.js') headers['cache-control'] = 'no-cache';
  else headers['cache-control'] = 'public, max-age=3600';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`PWA preview: http://0.0.0.0:${port}  (API → ${api})`);
});
