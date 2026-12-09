import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiFailure } from './api';

export interface CurrentUser {
  id: string;
  kind: 'customer' | 'staff' | 'admin';
  fullName: string;
  mobile: string | null;
  email: string | null;
  username: string | null;
  nationalId: string | null;
  profileState?: {complete:boolean;missing:string[];profile:any};
  mobileVerified: boolean;
  smsMarketingOptOut?: boolean;
  emailVerified?: boolean;
  status: string;
  avatar?: { preset: number; photoUrl: string };
  mfaEnabled: boolean;
  mfaEnrollmentPending?: boolean;
  mfaDeferralsRemaining?: number;
  mustChangePassword: boolean;
  roleCode: string | null;
  roleName: string | null;
  /** Server-decided cooperation contract kind; drives staff panel variants. */
  cooperationType?: 'commission' | 'monthly' | 'none';
  permissions: string[] | '*';
}

interface AuthState {
  user: CurrentUser | null;
  loading: boolean;
  authError: string | null;
  refresh: () => Promise<CurrentUser | null>;
  logout: () => Promise<void>;
  can: (permission: string) => boolean;
  setUser: (user: CurrentUser | null) => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const sequence = useRef(0);
  const setUser = useCallback((next: CurrentUser | null) => {
    sequence.current++;
    setUserState(next);
    setAuthError(null);
    setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const res = await api.get<{ data: CurrentUser }>('/api/auth/me');
      const candidate = res?.data;
      if (!candidate || typeof candidate.id !== 'string' || !['customer', 'staff', 'admin'].includes(candidate.kind)
        || !(candidate.permissions === '*' || (Array.isArray(candidate.permissions) && candidate.permissions.every((p) => typeof p === 'string')))) {
        throw new ApiFailure(0, { code: 'unexpected_response', message: 'پاسخ بررسی نشست معتبر نبود؛ اتصال را بررسی و دوباره تلاش کنید.' });
      }
      if (request === sequence.current) { setUserState(candidate); setAuthError(null); }
      return candidate;
    } catch (err) {
      // Only an explicit API unauthenticated response proves the session ended.
      // HTML challenges, network failures and server errors do not.
      if (err instanceof ApiFailure && err.status === 401 && err.code === 'unauthorized') {
        if (request === sequence.current) { setUserState(null); setAuthError(null); }
        return null;
      }
      const failure = err instanceof ApiFailure ? err : new ApiFailure(0, { code: 'network_error', message: 'ارتباط با سرور برقرار نشد؛ دوباره تلاش کنید.' });
      if (request === sequence.current) setAuthError(failure.message);
      throw failure;
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh().catch(() => undefined); }, [refresh]);

  const logout = useCallback(async () => {
    // Invalidate any earlier /me response before the logout request starts.
    setUser(null);
    try { await api.post('/api/auth/logout'); } catch { /* session may remain on server */ }
  }, [setUser]);

  const can = useCallback((permission: string) => {
    if (!user) return false;
    if (user.kind === 'customer') return false;
    if (user.permissions === '*') return true;
    if (user.permissions.includes(permission)) return true;
    const [resource] = permission.split('.');
    return user.permissions.includes(`${resource}.*`);
  }, [user]);

  const value = useMemo<AuthState>(() => ({ user, loading, authError, refresh, logout, can, setUser }), [user, loading, authError, refresh, logout, can, setUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Landing route for each kind of account. */
export function homeFor(user: CurrentUser | null): string {
  if (!user) return '/login';
  if (user.kind === 'customer') return user.profileState?.complete === false ? '/app/profile' : '/app';
  if (user.kind === 'admin') return '/admin';
  if (user.roleCode === 'accountant') return '/staff/accounting';
  if (user.roleCode === 'content_manager') return '/staff/blog';
  return '/staff';
}

/**
 * Sanitizes a `?next=` return path. Only same-origin absolute paths are
 * accepted, never back to a login door (loop), and never into the other
 * audience's panel (a customer target is dropped on the staff door and the
 * reverse). Returns null when the caller should fall back to homeFor().
 */
export function safeNextPath(raw: string | null | undefined, audience?: 'customer' | 'staff'): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  const path = raw.split(/[?#]/)[0];
  if (path === '/login' || path === '/login-admin' || path === '/register' || path === '/reset-password') return null;
  if (audience === 'customer' && (path === '/admin' || path.startsWith('/admin/') || path === '/staff' || path.startsWith('/staff/'))) return null;
  if (audience === 'staff' && (path === '/app' || path.startsWith('/app/'))) return null;
  return raw;
}
