import { describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../src/http/middleware.js';
import { safeErrorText } from '../src/lib/safe-log.js';

vi.mock('../src/modules/logging/service.js', () => ({ logEvent: vi.fn(async () => undefined) }));

describe('unexpected error boundaries', () => {
  it('does not return or log arbitrary exception text, stack, or dynamic route values', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const sentinel = 'opaque-private-record-without-label';
      const error = Object.assign(new Error(sentinel), { stack: `trace ${sentinel}`, code: sentinel });
      const req: any = { method: 'GET', path: `/records/${sentinel}`, route: { path: '/records/:id' }, requestId: 'test-id' };
      const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
      errorHandler(error, req, res, () => undefined);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(res.json.mock.calls)).not.toContain(sentinel);
      expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
      const { logEvent } = await import('../src/modules/logging/service.js');
      expect(JSON.stringify(vi.mocked(logEvent).mock.calls)).not.toContain(sentinel);
      expect(safeErrorText(error)).toBe('Error');
    } finally { log.mockRestore(); }
  });
});
