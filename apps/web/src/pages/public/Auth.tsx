import { OtpInput } from '../../components/OtpInput';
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
import { clearReferral, getReferral, saveReferral } from '../../lib/referral';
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

  const otpEnabled = audience === 'staff' ? Boolean(site?.authMethods.staffOtp) : (site?.authMethods.otp ?? false);
  const passwordEnabled = audience === 'staff' ? true : (site?.authMethods.password ?? false);
  const [mode, setMode] = useState<'otp' | 'password'>(otpEnabled ? 'otp' : 'password');

  useEffect(() => {
    if (otpEnabled && !passwordEnabled) setMode('otp');
    else if (!otpEnabled && passwordEnabled) setMode('password');
    else if (otpEnabled) setMode((m) => (m === 'password' && passwordEnabled ? 'password' : 'otp'));
  }, [otpEnabled, passwordEnabled]);

  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeLength, setCodeLength] = useState(5);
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
      const res = await api.post<{ data: { sent: boolean; debugCode?: string; resendIn: number; codeLength?: number; channel?: 'sms' | 'voice'; error?: string } }>('/api/auth/otp/request', { mobile, kind: audience });
      if (!res.data.sent && !res.data.debugCode) { setError(res.data.error ?? 'ارسال کد انجام نشد.'); return; }
      setCodeLength(res.data.codeLength ?? 5);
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
      const res = await api.post<any>('/api/auth/otp/verify', { mobile, code, kind: audience, ...(captcha ? { captcha } : {}) });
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
                      {audience === 'customer' ? 'ورود یا ثبت‌نام با شماره موبایل' : 'ورود با کد یک‌بارمصرف'}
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
                دریافت کد تأیید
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
          {audience === 'customer' && site?.authMethods.passwordReset && (
            <Link to="/reset-password" className="block text-center text-xs text-navy-500 hover:text-navy-800">رمز عبور خود را فراموش کرده‌اید؟</Link>
          )}
        </form>
      )}
    </div>
  );
}

/** Customer door — the only login linked from the public site. */
export function LoginPage() {
  const { site, setting } = useSite();
  const brand = useBrand();
  useSeo({
    title: `ورود مشتریان | ${brand.name}`,
    description: `ورود مشتریان به ${brand.name} برای ثبت درخواست، پیگیری پرونده و استفاده از خدمات آنلاین.`,
    canonical: '/login',
    siteName: brand.name,
    ogTitle: `ورود مشتریان | ${brand.name}`,
    ogDescription: `ورود به حساب کاربری و دسترسی به خدمات آنلاین ${brand.name}.`,
  });

  const otpEnabled = site?.authMethods?.otp ?? false;
  const passwordEnabled = site?.authMethods?.password ?? false;
  const registrationOpen = site?.authMethods?.registrationOpen ?? false;
  const otpOnly = otpEnabled && !passwordEnabled;

  return (
    <PublicLayout>
      <section className="hero-sky">
        <div className="mx-auto grid max-w-6xl items-stretch gap-6 px-4 py-10 sm:px-6 lg:grid-cols-2 lg:py-14">
          <div className="relative hidden overflow-hidden rounded-[2rem] shadow-2xl shadow-brand-900/20 ring-1 ring-white/40 lg:block">
            <img src={brand.heroImage} alt={brand.name} fetchPriority="high" decoding="async" className="absolute inset-0 size-full object-cover" />
            <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#071528]/88 via-[#071528]/30 to-transparent" />
            <div className="relative flex h-full flex-col justify-end p-8 text-white">
              <BrandLockup tone="light" />
              <p className="mt-5 max-w-sm text-sm leading-7 text-white/85">
                {setting('site.welcome_message') || 'با ورود به حساب، درخواست‌های خود را ثبت و پیگیری کنید، فاکتورها را ببینید و با کارشناس دفتر در ارتباط باشید.'}
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                <span className="glass-chip animate-floaty"><ShieldCheck className="size-4 text-emerald-600" /> امن و معتبر</span>
                <span className="glass-chip animate-floaty-delay"><Zap className="size-4 text-amber-500" /> سریع و آسان</span>
                <span className="glass-chip animate-floaty-slow"><Headset className="size-4 text-sky-600" /> پشتیبانی حرفه‌ای</span>
              </div>
            </div>
          </div>

          <div className="card card-pad mx-auto w-full max-w-lg self-center lg:mx-0">
            <div className="mb-6 text-center">
              <div className="mb-3 flex justify-center lg:hidden"><BrandMark className="size-14" /></div>
              <h1 className="text-xl font-black text-navy-900">{otpOnly ? 'ورود / ثبت‌نام' : 'ورود مشتریان'}</h1>
              <p className="mt-1.5 text-xs leading-6 text-navy-500">
                {otpOnly
                  ? `برای ورود یا ثبت‌نام در ${brand.shortName}، شماره موبایل خود را وارد کنید.`
                  : `خوش برگشتید! برای ادامه وارد حساب مشتری خود در ${brand.shortName} شوید.`}
              </p>
            </div>

            <LoginPanel audience="customer" />

            {registrationOpen && !otpOnly && (
              <p className="mt-5 border-t border-line pt-4 text-center text-xs text-navy-500">
                حساب ندارید؟ <Link to="/register" className="font-bold text-accent hover:underline">ثبت‌نام مشتری جدید</Link>
              </p>
            )}
          </div>
        </div>
      </section>
    </PublicLayout>
  );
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

/* ------------------------------ registration ------------------------------ */

export function RegisterPage() {
  const { site } = useSite();
  const brand = useBrand();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNextPath(params.get('next'), 'customer');
  const { notify } = useToast();
  useSeo({
    title: `ثبت‌نام مشتری | ${brand.name}`,
    description: `ثبت‌نام در ${brand.name} و دسترسی به خدمات آنلاین، پیگیری پرونده و مدیریت درخواست‌ها.`,
    canonical: '/register',
    siteName: brand.name,
    ogTitle: `ثبت‌نام مشتری | ${brand.name}`,
    ogDescription: `ایجاد حساب کاربری در ${brand.name} برای ثبت و پیگیری درخواست‌ها.`,
  });

  const passwordEnabled = site?.authMethods?.password ?? false;
  const otpEnabled = site?.authMethods?.otp ?? false;
  const registrationOpen = site?.authMethods?.registrationOpen ?? false;
  // when password registration is disabled, fall back to OTP (mobile-only) flow
  const useOtpFlow = !passwordEnabled && otpEnabled;

  // When OTP code verification is the registration method, login and register are unified.
  useEffect(() => {
    if (useOtpFlow) {
      const q = params.toString();
      navigate(`/login${q ? `?${q}` : ''}`, { replace: true });
    }
  }, [useOtpFlow, navigate, params]);

  const [referralCode, setReferralCode] = useState(() => params.get('ref') || getReferral());
  const [form, setForm] = useState({ fullName: '', username: '', mobile: '', password: '', email: '', nationalId: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [needsVerification, setNeedsVerification] = useState(false);
  const [registered, setRegistered] = useState(false);

  // OTP flow state
  const [otpStep, setOtpStep] = useState<'request' | 'verify'>('request');
  const [otpCode, setOtpCode] = useState('');
  const [codeLength, setCodeLength] = useState(5);
  const [countdown, setCountdown] = useState(0);
  const [debugCode, setDebugCode] = useState('');

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const finishRegistration = async () => {
    const me = await refresh();
    if (!me) { setError('حساب ساخته شد، اما نشست تأیید نشد. از صفحه ورود وارد شوید یا دوباره بررسی کنید.'); return; }
    notify('خوش آمدید', 'success');
    navigate(me.profileState?.complete === false ? homeFor(me) : (next ?? homeFor(me)), { replace: true });
  };

  const submitPasswordRegister = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await api.post<any>('/api/auth/register', { ...form, username: form.username || undefined, ...(referralCode.trim() ? { referralCode: referralCode.trim() } : {}) });
      clearReferral();
      if (res.data?.requiresVerification) {
        setNeedsVerification(true);
        notify('حساب ساخته شد. کد تأیید پیامک شد.', 'info');
        return;
      }
      setRegistered(true);
      await finishRegistration();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'ثبت‌نام ناموفق بود');
    } finally {
      setLoading(false);
    }
  };

  const requestOtp = async () => {
    setError('');
    if (!form.mobile.trim()) { setError('شماره موبایل را وارد کنید.'); return; }
    setLoading(true);
    try {
      const res = await api.post<{ data: { sent: boolean; debugCode?: string; resendIn: number; codeLength?: number; channel?: 'sms' | 'voice'; error?: string } }>(
        '/api/auth/otp/request',
        { mobile: form.mobile, kind: 'customer' },
      );
      if (!res.data.sent && !res.data.debugCode) { setError(res.data.error ?? 'ارسال کد انجام نشد.'); return; }
      setCodeLength(res.data.codeLength ?? 5);
      setOtpStep('verify');
      setCountdown(res.data.resendIn ?? 60);
      setDebugCode(res.data.debugCode ?? '');
      if (res.data.sent) notify(res.data.channel === 'voice' ? 'تماس صوتی کد تأیید درخواست شد.' : 'کد تأیید ارسال شد.', 'success');
      else notify(res.data.error ?? 'ارسال پیامک انجام نشد.', 'error');
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'خطا در ارسال کد');
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post<any>('/api/auth/otp/verify', {
        mobile: form.mobile,
        code: otpCode,
        kind: 'customer',
        ...(referralCode.trim() ? { referralCode: referralCode.trim() } : {}),
      });
      clearReferral();
      await finishRegistration();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'کد وارد شده معتبر نیست');
    } finally {
      setLoading(false);
    }
  };

  if (useOtpFlow) {
    return null;
  }

  if (!registrationOpen) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-md px-4 py-16 text-center">
          <div className="card card-pad">
            <h1 className="text-lg font-bold text-navy-900">ثبت‌نام غیرفعال است</h1>
            <p className="mt-2 text-sm text-navy-500">در حال حاضر امکان ثبت‌نام عمومی وجود ندارد. برای ایجاد حساب با دفتر تماس بگیرید.</p>
            <Link to="/login" className="btn-primary mt-4">ورود</Link>
          </div>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <div className="mx-auto max-w-md px-4 py-12">
        <div className="card card-pad">
          <h1 className="text-lg font-bold text-navy-900">ایجاد حساب مشتری</h1>
          <p className="mt-1 text-sm text-navy-500">
            {useOtpFlow
              ? 'با شماره موبایل خود حساب بسازید یا وارد شوید. کد تأیید برای شما ارسال می‌شود.'
              : 'پس از ثبت‌نام می‌توانید درخواست ثبت کنید و وضعیت پرونده را دنبال کنید.'}
          </p>

          {needsVerification ? (
            <div className="mt-5 space-y-4">
              <p className="rounded-xl bg-brand-50 p-4 text-sm leading-7 text-brand-900">
                حساب شما ساخته شد. برای فعال‌سازی، کد ارسال‌شده به موبایل را وارد کنید.
              </p>
              <Link to={`/login`} className="btn-primary w-full">ورود با کد تأیید</Link>
            </div>
          ) : registered ? (
            <div className="mt-5 space-y-4" role="status">
              <p className="text-sm">حساب ساخته شد، اما بررسی نشست کامل نشد. ثبت‌نام را دوباره ارسال نکنید.</p>
              {error && <p className="text-xs text-rose-700">{error}</p>}
              <Button type="button" className="w-full" loading={loading} onClick={async () => {
                setLoading(true); setError('');
                try { await finishRegistration(); } catch (err) { setError(err instanceof Error ? err.message : 'بررسی نشست انجام نشد.'); } finally { setLoading(false); }
              }}>بررسی دوباره نشست</Button>
              <Link to="/login" className="btn-ghost w-full">رفتن به صفحه ورود</Link>
            </div>
          ) : useOtpFlow ? (
            <div className="mt-5 space-y-4">
              {otpStep === 'request' ? (
                <>
                  <Field label="کد دعوت (اختیاری)" hint="از لینک دعوت دریافت می‌شود یا می‌توانید آن را دستی وارد کنید.">
                    <Input value={referralCode} onChange={e => { setReferralCode(e.target.value); if (e.target.value) saveReferral(e.target.value); else clearReferral(); }} dir="ltr" />
                  </Field>
                  <Field label="شماره موبایل" required>
                    <Input value={form.mobile} onChange={set('mobile')} inputMode="tel" dir="ltr" className="text-left" placeholder="09123456789" />
                  </Field>
                  {error && <p className="text-xs text-rose-700">{error}</p>}
                  <Button type="button" className="w-full" loading={loading} onClick={requestOtp}>دریافت کد تأیید</Button>
                  <p className="text-center text-xs text-navy-500">
                    قبلاً ثبت‌نام کرده‌اید؟ <Link to="/login" className="text-accent hover:underline">ورود</Link>
                  </p>
                </>
              ) : (
                <form onSubmit={verifyOtp} className="space-y-4">
                  <p className="text-sm text-navy-600">
                    کد ارسال‌شده به <span dir="ltr" className="font-bold text-navy-900">{form.mobile}</span> را وارد کنید.
                  </p>
                  <OtpInput value={otpCode} onChange={setOtpCode} length={codeLength} autoFocus />
                  {debugCode ? (
                    <div className="flex items-start gap-2 rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-[11px] text-amber-800">
                      <Info className="mt-0.5 size-3.5 shrink-0" />
                      <span>کد آزمایشی (محیط توسعه): <b dir="ltr">{debugCode}</b></span>
                    </div>
                  ) : null}
                  {error && <p className="text-xs text-rose-700">{error}</p>}
                  <Button type="submit" className="w-full" loading={loading} disabled={otpCode.length < 4}>تأیید و ادامه</Button>
                  <div className="flex items-center justify-between text-xs text-navy-500">
                    <button type="button" onClick={() => { setOtpStep('request'); setOtpCode(''); setError(''); }} className="hover:text-navy-800">تغییر شماره</button>
                    <button type="button" disabled={countdown > 0 || loading} onClick={requestOtp} className="inline-flex items-center gap-1 text-accent disabled:opacity-50">
                      <RefreshCw className="size-3" />
                      {countdown > 0 ? `ارسال مجدد (${countdown})` : 'ارسال مجدد'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : !passwordEnabled && !otpEnabled ? (
            <div className="mt-5 space-y-4">
              <p className="rounded-xl bg-amber-50 p-4 text-sm leading-7 text-amber-900">
                ثبت‌نام آنلاین در حال حاضر فعال نیست. لطفاً با دفتر تماس بگیرید یا بعداً دوباره تلاش کنید.
              </p>
              <Link to="/login" className="btn-primary w-full">بازگشت به ورود</Link>
            </div>
          ) : (
            <form onSubmit={submitPasswordRegister} className="mt-5 space-y-4">
              <Field label="کد دعوت (اختیاری)" hint="از لینک دعوت دریافت می‌شود یا می‌توانید آن را دستی وارد کنید."><Input value={referralCode} onChange={e => { setReferralCode(e.target.value); if (e.target.value) saveReferral(e.target.value); else clearReferral(); }} dir="ltr" /></Field>
              <Field label="نام و نام خانوادگی" required>
                <Input value={form.fullName} onChange={set('fullName')} autoComplete="name" />
              </Field>
              <Field label="نام کاربری (اختیاری)" hint="حداقل ۳ حرف لاتین؛ با حرف شروع شود."><Input value={form.username} onChange={set('username')} autoComplete="username" dir="ltr" /></Field>
              <Field label="شماره موبایل" required>
                <Input value={form.mobile} onChange={set('mobile')} inputMode="tel" dir="ltr" className="text-left" placeholder="09123456789" />
              </Field>
              <Field label="کد ملی" hint="برای صدور فاکتور و پیگیری پرونده کاربرد دارد.">
                <Input value={form.nationalId} onChange={set('nationalId')} inputMode="numeric" dir="ltr" className="text-left" maxLength={10} />
              </Field>
              <Field label="ایمیل (اختیاری)">
                <Input type="email" value={form.email} onChange={set('email')} dir="ltr" className="text-left" />
              </Field>
              <Field label="رمز عبور" hint="حداقل ۸ کاراکتر شامل حرف و رقم." required>
                <Input type="password" value={form.password} onChange={set('password')} dir="ltr" className="text-left" autoComplete="new-password" />
              </Field>
              {error && <p className="text-xs text-rose-700">{error}</p>}
              <Button type="submit" className="w-full" loading={loading}>ثبت‌نام</Button>
              <p className="text-center text-xs text-navy-500">
                قبلاً ثبت‌نام کرده‌اید؟ <Link to="/login" className="text-accent hover:underline">ورود</Link>
              </p>
            </form>
          )}
        </div>
      </div>
    </PublicLayout>
  );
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
  useSeo({ title: `بازیابی رمز عبور | ${brand.name}`, description: 'بازیابی رمز عبور حساب کاربری.', canonical: '/reset-password', noindex: true });
  const navigate = useNavigate();
  const { notify } = useToast();
  const [searchParams] = useSearchParams();
  const linkToken = searchParams.get('token') ?? '';
  const [channel, setChannel] = useState<'email' | 'sms'>('email');
  const [identifier, setIdentifier] = useState('');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [codeLength, setCodeLength] = useState(5);
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<'request' | 'reset'>(linkToken ? 'reset' : 'request');
  const [emailRequested, setEmailRequested] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const requestEmail = async () => {
    setLoading(true); setError('');
    try {
      const res = await api.post<{ data: { message: string } }>('/api/auth/password/reset-email/request', { identifier });
      setEmailRequested(true);
      notify(res.data?.message ?? 'اگر حسابی با این مشخصات وجود داشته باشد، لینک بازیابی ارسال شد.', 'success');
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'خطا در ارسال لینک');
    } finally { setLoading(false); }
  };

  const confirmEmail = async () => {
    setLoading(true); setError('');
    try {
      await api.post('/api/auth/password/reset-email/confirm', { token: linkToken, newPassword: password });
      notify('رمز عبور تعیین شد. اکنون وارد شوید.', 'success');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'تعیین رمز ناموفق بود');
    } finally { setLoading(false); }
  };

  const request = async () => {
    setLoading(true); setError('');
    try {
      const res = await api.post<{ data: { sent: boolean; error?: string; codeLength?: number } }>('/api/auth/otp/request', { mobile, purpose: 'reset', kind: 'customer' });
      if (!res.data.sent) throw new Error(res.data.error ?? 'ارسال کد انجام نشد.');
      setCodeLength(res.data.codeLength ?? 5);
      setStep('reset');
      notify('کد بازیابی ارسال شد.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارسال کد');
    } finally { setLoading(false); }
  };

  const reset = async () => {
    setLoading(true); setError('');
    try {
      await api.post('/api/auth/password/reset', { mobile, code, newPassword: password });
      notify('رمز عبور تغییر کرد. اکنون وارد شوید.', 'success');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'بازیابی ناموفق بود');
    } finally { setLoading(false); }
  };

  // Arrived through the emailed one-time link: only the new password is asked.
  if (linkToken) {
    return (
      <PublicLayout>
        <div className="mx-auto max-w-md px-4 py-14">
          <div className="card card-pad">
            <h1 className="text-lg font-bold text-navy-900">تعیین رمز عبور جدید</h1>
            <p className="mt-1 text-sm text-navy-500">لینک بازیابی شما معتبر است. رمز تازه را تعیین کنید؛ همهٔ نشست‌های قبلی بسته می‌شوند.</p>
            <div className="mt-5 space-y-4">
              <Field label="رمز عبور جدید" hint="حداقل ۱۰ کاراکتر شامل حرف و رقم." required>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" className="text-left" />
              </Field>
              {error && <p className="text-xs text-rose-700">{error}</p>}
              <Button className="w-full" loading={loading} onClick={confirmEmail}>تعیین رمز جدید</Button>
              <Link to="/login" className="block text-center text-xs text-navy-500 hover:text-navy-800">بازگشت به ورود</Link>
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
          <h1 className="text-lg font-bold text-navy-900">بازیابی رمز عبور</h1>
          <p className="mt-1 text-sm text-navy-500">از طریق لینک ایمیل (کارکنان و مشتریان) یا کد پیامکی (مشتریان).</p>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant={channel === 'email' ? 'primary' : 'ghost'} size="sm" onClick={() => { setChannel('email'); setError(''); }}>لینک ایمیل</Button>
            <Button variant={channel === 'sms' ? 'primary' : 'ghost'} size="sm" onClick={() => { setChannel('sms'); setError(''); }}>کد پیامکی</Button>
          </div>
          <div className="mt-5 space-y-4">
            {channel === 'email' ? (
              <>
                <Field label="نام کاربری یا ایمیل" required>
                  <Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} dir="ltr" className="text-left" />
                </Field>
                {emailRequested && (
                  <p className="rounded-lg bg-emerald-50 p-3 text-xs leading-6 text-emerald-800">
                    اگر حسابی با این مشخصات و ایمیل ثبت‌شده وجود داشته باشد، لینک بازیابی ارسال شد. صندوق ورودی (و پوشهٔ اسپم) را بررسی کنید؛ لینک ۳۰ دقیقه اعتبار دارد.
                  </p>
                )}
                {error && <p className="text-xs text-rose-700">{error}</p>}
                <Button className="w-full" loading={loading} onClick={requestEmail}>ارسال لینک بازیابی</Button>
              </>
            ) : (
              <>
                <Field label="شماره موبایل" required>
                  <Input value={mobile} onChange={(e) => setMobile(e.target.value)} dir="ltr" className="text-left" inputMode="tel" />
                </Field>
                {step === 'reset' && (
                  <>
                    <Field label="کد پیامکی" required>
                      <OtpInput value={code} onChange={setCode} length={codeLength} />
                    </Field>
                    <Field label="رمز عبور جدید" hint="حداقل ۱۰ کاراکتر شامل حرف و رقم." required>
                      <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" className="text-left" />
                    </Field>
                  </>
                )}
                {error && <p className="text-xs text-rose-700">{error}</p>}
                <Button className="w-full" loading={loading} onClick={step === 'request' ? request : reset}>
                  {step === 'request' ? 'دریافت کد بازیابی' : 'تعیین رمز جدید'}
                </Button>
              </>
            )}
            <Link to="/login" className="block text-center text-xs text-navy-500 hover:text-navy-800">بازگشت به ورود</Link>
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
