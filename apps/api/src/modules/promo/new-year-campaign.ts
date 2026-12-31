import { nowIso, one, q, run } from '../../db/index.js';
import { getBool } from '../settings/service.js';
import { notifyUser } from '../notifications/service.js';
import { newYearOffer, resetNewYearOfferCache } from './new-year.js';

/**
 * The New Year campaign, in one place: the app banner, the announcement and the
 * seven-day lifetime of the offer.
 *
 * ## Why this is a startup step and not just a migration
 *
 * "Seven days" is a decision about *when the office publishes*, not a fixed date
 * written into SQL. A migration cannot know the publish moment (and the same
 * migration would have to be portable between SQLite's `datetime('now','+7
 * days')` and PostgreSQL's `INTERVAL`). So the window is clamped here, on the
 * first boot after the deploy, and the banner inherits the very same window:
 *
 *  - the code's `expires_at` is *shortened* to at most seven days from now —
 *    never extended, so an office choice that is already shorter wins;
 *  - the banner row `bnr_newyear2027` is created once, scheduled for exactly the
 *    code's window, so it disappears on its own when the campaign ends;
 *  - the announcement is fanned out once (stamped on the banner's `notified_at`,
 *    the same column the panel's own "notify customers" switch uses).
 *
 * Everything is idempotent: a second boot finds the banner, the shortened window
 * and the stamp, and does nothing. Nothing here needs an app update — banners and
 * notifications are read from the server, which is the whole point of doing it
 * this way.
 *
 * After the window closes, everything reverts without a deploy: the banner is
 * outside its window, the code is refused by the checkout (and therefore hidden
 * by the corner card and the New Year splash), and the plain site is what
 * remains.
 */

export const NEW_YEAR_BANNER_ID = 'bnr_newyear2027';

/**
 * The designed slide that ships with the build.
 *
 * The rail used to draw its text over a flat accent gradient, which is why the
 * campaign read as a re-skin of whatever card was already there. This is a real
 * picture — the artwork carries the campaign, and the only thing printed on it
 * is the offer: «۲۰٪» and the code the checkout accepts. The app draws its own
 * title and button over the calm right-hand third.
 *
 * A relative path on purpose: the app resolves it against the API origin (see
 * `api.absolute` in the mobile client), so the same row works on the Iran
 * server, on a staging host and on a phone pointed at either.
 */
export const NEW_YEAR_BANNER_IMAGE = '/images/banners/newyear-2027.webp';
/**
 * The slide's own navy — sampled from the artwork, not invented.
 *
 * The app tints the scrim under its white title with this colour, so it has to
 * be the picture's background: the panel then reads as the poster continuing
 * and the app's copy lands on a surface that belongs to the image.
 */
export const NEW_YEAR_BANNER_ACCENT = '#0b3aa0';
/** «۷ روز» — the campaign length the office asked for. */
export const CAMPAIGN_DAYS = 7;
const DAY_MS = 86_400_000;

export interface CampaignReport {
  applied: boolean;
  reason: string;
  window?: { startsAt: string | null; expiresAt: string | null; shortened: boolean };
  banner?: 'created' | 'exists' | 'skipped';
  announced?: number;
}

interface CodeRow {
  code: string;
  starts_at: string | null;
  expires_at: string | null;
}

const parse = (value: string | null): number => {
  if (!value) return Number.NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.NaN;
};

/** `۱۴ دی` style date, for the sentence the customer reads. */
function jalaliDay(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('fa-IR', { day: 'numeric', month: 'long' }).format(new Date(iso));
  } catch {
    return '';
  }
}

async function campaignCopy(code: string) {
  const offer = await newYearOffer({ fresh: true });
  const percent = offer.percent == null
    ? ''
    : `${new Intl.NumberFormat('fa-IR').format(Number(offer.percent))}٪ تخفیف`;
  const until = jalaliDay(offer.expiresAt);
  return {
    percent,
    // The artwork is the owner's own poster: it keeps the snowman, the 2027
    // calendar and the fireworks, and the app writes the two lines that have to
    // stay legible at 186 dp — the greeting and the code the checkout accepts.
    bannerTitle: 'سال نو مبارک',
    bannerSubtitle: `کد تخفیف: ${code}`,
    bannerAction: 'مشاهدهٔ خدمات',
    notificationTitle: `سال نو مبارک${percent ? ` — ${percent} روی همهٔ خدمات` : ''}`,
    notificationBody: `کد ${code} را در پایان ثبت درخواست وارد کنید${until ? `؛ این کد تا ${until} فعال است` : ''}.`,
  };
}

/**
 * The sort order that puts the campaign slide first.
 *
 * The rail reads `ORDER BY sort_order ASC, created_at ASC`, so a new banner
 * inserted at 0 lands *last* among the office's existing 0, 1, 2… slides — the
 * opposite of what a temporary campaign wants. One step below the current
 * minimum is enough, and it is stable: once the campaign is the minimum the
 * helper returns its own value again, so a restart cannot make it creep.
 *
 * The office's own order is untouched — every other banner keeps its number,
 * and when the campaign row expires the rail is exactly as it was.
 */
async function firstSortOrder(): Promise<number> {
  const row = await one<{ m: number | null }>(
    'SELECT MIN(sort_order) AS m FROM app_banners WHERE id <> ?',
    [NEW_YEAR_BANNER_ID],
  );
  const lowest = row?.m;
  if (lowest === null || lowest === undefined) return 0;
  const current = await one<{ s: number }>('SELECT sort_order AS s FROM app_banners WHERE id = ?', [NEW_YEAR_BANNER_ID]);
  // Already first: keep the number it has instead of walking one lower forever.
  if (current && Number(current.s) < Number(lowest)) return Number(current.s);
  return Number(lowest) - 1;
}

export async function ensureNewYearCampaign(options: { announce?: boolean } = {}): Promise<CampaignReport> {
  const offer = await newYearOffer({ fresh: true });
  if (!offer.enabled) return { applied: false, reason: 'disabled' };
  if (!offer.code) return { applied: false, reason: 'missing-code' };
  if (offer.reason === 'unknown-code') return { applied: false, reason: 'unknown-code' };
  if (offer.reason === 'expired' || offer.reason === 'inactive' || offer.reason === 'exhausted') {
    // A dead campaign must not resurrect itself: no banner, no announcement.
    return { applied: false, reason: offer.reason };
  }

  const row = await one<CodeRow>(
    'SELECT code, starts_at, expires_at FROM discount_codes WHERE code = ?',
    [offer.code],
  );
  if (!row) return { applied: false, reason: 'missing-code' };

  // ---- 1. seven days, counted from now (or from a start the office scheduled)
  const now = Date.now();
  const startMs = parse(row.starts_at);
  const base = Number.isFinite(startMs) && startMs > now ? startMs : now;
  const ceiling = base + CAMPAIGN_DAYS * DAY_MS;
  const expiresMs = parse(row.expires_at);
  let shortened = false;
  if (!Number.isFinite(expiresMs) || expiresMs > ceiling) {
    const expiresAt = new Date(ceiling).toISOString();
    const startsAt = row.starts_at ?? new Date(base).toISOString();
    await run(
      'UPDATE discount_codes SET starts_at = ?, expires_at = ?, updated_at = ? WHERE code = ?',
      [startsAt, expiresAt, nowIso(), row.code],
    );
    shortened = true;
    resetNewYearOfferCache();
  }

  const live = await one<CodeRow>('SELECT code, starts_at, expires_at FROM discount_codes WHERE code = ?', [row.code]);
  const window = { startsAt: live?.starts_at ?? null, expiresAt: live?.expires_at ?? null, shortened };
  const copy = await campaignCopy(row.code);

  // ---- 2. the app banner, scheduled for exactly that window
  let banner: CampaignReport['banner'] = 'exists';
  const existing = await one<{ id: string; notified_at: string | null }>(
    'SELECT id, notified_at FROM app_banners WHERE id = ?',
    [NEW_YEAR_BANNER_ID],
  );
  if (!existing) {
    const ts = nowIso();
    await run(
      `INSERT INTO app_banners
        (id, kind, title, subtitle, image_file_id, image_url, accent_color,
         destination_kind, destination_slug, destination_url, action_label,
         sort_order, starts_at, expires_at, status, notify_customers, created_by, created_at, updated_at)
       VALUES (?, 'ad', ?, ?, NULL, ?, ?, 'url', NULL, '/app/services', ?,
               ?, ?, ?, 'published', 0, NULL, ?, ?)`,
      [NEW_YEAR_BANNER_ID, copy.bannerTitle, copy.bannerSubtitle, NEW_YEAR_BANNER_IMAGE,
        NEW_YEAR_BANNER_ACCENT, copy.bannerAction,
        await firstSortOrder(), window.startsAt, window.expiresAt, ts, ts],
    );
    banner = 'created';
  } else {
    // The window is the campaign's, not a copy that can drift from it — and so
    // is the artwork, the accent and the copy, so a rebuild that changes the
    // slide reaches a server whose banner row already exists.
    await run(
      `UPDATE app_banners
          SET title = ?, subtitle = ?, image_url = ?, accent_color = ?, action_label = ?,
              starts_at = ?, expires_at = ?, status = ?, sort_order = ?, updated_at = ?
        WHERE id = ?`,
      [copy.bannerTitle, copy.bannerSubtitle, NEW_YEAR_BANNER_IMAGE, NEW_YEAR_BANNER_ACCENT,
        copy.bannerAction, window.startsAt, window.expiresAt, 'published',
        await firstSortOrder(), nowIso(), NEW_YEAR_BANNER_ID],
    );
  }

  // ---- 3. the announcement, once
  let announced = 0;
  const stamp = existing?.notified_at ?? null;
  if (options.announce !== false && !stamp) {
    if (!(await getBool('app.banners_enabled').catch(() => true))) {
      return { applied: shortened || banner === 'created', reason: 'banners-disabled', window, banner, announced: 0 };
    }
    if (!offer.active) {
      // Scheduled, not yet open: wait for the boot that finds it live, so nobody
      // is told about a code the checkout would still reject.
      return { applied: shortened || banner === 'created', reason: 'scheduled', window, banner, announced: 0 };
    }
    const customers = await q<{ id: string }>("SELECT id FROM users WHERE kind = 'customer' AND status = 'active'");
    for (const customer of customers) {
      await notifyUser(customer.id, {
        title: copy.notificationTitle,
        body: copy.notificationBody,
        kind: 'info',
        link: '/app/banners',
      }).then(() => { announced += 1; }).catch(() => undefined);
    }
    // Stamped after the fan-out so a restart cannot double-send.
    await run('UPDATE app_banners SET notified_at = ?, notify_customers = 1 WHERE id = ?', [nowIso(), NEW_YEAR_BANNER_ID]);
  }

  return { applied: shortened || banner === 'created', reason: 'ok', window, banner, announced };
}
