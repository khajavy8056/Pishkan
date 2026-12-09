import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '../src/lib/auth';
import { api, ApiFailure } from '../src/lib/api';
import { RequireRole } from '../src/components/shell';
import { fetchMock } from './setup';

const admin = { id: 'usr_admin', kind: 'admin', fullName: 'مدیر', permissions: '*', roleCode: 'super_admin' };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
function protectedPage() {
  return render(<AuthProvider><MemoryRouter initialEntries={['/admin']}><Routes>
    <Route path="/admin" element={<RequireRole kinds={['admin']}><p>پنل مدیر</p></RequireRole>} />
    <Route path="/login-admin" element={<p>صفحه ورود</p>} />
  </Routes></MemoryRouter></AuthProvider>);
}

afterEach(() => { vi.useRealTimers(); fetchMock.mockReset(); });

describe('authentication resilience', () => {
  it('times out a stalled session check and retries without redirecting or clearing data', async () => {
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    protectedPage();
    expect(screen.getByText('در حال بررسی دسترسی…')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    vi.useRealTimers();
    expect(screen.getByText('بررسی دسترسی کامل نشد')).toBeTruthy();
    expect(screen.queryByText('صفحه ورود')).toBeNull();
    fetchMock.mockResolvedValueOnce(json({ ok: true, data: admin }));
    fireEvent.click(screen.getByText('تلاش دوباره'));
    await screen.findByText('پنل مدیر');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.cache).toBe('no-store');
    expect(init.signal?.aborted).toBe(true);
  });

  it('does not mistake an HTML challenge or malformed success for a logged-in user or expired session', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>challenge</html>', { status: 403, headers: { 'content-type': 'text/html' } }));
    protectedPage();
    await screen.findByText('بررسی دسترسی کامل نشد');
    expect(screen.queryByText('صفحه ورود')).toBeNull();
    fetchMock.mockResolvedValueOnce(json({ ok: true, data: {} }));
    fireEvent.click(screen.getByText('تلاش دوباره'));
    await waitFor(() => expect(screen.getByText(/پاسخ بررسی نشست معتبر نبود/)).toBeTruthy());
    expect(screen.queryByText('پنل مدیر')).toBeNull();
    expect(screen.queryByText('صفحه ورود')).toBeNull();
  });

  it('redirects only after an explicit unauthenticated API response', async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: false, error: { code: 'unauthorized', message: 'ورود لازم است' } }, 401));
    protectedPage();
    await screen.findByText('صفحه ورود');
  });

  it('times out when the response body stalls even after headers arrive', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: () => new Promise(() => {}) } as Response);
    vi.useFakeTimers();
    const result = api.get('/api/auth/me').catch((e: ApiFailure) => e);
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await result).code).toBe('timeout');
  });

  it('does not retry a timed-out login POST', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const result = api.post('/api/auth/staff/login', { identifier: 'admin', password: 'redacted' }).catch((e: ApiFailure) => e);
    await vi.advanceTimersByTimeAsync(12_000);
    expect((await result).code).toBe('timeout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not allow an older session response to resurrect a logged-out user', async () => {
    let resolveOld!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveOld = resolve; }));
    fetchMock.mockResolvedValueOnce(json({ ok: true, data: {} }));
    function Controls() {
      const { user, loading, logout } = useAuth();
      return <><span>{loading ? 'loading' : user ? 'signed-in' : 'signed-out'}</span><button onClick={() => void logout()}>logout</button></>;
    }
    render(<AuthProvider><Controls /></AuthProvider>);
    fireEvent.click(screen.getByText('logout'));
    await act(async () => { resolveOld(json({ ok: true, data: admin })); });
    expect(screen.getByText('signed-out')).toBeTruthy();
    expect(screen.queryByText('signed-in')).toBeNull();
  });
});
