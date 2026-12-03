/**
 * Coordination point between NotificationGate and SmartTour.
 *
 * The push-notification ask must own the screen first: an employee who has
 * not yet seen «فعال‌سازی اعلان‌ها» was learning the product tour while the
 * one prompt the office cannot afford to miss sat behind it, and nobody
 * understood what the tour was even about. SmartTour now waits for the gate
 * to settle (activated, dismissed, guide closed, or nothing to ask) before
 * its first auto-start — once per page load.
 */
const MAX_WAIT_MS = 25_000;

let settled = false;
const waiters = new Set<() => void>();

/** Called by NotificationGate when the notification ask is no longer modal. */
export function markPushGateSettled(): void {
  if (settled) return;
  settled = true;
  const pending = [...waiters];
  waiters.clear();
  for (const resolve of pending) resolve();
}

/** True once the gate is no longer blocking the first screen. */
export function isPushGateSettled(): boolean {
  return settled;
}

/** Resolves when the gate settles, or after MAX_WAIT_MS (fail-open). */
export function waitForPushGate(maxMs: number = MAX_WAIT_MS): Promise<void> {
  if (settled) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      waiters.delete(done);
      resolve();
    }, maxMs);
    const done = () => {
      window.clearTimeout(timer);
      resolve();
    };
    waiters.add(done);
  });
}
