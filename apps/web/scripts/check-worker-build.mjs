// Workbox fails its entire install if an internal-only nginx page is precached.
import { readFileSync } from 'node:fs';
const worker = readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8');
if (/url\s*:\s*["'](?:\/)?maintenance\.html["']/.test(worker)) {
  throw new Error('Workbox precaches nginx internal-only maintenance.html');
}
if (!worker.includes('push-sw.js') || !worker.includes('index.html')) {
  throw new Error('Generated service worker is missing its push handler or shell');
}
console.log('Worker precache: internal maintenance page excluded; push handler present.');
