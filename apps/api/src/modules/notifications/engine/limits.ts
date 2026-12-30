/**
 * Per-provider rate limiting.
 *
 * A single case move can enqueue a notice for a dozen devices at once, and a
 * broadcast can enqueue thousands. Both providers punish bursts: FCM answers 429
 * (`QUOTA_EXCEEDED`) and APNs does the same, and a retry storm after a quota
 * rejection is how a whole delivery window is lost. So the engine takes a token
 * from a bucket *before* it calls a provider; when the bucket is empty the job
 * goes back to the queue with a short backoff instead of being handed to a
 * provider that will reject it.
 *
 * In-process and deliberately simple: this deployment is one API node, and the
 * queue is the real throttle (nothing is lost while waiting). The limits are
 * conservative — they exist to protect the provider relationship, not to
 * maximise throughput.
 */

interface Bucket {
  capacity: number;
  refillPerSecond: number;
  tokens: number;
  updatedAt: number;
}

const LIMITS: Record<string, { capacity: number; refillPerSecond: number }> = {
  fcm: { capacity: 60, refillPerSecond: 20 },
  apns: { capacity: 40, refillPerSecond: 15 },
  webpush: { capacity: 40, refillPerSecond: 15 },
  // The feed channel is a database row; it costs nothing to "send".
  feed: { capacity: 10_000, refillPerSecond: 10_000 },
};

const buckets = new Map<string, Bucket>();

/**
 * `PISHKAN_PUSH_RATE_LIMIT=off` admits everything.
 *
 * The tests and a single-customer deployment both need the burst guard out of
 * the way; the guard exists to protect a provider account, not to shape product
 * behaviour, so it must be possible to switch it off without touching the queue.
 */
const disabled = () => String(process.env.PISHKAN_PUSH_RATE_LIMIT ?? '').toLowerCase() === 'off';

function bucketFor(provider: string): Bucket {
  const existing = buckets.get(provider);
  if (existing) return existing;
  const limit = LIMITS[provider] ?? { capacity: 60, refillPerSecond: 20 };
  const bucket: Bucket = { ...limit, tokens: limit.capacity, updatedAt: Date.now() };
  buckets.set(provider, bucket);
  return bucket;
}

/** Take one send permit, or report how long to wait. */
export function take(provider: string): { ok: true } | { ok: false; retryInMs: number } {
  if (disabled()) return { ok: true };
  const bucket = bucketFor(provider);
  const now = Date.now();
  const elapsed = Math.max(0, now - bucket.updatedAt) / 1000;
  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillPerSecond);
  bucket.updatedAt = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { ok: true };
  }
  const needed = 1 - bucket.tokens;
  return { ok: false, retryInMs: Math.ceil((needed / bucket.refillPerSecond) * 1000) };
}

/** Tests only: refill every bucket. */
export function resetLimits(): void {
  buckets.clear();
}
