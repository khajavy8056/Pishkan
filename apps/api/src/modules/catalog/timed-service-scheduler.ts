import { logEvent } from '../logging/service.js';
import { safeErrorText } from '../../lib/safe-log.js';
import { notifyActiveTimedServiceWatchers } from './timed-services.js';

const INTERVAL_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let initial: NodeJS.Timeout | null = null;
let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    await notifyActiveTimedServiceWatchers();
  } catch (error) {
    await logEvent({
      level: 'WARNING', category: 'background', action: 'timed_service.reactivation_notice', result: 'failure',
      message: 'Timed-service reactivation notifications could not be processed.',
      details: { stage: 'scheduler', error: safeErrorText(error) },
    }).catch(() => undefined);
  } finally {
    running = false;
  }
}

/**
 * Reconcile timed services that crossed their start time while the API was
 * running (or offline). The watcher status transition is idempotent, so a
 * service configured directly as active is not notified a second time.
 */
export function startTimedServiceScheduler(): void {
  if (timer) return;
  initial = setTimeout(() => { void tick(); }, 5_000);
  initial.unref?.();
  timer = setInterval(() => { void tick(); }, INTERVAL_MS);
  timer.unref?.();
}

export function stopTimedServiceScheduler(): void {
  if (initial) clearTimeout(initial);
  if (timer) clearInterval(timer);
  initial = null;
  timer = null;
}
