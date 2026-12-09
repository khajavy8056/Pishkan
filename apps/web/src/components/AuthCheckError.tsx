import { useState } from 'react';
import { useAuth } from '../lib/auth';

/** A connection failure is not proof that a session expired. */
export function AuthCheckError() {
  const { authError, refresh } = useAuth();
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <div role="alert" className="max-w-md space-y-4 text-center">
        <h1 className="text-lg font-bold text-navy-900">بررسی دسترسی کامل نشد</h1>
        <p className="text-sm leading-7 text-navy-600">{authError} این خطا لزوماً به معنی خروج از حساب نیست.</p>
        <button type="button" className="btn-primary" disabled={retrying} onClick={async () => {
          setRetrying(true);
          try { await refresh(); } catch { /* the error is shown above */ } finally { setRetrying(false); }
        }}>{retrying ? 'در حال بررسی…' : 'تلاش دوباره'}</button>
      </div>
    </div>
  );
}
