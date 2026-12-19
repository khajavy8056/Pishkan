/**
 * Sliding-window detectors.
 *
 * Counters live in process memory (the documented deployment is a single API
 * process). Each detector counts events per IP inside guard.window_seconds;
 * crossing the configured threshold raises one alarm and then stays quiet for
 * the same window so a burst cannot flood the event table or SMS budget.
 */
import { getBool, getNumber } from '../settings/service.js';
import { blockedUntil, normalizeIp, raiseAlarm, type GuardSeverity } from './service.js';

type CounterKind = 'auth_fail' | 'forbidden' | 'notfound' | 'rate_abuse' | 'upload_reject';

interface Bucket { stamps: number[]; alarmedAt: number }
const counters = new Map<CounterKind, Map<string, Bucket>>();
const MAX_IPS_PER_KIND = 10_000;

export function resetDetectors() { counters.clear(); }

function bucketFor(kind: CounterKind, ip: string): Bucket {
  let byIp = counters.get(kind);
  if (!byIp) { byIp = new Map(); counters.set(kind, byIp); }
  let bucket = byIp.get(ip);
  if (!bucket) {
    if (byIp.size >= MAX_IPS_PER_KIND) {
      const oldest = byIp.keys().next().value as string | undefined;
      if (oldest !== undefined) byIp.delete(oldest);
    }
    bucket = { stamps: [], alarmedAt: 0 };
    byIp.set(ip, bucket);
  }
  return bucket;
}

interface DetectionSpec {
  kind: CounterKind;
  eventKind: string;
  thresholdKey: string;
  severity: GuardSeverity;
  blockable: boolean;
  message: (ip: string, count: number) => string;
}

const SPECS: Record<CounterKind, DetectionSpec> = {
  auth_fail: {
    kind: 'auth_fail', eventKind: 'auth_bruteforce', thresholdKey: 'guard.auth_fail_threshold',
    severity: 'critical', blockable: true,
    message: (ip, n) => `${n} failed login attempts from ${ip} — possible brute-force pattern.`,
  },
  forbidden: {
    kind: 'forbidden', eventKind: 'forbidden_burst', thresholdKey: 'guard.forbidden_threshold',
    severity: 'warning', blockable: true,
    message: (ip, n) => `${n} forbidden (403) responses for ${ip} — possible unauthorized access probing.`,
  },
  notfound: {
    kind: 'notfound', eventKind: 'path_scan', thresholdKey: 'guard.notfound_threshold',
    severity: 'warning', blockable: true,
    message: (ip, n) => `${n} not-found (404) requests from ${ip} — possible scanner/probe pattern.`,
  },
  rate_abuse: {
    kind: 'rate_abuse', eventKind: 'rate_abuse', thresholdKey: 'guard.rate_abuse_threshold',
    severity: 'warning', blockable: true,
    message: (ip, n) => `${n} rate-limit hits from ${ip} — possible API abuse.`,
  },
  upload_reject: {
    kind: 'upload_reject', eventKind: 'upload_attack', thresholdKey: 'guard.upload_reject_threshold',
    severity: 'critical', blockable: true,
    message: (ip, n) => `${n} rejected uploads from ${ip} — possible malicious/unauthorized file upload attempts.`,
  },
};

async function observe(kind: CounterKind, ipRaw: string | null | undefined, context: Record<string, unknown> = {}): Promise<void> {
  const ip = normalizeIp(ipRaw);
  if (!ip) return;
  if (!(await getBool('guard.enabled'))) return;
  // An IP that is already blocked must never feed the counters: its requests
  // are being rejected (guard 403s, limiter 429s issued ahead of the guard),
  // and counting those rejections would re-alarm, re-block and slide the
  // expiry forever — locking a visitor out for hours after the original burst
  // ended. First-time detection still happens while the IP is free; once
  // blocked, only an admin revocation or the natural expiry ends the episode.
  if (await blockedUntil(ip)) return;
  const spec = SPECS[kind];
  const windowMs = (await getNumber('guard.window_seconds')) * 1000;
  const threshold = await getNumber(spec.thresholdKey);
  const now = Date.now();
  const bucket = bucketFor(kind, ip);
  bucket.stamps = bucket.stamps.filter((t) => now - t < windowMs);
  bucket.stamps.push(now);
  if (bucket.stamps.length < threshold) return;
  if (now - bucket.alarmedAt < windowMs) return; // one alarm per window
  bucket.alarmedAt = now;
  bucket.stamps = [];
  await raiseAlarm({
    severity: spec.severity,
    kind: spec.eventKind,
    sourceIp: ip,
    message: spec.message(ip, threshold),
    details: { count: threshold, windowSeconds: Math.round(windowMs / 1000), ...context },
    blockable: spec.blockable,
  });
}

/** Failed password/OTP/MFA attempt — hooked from auth.logLogin. */
export function observeAuthFailure(ip: string | null | undefined, identifier: string, method: string): void {
  void observe('auth_fail', ip, { identifier: String(identifier).slice(0, 60), method });
}

/** HTTP-level signals — hooked from the error handler / rate limiter. */
export function observeHttpStatus(status: number, ip: string | null | undefined, path: string, method: string): void {
  // Paths may contain reset tokens or customer identifiers, even without a
  // query string. Counters need the status, not the original path.
  const group = path.startsWith('/api/') ? 'api' : 'other';
  const safeMethod = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'].includes(method) ? method : 'OTHER';
  if (status === 403) void observe('forbidden', ip, { path: group, method: safeMethod });
  else if (status === 404) void observe('notfound', ip, { path: group, method: safeMethod });
  else if (status === 429) void observe('rate_abuse', ip, { path: group, method: safeMethod });
}

/** Rejected upload (bad extension/signature/active content). */
export function observeUploadRejection(ip: string | null | undefined, _reason: string, _filename: string): void {
  // Filenames and library exceptions can contain customer data or secrets.
  void observe('upload_reject', ip, { reason: 'rejected' });
}

/** Suspicious single request to a known exploit path — immediate warning. */
const EXPLOIT_PATH = /(\.env($|\.)|\.git\/|wp-login|wp-admin|xmlrpc\.php|phpmyadmin|\/vendor\/phpunit|eval-stdin\.php|\.aws\/|id_rsa|shell\.(php|jsp)|cgi-bin\/|boaform\/|HNAP1\/)/i;

/**
 * True for known-sensitive probe paths. The static/SPA layer uses this to
 * answer 404 instead of masking the probe with a 200 index.html — a built
 * frontend must never make `/.env` or `/.git/config` look like a valid page.
 */
export function isExploitPath(path: string): boolean {
  return EXPLOIT_PATH.test(path);
}

export function observeRequestPath(ip: string | null | undefined, path: string, method: string): void {
  const match = path.match(EXPLOIT_PATH);
  if (!match) return;
  const probe = match[0].slice(0, 40);
  void (async () => {
    if (!(await getBool('guard.enabled'))) return;
    await raiseAlarm({
      severity: 'warning', kind: 'exploit_probe', sourceIp: normalizeIp(ip),
      method, path: probe,
      message: `Request to a known attack path was rejected (${probe}).`,
      details: { path: probe },
      blockable: false,
    });
  })();
}
