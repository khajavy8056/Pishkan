import { createServer, type AddressInfo } from 'node:http';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { closeServerAfterDrain, trackActiveRequests } from '../src/lib/http-drain.js';

describe('graceful HTTP drain', () => {
  let server: ReturnType<typeof createServer> | null = null;

  afterEach(async () => {
    if (!server?.listening) return;
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  });

  it('does not report a safe drain until an active response finishes', async () => {
    let releaseResponse: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.write('in-flight');
      markStarted();
      releaseResponse = () => response.end('-finished');
    });
    const tracker = trackActiveRequests(server);
    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const { port } = server.address() as AddressInfo;

    const responseText = fetch(`http://127.0.0.1:${port}/slow`).then((response) => response.text());
    await started;
    expect(tracker.count).toBe(1);

    let drained = false;
    const close = closeServerAfterDrain(server, tracker).then(() => { drained = true; });
    await nextTurn();
    expect(drained).toBe(false);
    expect(tracker.count).toBe(1);

    releaseResponse();
    await close;
    expect(await responseText).toBe('in-flight-finished');
    expect(tracker.count).toBe(0);
  });
});
