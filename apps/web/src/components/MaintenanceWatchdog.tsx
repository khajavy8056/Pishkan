/**
 * MaintenanceWatchdog — the "صفحه برای کاربر باز مانده است" escape hatch.
 *
 * While maintenance mode is armed on the server (`pishkan maintenance on`, or
 * automatically during `pishkan update`), every web page must show the holding
 * page instead of a half-working app — INCLUDING someone who is already signed
 * in, on the admin panel, on the login page, anywhere. The nginx gate answers
 * with the holding page on the *next* navigation, but a page that is already
 * open makes no such request until its user clicks something — and a logged-in
 * admin staring at the dashboard would otherwise keep a live, broken session.
 *
 * This component polls the tiny, deliberately ungated `/maintenance-mode`
 * probe every few seconds, and additionally re-checks the instant the tab
 * becomes visible or gets focus (so maintenance that was armed while the tab
 * was hidden kicks the user the moment they come back to it). On detection it
 * unregisters the service worker and wipes the Cache Storage — without that,
 * the precached app shell could keep serving the app indefinitely from the
 * visitor's browser, bypassing the gate entirely — and then hard-reloads.
 * The gate answers the reload with the holding page, and because the holding
 * page ships no React, this component never runs there and cannot loop.
 *
 * The probe is a static file that exists only while maintenance is armed
 * (`maintenance.flag` in the web root). Anything unexpected — 404, network
 * error, non-JSON answer — is treated as "not in maintenance", so a server
 * that predates the feature never force-reloads anyone. One reload is forced
 * per armed episode (sessionStorage mark); the mark — and this component's
 * halted state — reset as soon as the probe says the site is back, so a
 * later maintenance window in the same tab is enforced too.
 */
import { useEffect } from 'react';

const POLL_MS = 4000;
const RELOAD_MARK = 'pishkan-maintenance-reload';

export function MaintenanceWatchdog() {
  useEffect(() => {
    let halted = false;

    const reloadOncePerProbeSession = () => {
      // A stale flag must never spin the tab in a reload loop: after one
      // forced reload, hold back until the probe says the site is back.
      try {
        if (window.sessionStorage.getItem(RELOAD_MARK)) return false;
        window.sessionStorage.setItem(RELOAD_MARK, '1');
      } catch {
        /* sessionStorage unavailable — a single halted reload still happens */
      }
      return true;
    };

    const clearReloadState = () => {
      // Not in maintenance: drop the per-episode mark and re-arm the watchdog,
      // so the *next* maintenance window forces a reload in this tab too.
      halted = false;
      try { window.sessionStorage.removeItem(RELOAD_MARK); } catch { /* ignore */ }
    };

    const enterMaintenance = async () => {
      if (!reloadOncePerProbeSession()) return;
      try {
        if ('serviceWorker' in navigator) {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.map((registration) => registration.unregister().catch(() => false)));
        }
      } catch {
        /* best effort — reload happens regardless */
      }
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((key) => caches.delete(key).catch(() => false)));
        }
      } catch {
        /* best effort — reload happens regardless */
      }
      window.location.reload();
    };

    const check = async () => {
      if (halted) return;
      try {
        const response = await fetch('/maintenance-mode', {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
        const contentType = response.headers.get('content-type') ?? '';
        if (response.status !== 200 || !contentType.includes('json')) {
          clearReloadState();
          return;
        }
        const body = (await response.json().catch(() => null)) as { maintenance?: unknown } | null;
        if (!body || body.maintenance !== true) {
          clearReloadState();
          return;
        }
        halted = true; // stop polling while the unregister/reload is in flight
        await enterMaintenance();
      } catch {
        /* Network trouble: try again on the next tick. */
      }
    };

    const onVisibleAgain = () => {
      if (document.visibilityState === 'visible') void check();
    };

    const timer = window.setInterval(() => void check(), POLL_MS);
    document.addEventListener('visibilitychange', onVisibleAgain);
    window.addEventListener('focus', onVisibleAgain);
    void check();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibleAgain);
      window.removeEventListener('focus', onVisibleAgain);
    };
  }, []);

  return null;
}
