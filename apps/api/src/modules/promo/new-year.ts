import { one } from '../../db/index.js';
import { getBool, getString } from '../settings/service.js';
import { normalizeCode } from '../discounts/service.js';

/**
 * The New Year greeting card's offer, as the public site is allowed to know it.
 *
 * ## Why this is not a hard-coded "20% off"
 *
 * A code the site advertises but the checkout rejects is worse than no campaign:
 * the customer copies it, tries it, and learns the office's word cannot be
 * trusted. So the card never invents anything — it reads the code named in
 * settings, looks the row up in `discount_codes`, and only advertises it while
 * that row is *actually redeemable right now* (active, inside its own start and
 * expiry window, not exhausted). Editing or disabling the code in «کدهای تخفیف»
 * changes or hides the card; nothing else has to be kept in sync.
 *
 * Only percentage codes are advertised, because the card's copy states a
 * percentage. A fixed-amount code is a valid campaign but a different sentence,
 * so it is reported as `not-percent` rather than mislabelled.
 */

export interface NewYearOffer {
  /** The admin switch. */
  enabled: boolean;
  /** True only when the code can be redeemed at this moment. */
  active: boolean;
  code: string | null;
  percent: number | null;
  title: string | null;
  minAmount: number;
  startsAt: string | null;
  expiresAt: string | null;
  /** Why the card is not active — useful in logs and for the admin panel. */
  reason: 'active' | 'disabled' | 'missing-code' | 'unknown-code' | 'inactive' | 'scheduled' | 'expired' | 'exhausted' | 'not-percent';
}

const EMPTY: NewYearOffer = {
  enabled: false,
  active: false,
  code: null,
  percent: null,
  title: null,
  minAmount: 0,
  startsAt: null,
  expiresAt: null,
  reason: 'disabled',
};

interface Row {
  code: string;
  title: string;
  type: string;
  value: number;
  min_amount: number;
  starts_at: string | null;
  expires_at: string | null;
  is_active: number;
  usage_limit: number | null;
  used_count: number;
}

/**
 * Cached for 30 s: the endpoint is hit by every visitor of a public page, and a
 * campaign does not need to be fresher than the panel that edits it. Disabling
 * the switch is visible within half a minute, which is why the setting says so.
 */
const TTL_MS = 30_000;
let cachedAt = 0;
let cached: NewYearOffer | null = null;
let inFlight: Promise<NewYearOffer> | null = null;

export function resetNewYearOfferCache(): void {
  cachedAt = 0;
  cached = null;
  inFlight = null;
}

export async function newYearOffer(options: { fresh?: boolean } = {}): Promise<NewYearOffer> {
  if (!options.fresh && cached && Date.now() - cachedAt < TTL_MS) return cached;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const enabled = await getBool('promo.new_year_card_enabled').catch(() => false);
    if (!enabled) return { ...EMPTY, enabled: false, reason: 'disabled' };
    const code = normalizeCode(await getString('promo.new_year_code').catch(() => ''));
    if (!code) return { ...EMPTY, enabled: true, reason: 'missing-code' };
    const row = await one<Row>(
      `SELECT code, title, type, value, min_amount, starts_at, expires_at, is_active, usage_limit, used_count
         FROM discount_codes WHERE code = ?`,
      [code],
    ).catch(() => null);
    if (!row) return { ...EMPTY, enabled: true, code, reason: 'unknown-code' };

    const base: NewYearOffer = {
      enabled: true,
      active: false,
      code: row.code,
      percent: row.type === 'percent' ? Number(row.value) : null,
      title: row.title,
      minAmount: Number(row.min_amount) || 0,
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      reason: 'unknown-code',
    };

    // The same rejection order the checkout uses, so "the card shows it" and
    // "the checkout accepts it" can only differ by the second it takes a
    // customer to type it.
    const now = new Date().toISOString();
    if (!row.is_active) return { ...base, reason: 'inactive' };
    if (row.starts_at && row.starts_at > now) return { ...base, reason: 'scheduled' };
    if (row.expires_at && row.expires_at < now) return { ...base, reason: 'expired' };
    if (row.usage_limit !== null && Number(row.used_count) >= Number(row.usage_limit)) {
      return { ...base, reason: 'exhausted' };
    }
    if (row.type !== 'percent') return { ...base, reason: 'not-percent' };
    return { ...base, active: true, reason: 'active' };
  })();

  try {
    const result = await inFlight;
    cached = result;
    cachedAt = Date.now();
    return result;
  } catch {
    // A broken promotion must never break a page: fall back to "no card".
    return { ...EMPTY, reason: 'disabled' };
  } finally {
    inFlight = null;
  }
}
