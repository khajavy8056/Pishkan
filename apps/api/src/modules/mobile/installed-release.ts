import fs from 'node:fs/promises';
import path from 'node:path';
import { updateSettings, getString } from '../settings/service.js';

/**
 * Keep «آخرین نسخهٔ منتشرشدهٔ اپ» equal to the APK that is actually on the server.
 *
 * ## The failure this removes
 *
 * Publishing an APK and moving the settings number were two separate, manual
 * steps. Twice already the first happened and the second did not: 1.0.1273 and
 * 1.0.1274 were built, signed, published and downloaded onto the server, while
 * the panel still advertised 1.0.1270 — so no phone was ever told there was an
 * update, and a release nobody installs is indistinguishable from one that was
 * never made. The operator had done everything right; the system just never
 * connected "the file on disk" to "the number in the panel".
 *
 * ## What this does instead
 *
 * The APK downloader (`scripts/lib/sync_android_release.py`, the only thing that
 * may replace the file) writes a small public summary next to the APK —
 * `pishkan-android-latest.json` with the version it verified and installed. This
 * module reads that summary and, when its version is **newer** than the stored
 * setting, writes it into the settings row through the normal settings service.
 * No CI step, no extra human step, no chance of the two drifting apart.
 *
 * ## Why it can only move forward
 *
 * A lower or equal version changes nothing, so:
 *   * an office that deliberately pins an older "latest" keeps it (the guard is
 *     the same "only raise" rule migration 111 uses);
 *   * a failed download leaves the previous file and the previous summary, so
 *     nothing is advertised that is not on disk;
 *   * re-reading the same file a thousand times is a no-op.
 *
 * Everything here is best-effort on purpose: a missing or unreadable summary (a
 * fresh install, a Windows box, a host without the downloads directory) must
 * leave the existing behaviour exactly as it was rather than fail a request.
 */

export interface InstalledApk {
  version: string;
  versionCode: number | null;
  /** Where the summary was read from; useful in logs and tests. */
  source: string;
  /**
   * Immutable, version-named download path written by the downloader
   * (`/downloads/pishkan-android-1.0.1275.apk`). Clients must prefer it over
   * the floating stable name: it can never be replaced mid-transfer, so a
   * paused download resumes against exactly the bytes it already has.
   */
  downloadPath: string | null;
  /** SHA-256 of the published APK, so a client can verify a resumed file. */
  sha256: string | null;
  sizeBytes: number | null;
}

export interface AdvertiseResult {
  changed: boolean;
  /** The version on disk, when it could be read at all. */
  installed: string | null;
  /** The value stored before this call. */
  previous: string;
  reason: 'raised' | 'up-to-date' | 'no-summary' | 'older' | 'unreadable' | 'invalid' | 'write-failed';
}

const SUMMARY_NAME = 'pishkan-android-latest.json';

/**
 * Where the published APK and its summary live.
 *
 * `STATE_DIR` on the server is `/var/lib/pishkan`; Nginx serves
 * `<state>/downloads/` as `/downloads/`. The override exists for tests and for an
 * installation that keeps its state somewhere else.
 */
export function apkDirectory(): string {
  const configured = String(process.env.PISHKAN_ANDROID_APK_DIR ?? '').trim();
  if (configured) return configured;
  const stateDir = String(process.env.STATE_DIR ?? '').trim();
  if (stateDir) return path.join(stateDir, 'downloads');
  return '/var/lib/pishkan/downloads';
}

/** `1.2.3` → [1,2,3]; anything else → null, so a bad value is never compared numerically. */
export function versionParts(value: unknown): [number, number, number] | null {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)\s*$/.exec(String(value ?? ''));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True only when `candidate` is a strictly newer x.y.z than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/**
 * The version of the APK sitting in the downloads directory, or null.
 *
 * The summary is written by the downloader after it verified the signature and
 * the manifest version, so its number is the one a phone would actually install —
 * not an intention, not a tag name.
 */
export async function installedApk(): Promise<InstalledApk | null> {
  const file = path.join(apkDirectory(), SUMMARY_NAME);
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const version = String(parsed.version ?? '').trim();
    if (!versionParts(version)) return null;
    const code = Number(parsed.versionCode);
    // The summary sits in a directory the downloader writes as root, but its
    // contents still reach a browser as a link — so only the exact published
    // shape is accepted, never an arbitrary path.
    const declared = String(parsed.downloadPath ?? '').trim();
    const expected = `/downloads/pishkan-android-${version}.apk`;
    const downloadPath = declared === expected ? declared : null;
    const sha256 = /^[0-9a-f]{64}$/.test(String(parsed.apkSha256 ?? '').trim().toLowerCase())
      ? String(parsed.apkSha256).trim().toLowerCase()
      : null;
    const size = Number(parsed.sizeBytes);
    return {
      version,
      versionCode: Number.isFinite(code) && code > 0 ? code : null,
      source: file,
      downloadPath,
      sha256,
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
    };
  } catch {
    return null;
  }
}

/**
 * Cache the last attempt, so `/api/app/config` — which every app start calls —
 * does not stat a file and touch the database on every request.
 *
 * The window is short enough that a release installed during the day appears
 * within a minute, and long enough that the endpoint stays as cheap as before.
 */
const CHECK_INTERVAL_MS = 60_000;
let lastCheck = 0;
let lastResult: AdvertiseResult | null = null;
let inFlight: Promise<AdvertiseResult> | null = null;
/** The APK read during the last check, so `/api/app/config` needs no extra I/O. */
let lastInstalled: InstalledApk | null = null;

/** Test hook: forget the cache so a test can observe each call. */
export function resetAdvertiseCache(): void {
  lastCheck = 0;
  lastResult = null;
  inFlight = null;
  lastInstalled = null;
}

/**
 * The APK this installation publishes, as last read by the advertisement
 * check (60 s window), or null when nothing has been published.
 *
 * `/api/app/config` uses it to hand the app an immutable download URL plus the
 * checksum and size of the file behind it.
 */
export function publishedApk(): InstalledApk | null {
  return lastInstalled;
}

/**
 * Raise the advertised version to the APK on disk, if the disk is ahead.
 *
 * Returns what happened instead of throwing: the caller is a public config
 * endpoint and a log line, neither of which may fail because a directory is
 * missing.
 */
export async function advertiseInstalledAppVersion(options: { force?: boolean } = {}): Promise<AdvertiseResult> {
  const fresh = options.force === true || Date.now() - lastCheck > CHECK_INTERVAL_MS;
  if (!fresh && lastResult) return lastResult;
  if (inFlight) return inFlight;

  inFlight = (async (): Promise<AdvertiseResult> => {
    const previous = (await getString('app.latest_version').catch(() => '')) || '';
    let installed: InstalledApk | null = null;
    try {
      installed = await installedApk();
    } catch {
      installed = null;
    }
    lastInstalled = installed;
    const settle = (reason: AdvertiseResult['reason']): AdvertiseResult => ({
      changed: reason === 'raised',
      installed: installed?.version ?? null,
      previous,
      reason,
    });

    if (!installed) {
      // No summary is the normal state of a Windows install and of a server whose
      // APK has never been refreshed. Leave the stored value alone, but make the
      // "why is the panel not moving" question answerable from the log.
      lastResult = settle('no-summary');
      return lastResult;
    }
    if (!versionParts(previous)) {
      // An empty or hand-typed junk value: the APK is the only trustworthy source.
      lastResult = await write(installed.version, previous, 'raised');
      return lastResult;
    }
    if (!isNewerVersion(installed.version, previous)) {
      lastResult = settle(installed.version === previous ? 'up-to-date' : 'older');
      return lastResult;
    }
    lastResult = await write(installed.version, previous, 'raised');
    return lastResult;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
    // Only a real answer is cached. "No summary yet" must be re-checked on the
    // very next call, because the normal deploy order is: restart the API, then
    // install the APK. A cached miss would keep the old version in the panel for
    // a whole minute after the file is already there — and that minute is exactly
    // when an operator opens the panel to look.
    lastCheck = lastResult && lastResult.installed !== null ? Date.now() : 0;
  }
}

async function write(version: string, previous: string, reason: AdvertiseResult['reason']): Promise<AdvertiseResult> {
  try {
    // The normal settings path, so the in-process cache is invalidated and the
    // panel's own view of the row changes in the same breath.
    await updateSettings(
      { 'app.latest_version': version },
      // No human typed this: the actor is the server itself, and the audit row
      // says which version was replaced by which. Without that, a version that
      // changed "by itself" is exactly the kind of entry an operator cannot
      // explain six months later.
      { id: 'system:android-release-sync', name: 'همگام‌سازی نسخهٔ اپ (سرور)' },
    );
    return { changed: true, installed: version, previous, reason };
  } catch {
    return { changed: false, installed: version, previous, reason: 'write-failed' };
  }
}

/**
 * Startup hook: advertise before the first request, so the panel and the app see
 * the same number the moment a deploy finishes.
 */
export async function advertiseOnBoot(job: { info: (message: string) => void; warn: (message: string) => void }): Promise<void> {
  try {
    const result = await advertiseInstalledAppVersion({ force: true });
    if (result.changed) {
      job.info(`Android APK on disk is ${result.installed}; advertised version raised from ${result.previous || '(empty)'}.`);
    } else if (result.reason === 'write-failed') {
      job.warn('Android APK on disk is newer, but the advertised version could not be saved.');
    }
  } catch {
    // Never block startup on this.
  }
}

/** Exposed for the tests and for `appConfig()`’s log line. */
export function lastAdvertiseResult(): AdvertiseResult | null {
  return lastResult;
}
