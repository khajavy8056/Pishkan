import { useEffect, useState } from 'react';

/**
 * What this installation actually publishes right now.
 *
 * `/api/app/config` is public (the app reads it at every start) and already
 * carries the advertised version policy. This adds the three facts a customer
 * needs when a download goes wrong: which version is published, how big it is,
 * and the checksum of the exact bytes on the server.
 *
 * `url` is the immutable, version-named file when the downloader published one
 * (`/downloads/pishkan-android-1.0.1275.apk`). That name is never rewritten, so
 * an interrupted transfer resumes onto the same bytes even if a new release
 * lands in between — the stable `-latest` name can change mid-download.
 */
export type PublishedApk = {
  version: string;
  url: string;
  sha256: string | null;
  sizeBytes: number | null;
};

let cached: PublishedApk | null = null;
let inflight: Promise<PublishedApk | null> | null = null;

async function load(): Promise<PublishedApk | null> {
  if (cached) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch('/api/app/config', { headers: { accept: 'application/json' } });
      if (!res.ok) return null;
      const body = await res.json();
      const version = body?.data?.version;
      if (!version || typeof version.updateUrl !== 'string' || !version.updateUrl) return null;
      cached = {
        version: String(version.latest ?? ''),
        url: version.updateUrl,
        sha256: typeof version.apkSha256 === 'string' ? version.apkSha256 : null,
        sizeBytes: typeof version.apkSizeBytes === 'number' ? version.apkSizeBytes : null,
      };
      return cached;
    } catch {
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** The published APK, or null while unknown / on an installation without one. */
export function usePublishedApk(): PublishedApk | null {
  const [value, setValue] = useState<PublishedApk | null>(cached);
  useEffect(() => {
    let live = true;
    load().then((next) => { if (live) setValue(next); });
    return () => { live = false; };
  }, []);
  return value;
}

export function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} مگابایت`;
}
