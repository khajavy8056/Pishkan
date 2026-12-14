import type { Server } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

type DrainRequest = (request: IncomingMessage, response: ServerResponse) => void;

export type ActiveRequestTracker = {
  readonly count: number;
  waitForZero(): Promise<void>;
};

/** Track response lifetimes, not socket keep-alive time. A request is complete
 *  when its response finishes or closes; an SSE response stays active until it
 *  is politely ended and the client reconnects. */
export function trackActiveRequests(server: Server): ActiveRequestTracker {
  let active = 0;
  const waiters = new Set<() => void>();
  const onRequest: DrainRequest = (_request, response) => {
    active += 1;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      active = Math.max(0, active - 1);
      if (active === 0) {
        for (const resolve of waiters) resolve();
        waiters.clear();
      }
    };
    response.once('finish', settle);
    response.once('close', settle);
  };
  server.prependListener('request', onRequest);

  return {
    get count() { return active; },
    waitForZero() {
      if (active === 0) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.add(resolve));
    },
  };
}

/** Stop accepting new connections, then resolve only after Node confirms the
 *  listener has closed and every tracked response has completed. There is
 *  intentionally no timeout or closeAllConnections fallback. */
export function closeServerAfterDrain(server: Server, tracker: ActiveRequestTracker): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      void tracker.waitForZero().then(resolve, reject);
    });
  });
}
