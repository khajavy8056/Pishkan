import { OtpInput } from '../../components/OtpInput';
import { CustomerPhoneFirstFlow } from '../../components/auth/CustomerPhoneFirstFlow';
import { MfaRecovery } from '../../components/MfaRecovery';
import { SliderCaptcha, type CaptchaSolve } from '../../components/captcha/SliderCaptcha';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Smartphone, KeyRound, ShieldCheck, Eye, EyeOff, RefreshCw, Info, LogOut, Headset, Zap, LockKeyhole, ArrowLeft } from 'lucide-react';
import clsx from 'clsx';
import { PublicLayout } from '../../components/public-layout';
import { useSite } from '../../lib/site';
import { useAuth, homeFor, safeNextPath, type CurrentUser } from '../../lib/auth';
import { useBrand, BrandLockup, BrandMark } from '../../lib/brand';
import { useSeo } from '../../lib/seo';
import { api, ApiFailure } from '../../lib/api';
import { clearReferral } from '../../lib/referral';
import { Button, Field, Input, useToast } from '../../components/ui';

type Audience = 'customer' | 'staff';

function audienceMatches(audience: Audience, user: CurrentUser | null): boolean {
  if (!user) return false;
  return audience === 'customer' ? user.kind === 'customer' : user.kind !== 'customer';
}

/**
 * One login engine, two strictly separated doors. The customer door only
 * ever calls the customer endpoints (which only accept customer accounts);
 * the staff door only calls the staff endpoints. A session from the other
 * door is never silently reused — the visitor is told and can switch.
 */
function LoginPanel({ audience }: { audience: Audience }) {
  const { site } = useSite();
  const { user, refresh, setUser, logout } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { notify } = useToast();
  const next = safeNextPath(params.get('next'), audience);

  const otpEnabled = audience === 'staff' ? Boolean(site?.authMethods.staffOtp) : true;
  const passwordEnabled = audience === 'staff' ? true : false;
  const [mode, setMode] = useState<'otp' | 'password'>(otpEnabled ? 'otp' : 'password');

  useEffect(() => {
    if (otpEnabled && !passwordEnabled) setMode('otp');
    else if (!otpEnabled && passwordEnabled) setMode('password');
    else if (otpEnabled) setMode((m) => (m === 'password' && passwordEnabled ? 'password' : 'otp'));
  }, [otpEnabled, passwordEnabled]);

  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeLength, setCodeLength] = useState(6);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [step, setStep] = useState<'request' | 'verify'>('request');
  const [countdown, setCountdown] = useState(0);
  const [debugCode, setDebugCode] = useState('');
  const [mfa, setMfa] = useState<{ token: string; mode: 'totp' | 'otp'; message: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [recoverMfa, setRecoverMfa] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [canCheckSession, setCanCheckSession] = useState(false);
  const [captcha, setCaptcha] = useState<CaptchaSolve | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [captchaRequired, setCaptchaRequired] = useState(audience === 'staff');

  useEffect(() => {
    if (user && audienceMatches(audience, user)) navigate(next ?? homeFor(user), { replace: true });
  }, [user, audience, next, navigate]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const afterLogin = async () => {
    // Do not open a protected panel based only on the login response: the
    // browser must send the session cookie back successfully first.
    setCanCheckSession(true);
    const tryRefresh = async (): Promise<CurrentUser | null | undefined> => {
      try { return await refresh(); } catch (err) {
        // refresh() returns null for explicit 401/unauthorized; it throws for
        // transient/network/server errors. Treat those as "unknown" so we can
        // retry and then offer a manual session check instead of a dead-end.
        if (err instanceof ApiFailure && err.status === 401 && err.code === 'unauthorized') return null;
        return undefined;
      }
    };
    let authenticated = await tryRefresh();
    if (authenticated === undefined || authenticated === null) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      authenticated = await tryRefresh();
    }
    if (authenticated === undefined) {
      // Session may already be created server-side; do not force the user to
      // re-submit credentials. The "check session" button remains available.
      setError('ورود انجام شد اما تأیید نشست در مرورگر کامل نشد. اتصال را بررسی کنید و دکمهٔ «بررسی دوباره نشست» را بزنید.');
      return;
    }
    if (!authenticated) {
      setUser(null);
      setError('نشست مرورگر تأیید نشد. اگر ورود کامل شده، اتصال و تنظیمات کوکی این سایت را بررسی کنید.');
      return;
    }
    if (!audienceMatches(audience, authenticated)) {
      // The server doors already guarantee this; kept as a hard client-side wall.
      setError(audience === 'customer'
        ? 'این درگاه مخصوص مشتریان است و این حساب مشتری نیست.'
        : 'این درگاه مخصوص کارکنان است و این حساب کارمندی نیست.');
      return;
    }
    setCanCheckSession(false);
    notify(`خوش آمدید ${authenticated.fullName ?? ''}`, 'success');
    navigate(next ?? homeFor(authenticated), { replace: true });
  };

  const refreshCaptcha = () => { setCaptcha(null); setCaptchaResetKey((k) => k + 1); };
  const handleCaptchaError = (err: unknown) => {
    if (err instanceof ApiFailure && (err.code === 'captcha_required' || err.message.includes('اعتبارسنجی امنیتی') || err.message.includes('کپچا'))) {
      setCaptchaRequired(true);
      refreshCaptcha();
    }
  };

  const requestOtp = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.post<{ data: { sent: boolean; debugCode?: string; resendIn: number; codeLength?: number; channel?: 'sms' | 'voice'; error?: string } }>('/api/auth/otp/request', { mobile, kind: audience, purpose: 'login' });
      if (!res.data.sent && !res.data.debugCode) { setError(res.data.error ?? 'ارسال کد انجام نشد.'); return; }
      setCodeLength(res.data.codeLength ?? 6);
      setStep('verify');
      setCountdown(res.data.resendIn ?? 60);
      setDebugCode(res.data.debugCode ?? '');
      setCaptcha(null);
      setCaptchaResetKey((k) => k + 1);
      if (res.data.sent) notify(res.data.channel === 'voice' ? 'تماس صوتی کد تأیید درخواست شد.' : 'کد تأیید ارسال شد.', 'success');
      else notify(res.data.error ?? 'ارسال پیامک انجام نشد؛ با پشتیبانی تماس بگیرید.', 'error');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارسال کد');
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.post<any>('/api/auth/otp/verify', { mobile, code, kind: audience, purpose: 'login', ...(captcha ? { captcha } : {}) });
      if (audience === 'customer') clearReferral();
      if (res.data.mfaRequired) { setMfa({ token: res.data.mfaToken, mode: 'totp', message: 'کد برنامه تأیید دومرحله‌ای را وارد کنید.' }); return; }
      await afterLogin();
    } catch (err) {
      handleCaptchaError(err);
      if (captcha) refreshCaptcha();
      if (err instanceof ApiFailure && (err.status === 0 || err.status >= 500 || err.code === 'unexpected_response')) setCanCheckSession(true);
      setError(err instanceof ApiFailure ? err.message : 'کد وارد شده معتبر نیست');
    } finally {
      setLoading(false);
    }
  };

  const passwordLogin = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.post<any>(`/api/auth/${audience}/login`, { identifier, password, ...(captcha ? { captcha } : {}) });
      if (res.data?.mfaRequired) {
        setMfa({ token: res.data.mfaToken, mode: res.data.mode, message: res.data.message });
        setDebugCode(res.data.debugCode ?? '');
        if (res.data.mode === 'otp') notify('کد تأیید به موبایل شما ارسال شد.', 'success');
        return;
      }
      if (audience === 'customer') clearReferral();
      await afterLogin();
    } catch (err) {
      handleCaptchaError(err);
      if (captcha) refreshCaptcha();
      if (err instanceof ApiFailure && (err.status === 0 || err.status >= 500 || err.code === 'unexpected_response')) setCanCheckSession(true);
      setError(err instanceof ApiFailure ? err.message : 'ورود ناموفق بود');
    } finally {
      setLoading(false);
    }
  };

  const submitMfa = async () => {
    if (!mfa) return;
    setLoading(true);
    setError('');
    try {
      await api.post<any>('/api/auth/mfa/verify', { ticket: mfa.token, code: mfaCode, mode: mfa.mode });
      await afterLogin();
    } catch (err) {
      if (err instanceof ApiFailure && (err.status === 0 || err.status >= 500 || err.code === 'unexpected_response')) setCanCheckSession(true);
      setError(`${err instanceof ApiFailure ? err.message : 'کد تأیید صحیح نیست'} برای تلاش دوباره به ورود بازگردید.`);
    } finally {
      setLoading(false);
    }
  };

  const sessionCheck = canCheckSession ? <button type="button" className="btn-ghost w-full" disabled={loading} onClick={async () => {
    setLoading(true);
    setError('');
    try { await afterLogin(); } catch (err) { setError(err instanceof Error ? err.message : 'بررسی نشست انجام نشد.'); } finally { setLoading(false); }
  }}>بررسی دوباره نشست بدون ارسال مجدد رمز یا کد</button> : null;

  if (user && !audienceMatches(audience, user)) {
    return (
      <div className="space-y-4">
        <div className="rounded-3xl bg-amber-50 p-4 text-sm leading-7 text-amber-900 ring-1 ring-amber-200">
          {audience === 'customer' ? (
            <>شما هم‌اکنون با حساب <b>کارکنان</b> ({user.fullName}) وارد شده‌اید. این صفحه فقط برای ورود <b>مشتریان</b> است؛ حساب کارکنان از این درگاه وارد نمی‌شود.</>
          ) : (
            <>شما هم‌اکنون با حساب <b>مشتری</b> ({user.fullName}) وارد شده‌اید. این درگاه فقط برای <b>کارکنان و مدیران</b> دفتر است.</>
          )}
        </div>
        <Link to={homeFor(user)} className="btn-primary w-full">رفتن به پنل من</Link>
        <button
          type="button"
          className="btn-ghost w-full"
          onClick={async () => { await logout(); notify('از حساب خارج شدید؛ حالا می‌توانید وارد شوید.', 'info'); }}
        >
          <LogOut className="size-4" /> خروج و ورود با حساب دیگر
        </button>
      </div>
    );
  }

  if (recoverMfa && audience === 'staff') return <MfaRecovery onBack={() => setRecoverMfa(false)} />;

  if (mfa) {
    return (
      <div>
        <h2 className="text-lg font-bold text-navy-900">تأیید دومرحله‌ای</h2>
        <p className="mt-1 text-sm text-navy-500">{mfa.message}</p>
        <div className="mt-5 space-y-4">
          <Field label="کد تأیید">
            <Input value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} inputMode="numeric" dir="ltr" className="text-center tracking-[0.5em]" maxLength={8} />
          </Field>
          {mfa.mode === 'otp' && debugCode && <p dir="ltr">Development only: {debugCode}</p>}
          {error && <p className="text-xs text-rose-700">{error}</p>}
          {sessionCheck}
          <Button className="w-full" loading={loading} onClick={submitMfa}>تأیید و ورود</Button>
          {audience === 'staff' && <button className="w-full text-xs text-accent" onClick={() => setRecoverMfa(true)}>دسترسی به کد دومرحله‌ای را از دست داده‌ام</button>}
          <button className="w-full text-xs text-navy-500 hover:text-navy-800" onClick={() => setMfa(null)}>بازگشت</button>
        </div>
      </div>
    );
  }

  const showModeToggle = otpEnabled && passwordEnabled;

  return (
    <div>
      {showModeToggle && (
        <div className="mb-5 flex gap-1 rounded-2xl bg-surface-3 p-1">
          <button onClick={() => { setMode('otp'); setError(''); }} className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-sm transition', mode === 'otp' ? 'bg-surface font-bold text-navy-900 shadow-sm' : 'text-navy-600')} aria-pressed={mode === 'otp'}>
            <Smartphone className="size-4" /> کد یک‌بارمصرف
          </button>
          <button onClick={() => { setMode('password'); setError(''); }} className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-sm transition', mode === 'password' ? 'bg-surface font-bold text-navy-900 shadow-sm' : 'text-navy-600')} aria-pressed={mode === 'password'}>
            <KeyRound className="size-4" /> نام کاربری و رمز
          </button>
        </div>
      )}

      {!otpEnabled && !passwordEnabled && (
        <p className="rounded-2xl bg-amber-50 px-3 py-3 text-sm text-amber-700">روش ورود توسط مدیر سامانه غیرفعال شده است. با دفتر تماس بگیرید.</p>
      )}

      {audience === 'staff' && <button className="mb-4 text-xs text-accent" onClick={() => setRecoverMfa(true)}>بازیابی ورود دومرحله‌ای</button>}

      {mode === 'otp' && otpEnabled && (
        <div className="space-y-4">
          {step === 'request' ? (
            <>
              <div className="rounded-3xl border border-line bg-gradient-to-b from-brand-50/60 to-white p-4 sm:p-5">
                <div className="mb-4 flex items-start gap-3">
                  <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-white text-brand-700 shadow-sm ring-1 ring-brand-100">
                    <Smartphone className="size-5" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-navy-900">
                      {audience === 'customer' ? 'ورود با شماره موبایل' : 'ورود با کد یک‌بارمصرف'}
                    </p>
                    <p className="mt-1 text-xs leading-6 text-navy-500">
                      {audience === 'customer'
                        ? 'شماره موبایل خود را وارد کنید. کد تأیید برای شما ارسال می‌شود.'
                        : 'شماره موبایل خود را وارد کنید تا کد تأیید ارسال شود.'}
                    </p>
                  </div>
                </div>

                <Field label="شماره موبایل" hint="مثال: 09123456789" required>
                  <Input
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="09123456789"
                    inputMode="tel"
                    dir="ltr"
                    className="text-left text-base tracking-wide"
                    autoComplete="tel"
                  />
                </Field>
              </div>

              {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-700">{error}</p>}
              {sessionCheck}
              <Button className="w-full" loading={loading} onClick={requestOtp} disabled={mobile.replace(/\D/g, '').length < 10}>
                {audience === 'customer' ? 'ارسال کد ورود' : 'دریافت کد تأیید'}
                <ArrowLeft className="size-4" />
              </Button>
            </>
          ) : (
            <>
              <div className="rounded-3xl border border-line bg-gradient-to-b from-brand-50/60 to-white p-4 sm:p-5">
                <div className="mb-4 text-center">
                  <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-white text-brand-700 shadow-sm ring-1 ring-brand-100">
                    <ShieldCheck className="size-5" />
                  </div>
                  <p className="text-sm font-bold text-navy-900">کد تأیید را وارد کنید</p>
                  <p className="mt-1.5 text-xs leading-6 text-navy-500">
                    کد ارسال‌شده به شماره <span dir="ltr" className="font-semibold text-navy-800">{mobile}</span> را وارد کنید.
                  </p>
                </div>

                <Field label="کد تأیید" required>
                  <OtpInput value={code} onChange={setCode} length={codeLength} autoFocus />
                </Field>

                {debugCode && (
                  <div className="mt-4 flex items-start gap-2 rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
                    <Info className="mt-0.5 size-4 shrink-0" />
                    <span>حالت توسعه: پیامک واقعی ارسال نشده است. کد آزمایشی: <b dir="ltr">{debugCode}</b></span>
                  </div>
                )}
              </div>

              <SliderCaptcha
                purpose={audience === 'staff' ? 'login_staff' : 'login_customer'}
                audience={audience}
                identifier={mobile}
                resetKey={captchaResetKey}
                onSolve={setCaptcha}
                onClear={() => setCaptcha(null)}
              />
              {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-700">{error}</p>}
              {sessionCheck}
              <Button className="w-full" loading={loading} onClick={verifyOtp} disabled={code.length < 4}>
                تایید و ادامه
              </Button>
              <div className="flex items-center justify-between gap-2 text-xs">
                <button type="button" className="btn-ghost btn-sm" onClick={() => { setStep('request'); setCode(''); setError(''); }}>
                  تغییر شماره
                </button>
                <button type="button" className="btn-soft btn-sm" disabled={countdown > 0 || loading} onClick={requestOtp}>
                  <RefreshCw className="size-3.5" />
                  {countdown > 0 ? `ارسال مجدد در ${countdown} ثانیه` : 'ارسال مجدد کد'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {mode === 'password' && passwordEnabled && (
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void passwordLogin(); }}>
          <Field label={audience === 'staff' ? 'نام کاربری یا موبایل' : 'نام کاربری، موبایل یا ایمیل'} required>
            <Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} dir="ltr" className="text-left" autoComplete="username" />
          </Field>
          <Field label="رمز عبور" required>
            <div className="relative">
              <Input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                dir="ltr"
                className="text-left pl-10"
                autoComplete="current-password"
              />
              <button type="button" onClick={() => setShowPassword((v) => !v)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-navy-400 hover:bg-surface-3" aria-label="نمایش رمز">
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </Field>
          <SliderCaptcha
            purpose={audience === 'staff' ? 'login_staff' : 'login_customer'}
            audience={audience}
            identifier={identifier}
            resetKey={captchaResetKey}
            onSolve={setCaptcha}
            onClear={() => setCaptcha(null)}
          />
          {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-700">{error}</p>}
          {sessionCheck}
          <Button type="submit" className="w-full" loading={loading}>ورود</Button>
        </form>
      )}
    </div>
  );
}

/** Customer login and registration share one phone-first OTP entry. */
export function LoginPage() {
  return <CustomerPhoneFirstFlow />;
}

/**
 * Staff door — deliberately not linked from any public page. Office staff
 * know this address; customers (and casual scanners) never see it.
 */
export function StaffLoginPage() {
  const brand = useBrand();
  useSeo({ title: `ورود کارکنان | ${brand.name}`, description: `ورود کارکنان ${brand.name}.`, canonical: '/login-admin', noindex: true });

  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden bg-shell px-4 py-10 text-shell-fg">
      <div aria-hidden="true" className="pointer-events-none absolute -top-32 right-[8%] size-96 rounded-full bg-brand-500/15 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 left-[6%] size-80 rounded-full bg-brand-400/10 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute top-1/3 left-[16%] size-56 rounded-full border-2 border-dashed border-shell-line" />

      <div className="relative w-full max-w-md animate-in">
        <div className="mb-6 flex flex-col items-center text-center">
          <BrandMark className="size-16" />
          <h1 className="mt-4 text-xl font-black text-shell-fg">{brand.name}</h1>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-shell-muted">
            <LockKeyhole className="size-3.5" /> درگاه اختصاصی ورود کارکنان و مدیران دفتر
          </p>
        </div>

        <div className="card card-pad shadow-2xl">
          <LoginPanel audience="staff" />
          <Link to="/reset-password" className="mt-3 block text-center text-xs text-navy-500 hover:text-navy-800">رمز عبور خود را فراموش کرده‌اید؟ بازیابی با ایمیل</Link>
        </div>

        <p className="mt-5 flex items-center justify-center gap-2 text-center text-[11px] leading-6 text-shell-muted">
          <ShieldCheck className="size-4 shrink-0" />
          تلاش‌های ورود ثبت و پایش می‌شوند. اگر رمز را فراموش کرده‌اید، از «بازیابی با ایمیل» استفاده کنید یا با مدیر کل سامانه تماس بگیرید.
        </p>
      </div>
    </div>
  );
}

/** Legacy /register links land on the same unified customer phone flow. */
export function RegisterPage() {
  return <CustomerPhoneFirstFlow />;
}

export function LegalPage() {
  const brand = useBrand();
  const [data, setData] = useState<{ terms: string; privacy: string; officeName: string } | null>(null);
  useSeo({
    title: `قوانین و حریم خصوصی | ${brand.name}`,
    description: `شرایط استفاده و سیاست حریم خصوصی ${brand.name} را بخوانید.`,
    canonical: '/legal',
    type: 'website',
    ogTitle: `قوانین و حریم خصوصی | ${brand.name}`,
    ogDescription: `شرایط استفاده و سیاست حریم خصوصی ${brand.name}.`,
    siteName: brand.name,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', name: `قوانین و حریم خصوصی | ${brand.name}`, url: typeof window !== 'undefined' ? `${window.location.origin}/legal` : '/legal', inLanguage: 'fa-IR' },
        { '@type': 'BreadcrumbList', itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'خانه', item: typeof window !== 'undefined' ? `${window.location.origin}/` : '/' },
          { '@type': 'ListItem', position: 2, name: 'قوانین و حریم خصوصی', item: typeof window !== 'undefined' ? `${window.location.origin}/legal` : '/legal' },
        ] },
      ],
    },
  });
  useEffect(() => {
    api.get<{ data: any }>('/api/settings/legal').then((res) => setData(res.data)).catch(() => setData({ terms: '', privacy: '', officeName: '' }));
  }, []);

  return (
    <PublicLayout>
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-bold text-navy-900">شرایط استفاده و حریم خصوصی</h1>
        <div className="card card-pad mt-5 prose-fa">
          <h2>شرایط استفاده</h2>
          {data?.terms ? <p className="whitespace-pre-wrap">{data.terms}</p> : (
            <p className="text-navy-500">متن شرایط استفاده در حال آماده‌سازی است.</p>
          )}
          <h2>حریم خصوصی</h2>
          {data?.privacy ? <p className="whitespace-pre-wrap">{data.privacy}</p> : (
            <p className="text-navy-500">
              اطلاعات هویتی و مدارک شما فقط برای انجام خدمت درخواستی و توسط کارشناسان مجاز دفتر استفاده می‌شود.
              دسترسی‌ها در تاریخچه عملیات سامانه ثبت می‌شود و پرداخت‌ها از طریق درگاه معتبر انجام می‌گیرد.
            </p>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}

export function NotFoundPage() {
  const brand = useBrand();
  useSeo({ title: `صفحه یافت نشد | ${brand.name}`, description: 'صفحه مورد نظر یافت نشد.', noindex: true });
  return (
    <PublicLayout>
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <p className="text-6xl font-black text-brand-400">۴۰۴</p>
        <h1 className="mt-3 text-xl font-bold text-navy-900">صفحه مورد نظر یافت نشد</h1>
        <p className="mt-2 text-sm text-navy-500">ممکن است نشانی تغییر کرده باشد یا دسترسی به این صفحه مجاز نباشد.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Link to="/" className="btn-primary">صفحه اصلی</Link>
          <Link to="/services" className="btn-ghost">فهرست خدمات</Link>
        </div>
      </div>
    </PublicLayout>
  );
}

/* ------------------------------ password reset ---------------------------- */

export function ResetPasswordPage() {
  const brand = useBrand();
  useSeo({ title: `بازیابی رمز کارکنان | ${brand.name}`, description: 'بازیابی رمز کارکنان با لینک یک‌بارمصرف ایمیل.', canonical: '/reset-password', noindex: true });
  const navigate = useNavigate();
  const { notify } = useToast();
  const [searchParams] = useSearchParams();
  const linkToken = searchParams.get('token') ?? '';
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [emailRequested, setEmailRequested] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const requestEmail = async () => {
    setLoading(true); setError('');
    try {
      const res = await api.post<{ data: { message: string } }>('/api/auth/password/reset-email/request', { identifier });
      setEmailRequested(true);
      notify(res.data?.message ?? 'اگر حساب کارکنان با این مشخصات و ایمیل ثبت‌شده وجود داشته باشد، لینک بازیابی ارسال شد.', 'success');
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'خطا در ارسال لینک');
    } finally { setLoading(false); }
  };

  const confirmEmail = async () => {
    setLoading(true); setError('');
    try {
      await api.post('/api/auth/password/reset-email/confirm', { token: linkToken, newPassword: password });
      notify('رمز عبور تعیین شد. اکنون وارد درگاه کارکنان شوید.', 'success');
      navigate('/login-admin', { replace: true });
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'تعیین رمز ناموفق بود');
    } finally { setLoading(false); }
  };

  if (linkToken) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-md px-4 py-14">
          <div className="card card-pad">
            <h1 className="text-lg font-bold text-navy-900">تعیین رمز جدید کارکنان</h1>
            <p className="mt-1 text-sm leading-7 text-navy-500">لینک یک‌بارمصرف معتبر است. با ثبت رمز تازه، نشست‌های قبلی بسته می‌شوند.</p>
            <div className="mt-5 space-y-4">
              <Field label="رمز عبور جدید" hint="حداقل ۱۰ کاراکتر شامل حرف و رقم." required>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" className="text-left" autoComplete="new-password" />
              </Field>
              {error && <p className="text-xs text-rose-700">{error}</p>}
              <Button className="w-full" loading={loading} onClick={confirmEmail}>تعیین رمز جدید</Button>
              <Link to="/login-admin" className="block text-center text-xs text-navy-500 hover:text-navy-800">بازگشت به ورود کارکنان</Link>
            </div>
          </div>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <div className="mx-auto max-w-md px-4 py-14">
        <div className="card card-pad">
          <h1 className="text-lg font-bold text-navy-900">بازیابی رمز کارکنان</h1>
          <p className="mt-2 text-sm leading-7 text-navy-500">لینک یک‌بارمصرف فقط برای حساب کارکنان به ایمیل ثبت‌شده ارسال می‌شود. مشتریان رمز عبور ندارند و با کد شش‌رقمی موبایل وارد می‌شوند.</p>
          <div className="mt-5 space-y-4">
            <Field label="نام کاربری یا ایمیل کارکنان" required>
              <Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} dir="ltr" className="text-left" autoComplete="username" />
            </Field>
            {emailRequested && (
              <p className="rounded-lg bg-emerald-50 p-3 text-xs leading-6 text-emerald-800">
                اگر حساب کارکنان با این مشخصات و ایمیل ثبت‌شده وجود داشته باشد، لینک بازیابی ارسال شد. صندوق ورودی (و پوشهٔ اسپم) را بررسی کنید؛ لینک ۳۰ دقیقه اعتبار دارد.
              </p>
            )}
            {error && <p className="text-xs text-rose-700">{error}</p>}
            <Button className="w-full" loading={loading} onClick={requestEmail}>ارسال لینک بازیابی</Button>
            <Link to="/login-admin" className="block text-center text-xs text-navy-500 hover:text-navy-800">بازگشت به ورود کارکنان</Link>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}

/** Landing page of the emailed verification link. The confirm endpoint is
 * account-scoped, so the person must be logged in; the page says so plainly
 * instead of failing silently. */
export function VerifyEmailPage() {
  const brand = useBrand();
  useSeo({ title: `تأیید ایمیل | ${brand.name}`, description: 'تأیید نشانی ایمیل حساب کاربری.', canonical: '/verify-email', noindex: true });
  const { notify } = useToast();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error' | 'auth'>('idle');
  const [message, setMessage] = useState('');

  const confirm = async () => {
    setState('working');
    try {
      await api.post('/api/auth/email/verify/confirm', { proof: token });
      setState('done');
      notify('ایمیل شما تأیید شد.', 'success');
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 401) {
        setState('auth');
        setMessage('برای تأیید ایمیل ابتدا وارد حساب خود شوید، سپس دوباره همین لینک را باز کنید.');
      } else {
        setState('error');
        setMessage(err instanceof ApiFailure ? err.message : 'تأیید ناموفق بود.');
      }
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-md px-4 py-14">
        <div className="card card-pad text-center">
          <h1 className="text-lg font-bold text-navy-900">تأیید ایمیل</h1>
          {state === 'done' ? (
            <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">✅ ایمیل شما با موفقیت تأیید شد.</p>
          ) : (
            <>
              <p className="mt-2 text-sm text-navy-500">برای تأیید نشانی ایمیل حساب خود، دکمهٔ زیر را بزنید.</p>
              {message && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-6 text-amber-800">{message}</p>}
              <Button className="mt-4 w-full" loading={state === 'working'} onClick={confirm} disabled={!token}>تأیید ایمیل من</Button>
              {!token && <p className="mt-2 text-xs text-rose-700">توکن تأیید در نشانی وجود ندارد؛ از لینک داخل ایمیل استفاده کنید.</p>}
            </>
          )}
          <Link to="/app" className="mt-4 block text-xs text-navy-500 hover:text-navy-800">بازگشت به سامانه</Link>
        </div>
      </div>
    </PublicLayout>
  );
}

export { AssistantPage } from './Assistant';
