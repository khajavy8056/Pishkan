import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, Gift, Headset, LockKeyhole, MapPin, MessageSquareText, PhoneCall, ShieldCheck, Smartphone, Sparkles, UserRound, X } from 'lucide-react';
import clsx from 'clsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { OtpInput } from '../OtpInput';
import { SliderCaptcha, type CaptchaSolve } from '../captcha/SliderCaptcha';
import { PublicLayout } from '../public-layout';
import { Button, Field, Input, Select, useToast } from '../ui';
import { BrandLockup, BrandMark, useBrand } from '../../lib/brand';
import { useAuth, homeFor, safeNextPath } from '../../lib/auth';
import { useSeo } from '../../lib/seo';
import { api, ApiFailure } from '../../lib/api';
import { clearReferral, getReferral, saveReferral } from '../../lib/referral';
import { ThemeToggle } from '../../lib/theme';

type DeliveryChannel = 'sms' | 'voice';
type CustomerFlow = 'login' | 'register';
type Step = 'phone' | 'code' | 'details' | 'pending';
type Presentation = 'page' | 'modal';
type CustomerPhoneFirstFlowProps = { presentation?: Presentation; onClose?: () => void };
type CityOption = { id: string; name: string; province: string };

const toAsciiDigits = (value: string) => value.replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10));
const fa = (value: number) => new Intl.NumberFormat('fa-IR').format(value);
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** One customer entrance: the server selects login or registration from the mobile number. */
export function CustomerPhoneFirstFlow({ presentation = 'page', onClose }: CustomerPhoneFirstFlowProps = {}) {
  const brand = useBrand();
  const { user, refresh, setUser } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { notify } = useToast();
  const nextPath = safeNextPath(params.get('next'), 'customer');
  const [step, setStep] = useState<Step>('phone');
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [flow, setFlow] = useState<CustomerFlow>('login');
  const [deliveredChannel, setDeliveredChannel] = useState<DeliveryChannel>('sms');
  const [countdown, setCountdown] = useState(0);
  const [expiresIn, setExpiresIn] = useState(0);
  const [debugCode, setDebugCode] = useState('');
  const [verified, setVerified] = useState(false);
  const [registrationToken, setRegistrationToken] = useState('');
  const [registrationComplete, setRegistrationComplete] = useState(false);
  const [fullName, setFullName] = useState('');
  const [province, setProvince] = useState('');
  const [cityId, setCityId] = useState('');
  const [cities, setCities] = useState<CityOption[]>([]);
  const [citiesLoading, setCitiesLoading] = useState(false);
  const [citiesError, setCitiesError] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaSolve | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [captchaRetryPending, setCaptchaRetryPending] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const verifyInFlightRef = useRef(false);
  const verifyCodeRef = useRef<(event?: React.FormEvent) => Promise<void>>(async () => undefined);

  const normalizedMobile = toAsciiDigits(mobile).replace(/\D/g, '');
  const validMobile = /^09\d{9}$/.test(normalizedMobile);

  useSeo(presentation === 'page' ? {
    title: `ورود یا ثبت‌نام با شماره موبایل | ${brand.name}`,
    description: `ورود مشتریان ${brand.name} فقط با شماره موبایل و کد یک‌بارمصرف.`,
    canonical: '/login',
    siteName: brand.name,
    ogTitle: `ورود با شماره موبایل | ${brand.name}`,
    ogDescription: `برای ورود یا ساخت حساب، شماره موبایل خود را تأیید کنید.`,
  } : null);

  useEffect(() => {
    if (presentation !== 'modal') return undefined;
    const previousOverflow = document.body.style.overflow;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      const phoneField = dialogRef.current?.querySelector<HTMLElement>('input:not([disabled])');
      const firstAction = dialogRef.current?.querySelector<HTMLElement>('button:not([disabled])');
      (phoneField ?? firstAction)?.focus();
    }, 0);
    const onDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.tabIndex >= 0);
      if (focusable.length === 0) { event.preventDefault(); dialogRef.current.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onDialogKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', onDialogKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [presentation, onClose]);

  useEffect(() => {
    const referral = params.get('ref');
    if (referral) saveReferral(referral);
  }, [params]);

  useEffect(() => {
    if (user?.kind === 'customer') navigate(homeFor(user), { replace: true });
  }, [user, navigate]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (expiresIn <= 0) return;
    const timer = window.setTimeout(() => setExpiresIn((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [expiresIn]);

  useEffect(() => {
    if (step !== 'details') return;
    setReferralCode((current) => current || getReferral());
    let active = true;
    setCitiesLoading(true);
    setCitiesError('');
    api.get<{ data: CityOption[] }>('/api/public/cities')
      .then((response) => { if (active) setCities(response.data); })
      .catch(() => { if (active) setCitiesError('دریافت فهرست شهرها ناموفق بود. دوباره تلاش کنید.'); })
      .finally(() => { if (active) setCitiesLoading(false); });
    return () => { active = false; };
  }, [step]);

  const refreshCaptcha = () => {
    setCaptcha(null);
    setCaptchaResetKey((key) => key + 1);
  };

  const requestCode = async (channel: DeliveryChannel = 'sms') => {
    setError('');
    setLoading(true);
    try {
      const response = await api.post<{ data: {
        sent: boolean; debugCode?: string; resendIn: number; expiresIn: number; codeLength?: number;
        channel?: DeliveryChannel; flow?: CustomerFlow; error?: string;
      } }>('/api/auth/otp/request', {
        mobile: normalizedMobile,
        kind: 'customer',
        purpose: 'customer',
        channel,
      });
      const result = response.data;
      if (!result.sent && !result.debugCode) throw new Error(result.error || 'ارسال کد انجام نشد.');
      const actualChannel = result.channel ?? channel;
      setFlow(result.flow ?? 'login');
      setDeliveredChannel(actualChannel);
      setRegistrationToken('');
      setRegistrationComplete(false);
      setCode('');
      setCaptcha(null);
      setCaptchaRetryPending(false);
      setDebugCode(result.debugCode ?? '');
      setCountdown(result.resendIn ?? 60);
      setExpiresIn(result.expiresIn ?? 120);
      setVerified(false);
      setStep('code');
      refreshCaptcha();
      if (result.sent) {
        notify(actualChannel === 'voice' ? 'کد تأیید از طریق تماس صوتی ارسال شد.' : 'کد تأیید پیامکی ارسال شد.', 'success');
      } else {
        notify(result.error ?? 'کد آزمایشی آماده است.', 'info');
      }
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : err instanceof Error ? err.message : 'ارسال کد انجام نشد.');
    } finally {
      setLoading(false);
    }
  };

  const finishSession = async (isNewCustomer: boolean) => {
    let me = null;
    try { me = await refresh(); } catch { /* retry once after the Set-Cookie response settles */ }
    if (!me) {
      await wait(220);
      try { me = await refresh(); } catch { /* handled below */ }
    }
    if (!me) {
      setUser(null);
      throw new Error('ورود انجام شد، اما نشست مرورگر تأیید نشد. اتصال را بررسی و دوباره تلاش کنید.');
    }
    if (me.kind !== 'customer') throw new Error('این درگاه مخصوص مشتریان است.');
    const destination = isNewCustomer || me.profileState?.complete === false
      ? '/app/profile'
      : (nextPath ?? homeFor(me));
    notify(isNewCustomer ? 'شماره تأیید شد؛ مشخصات حساب را تکمیل کنید.' : `خوش آمدید ${me.fullName ?? ''}`, 'success');
    navigate(destination, { replace: true });
  };

  const verifyCode = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (verifyInFlightRef.current) return;
    setError('');
    if (verified && flow === 'login') {
      verifyInFlightRef.current = true;
      setLoading(true);
      try { await finishSession(false); }
      catch (err) { setError(err instanceof Error ? err.message : 'بررسی نشست انجام نشد.'); }
      finally { verifyInFlightRef.current = false; setLoading(false); }
      return;
    }
    if (code.length !== 6) {
      setError('کد شش‌رقمی را کامل وارد کنید.');
      return;
    }
    if (expiresIn <= 0) {
      setError('اعتبار کد تمام شده است؛ کد تازه درخواست کنید.');
      return;
    }
    verifyInFlightRef.current = true;
    setLoading(true);
    let otpAccepted = false;
    try {
      const result = await api.post<any>('/api/auth/otp/customer/verify', {
        mobile: normalizedMobile,
        code,
        ...(captcha ? { captcha } : {}),
      });
      otpAccepted = true;
      setCaptcha(null);
      setCaptchaRetryPending(false);
      if (result.data.flow === 'register') {
        setRegistrationToken(result.data.registrationToken);
        setReferralCode(getReferral());
        setCode('');
        setStep('details');
        notify('شماره موبایل تأیید شد؛ مشخصات حساب را وارد کنید.', 'success');
        return;
      }
      setVerified(true);
      await wait(280);
      if (result.data?.requiresApproval) {
        clearReferral();
        setStep('pending');
        return;
      }
      clearReferral();
      await finishSession(false);
    } catch (err) {
      setVerified(otpAccepted);
      if (err instanceof ApiFailure && err.code === 'captcha_required') {
        setCaptchaRetryPending(true);
        refreshCaptcha();
      }
      setError(err instanceof ApiFailure ? err.message : err instanceof Error ? err.message : 'کد واردشده معتبر نیست.');
    } finally {
      verifyInFlightRef.current = false;
      setLoading(false);
    }
  };

  verifyCodeRef.current = verifyCode;

  useEffect(() => {
    if (!captchaRetryPending || !captcha || step !== 'code' || code.length !== 6 || loading) return;
    setCaptchaRetryPending(false);
    void verifyCodeRef.current();
  }, [captcha, captchaRetryPending, code, loading, step]);

  const submitRegistration = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (registrationComplete) {
      setLoading(true);
      try { await finishSession(true); }
      catch (err) { setError(err instanceof Error ? err.message : 'بررسی نشست انجام نشد.'); }
      finally { setLoading(false); }
      return;
    }
    const cleanName = fullName.trim().replace(/\s+/g, ' ');
    const cleanReferral = referralCode.trim();
    if (cleanName.length < 3) {
      setError('نام و نام خانوادگی را کامل وارد کنید.');
      return;
    }
    if (!cityId || !cities.some((city) => city.id === cityId)) {
      setError('استان و شهر محل سکونت را انتخاب کنید.');
      return;
    }
    if (cleanReferral && !/^[A-Za-z0-9_-]{16,128}$/.test(cleanReferral)) {
      setError('کد معرف باید یک کد دعوت معتبر باشد.');
      return;
    }
    if (!registrationToken) {
      setError('مهلت ثبت‌نام پایان یافته است؛ دوباره شماره موبایل را تأیید کنید.');
      return;
    }
    setLoading(true);
    try {
      const completion = await api.post<any>('/api/auth/otp/registration/complete', {
        registrationToken,
        fullName: cleanName,
        cityId,
        ...(cleanReferral ? { referralCode: cleanReferral } : {}),
      });
      setRegistrationComplete(true);
      if (cleanReferral) clearReferral();
      if (completion.data?.requiresApproval) {
        setStep('pending');
        notify('ثبت‌نام برای بررسی به دفتر ارسال شد.', 'success');
        return;
      }
      await finishSession(true);
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : err instanceof Error ? err.message : 'تکمیل ثبت‌نام انجام نشد.');
    } finally {
      setLoading(false);
    }
  };

  const goBackToPhone = () => {
    setStep('phone');
    setCode('');
    setError('');
    setDebugCode('');
    setVerified(false);
    setRegistrationToken('');
    setRegistrationComplete(false);
    setCaptcha(null);
    setCaptchaRetryPending(false);
  };

  const formatTime = (seconds: number) => `${fa(Math.floor(seconds / 60)).padStart(2, '۰')}:${fa(seconds % 60).padStart(2, '۰')}`;
  const provinces = Array.from(new Set(cities.map((city) => city.province))).sort((a, b) => a.localeCompare(b, 'fa'));
  const citiesInProvince = cities.filter((city) => city.province === province);

  const content = (
      <section className={clsx(
        'relative isolate',
        presentation === 'modal'
          ? 'max-h-[calc(100dvh-1rem)] w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-[2rem] bg-[#edf3ff] p-2 text-[#102447] shadow-2xl dark:bg-[#070d1d] dark:text-[#eff5ff] sm:max-h-[calc(100dvh-2.5rem)] sm:p-3'
          : 'overflow-hidden bg-[#edf3ff] py-8 text-[#102447] dark:bg-[#070d1d] dark:text-[#eff5ff] sm:py-12',
      )}>
        <div aria-hidden="true" className="pointer-events-none absolute -top-36 left-[8%] size-[30rem] rounded-full bg-[#7eb8ff]/35 blur-[110px] dark:bg-[#1759d7]/20" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-44 right-[6%] size-[32rem] rounded-full bg-[#b6a1ff]/35 blur-[125px] dark:bg-[#7c3aed]/15" />
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-[0.22] [background-image:radial-gradient(#5480cb_0.7px,transparent_0.7px)] [background-size:18px_18px] dark:opacity-[0.1]" />

        <div className={clsx(
          'relative mx-auto grid w-full items-center',
          presentation === 'modal'
            ? 'min-h-0 max-w-[470px] grid-cols-1 gap-0 px-0'
            : 'min-h-[min(760px,calc(100dvh-190px))] max-w-6xl gap-8 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(390px,470px)] lg:gap-16',
        )}>
          {presentation === 'page' && <div className="hidden lg:block" dir="rtl">
            <div className="inline-flex items-center gap-2 rounded-full border border-brand-500/20 bg-white/65 px-4 py-2 text-xs font-bold text-brand-800 shadow-sm backdrop-blur dark:border-blue-300/15 dark:bg-white/5 dark:text-blue-300">
              <LockKeyhole className="size-4" /> ورود امن با تأیید شماره موبایل
            </div>
            <h2 className="mt-6 max-w-xl text-4xl font-black leading-[1.55] text-[#102447] dark:text-white">
              خدمات پیشخوان،<br /><span className="bg-gradient-to-l from-blue-600 via-indigo-600 to-violet-600 bg-clip-text text-transparent dark:from-cyan-300 dark:via-blue-300 dark:to-violet-300">ساده و در دسترس</span>
            </h2>
            <p className="mt-4 max-w-lg text-sm leading-8 text-slate-600 dark:text-slate-700">
              یک شماره موبایل برای ورود و ساخت حساب کافی است. سامانه مسیر مناسب را خودش تشخیص می‌دهد؛ بدون نام کاربری و رمز عبور.
            </p>
            <div className="relative mt-9 flex h-60 max-w-lg items-center justify-center overflow-hidden rounded-[2rem] border border-white/70 bg-gradient-to-br from-white/80 via-blue-50/70 to-violet-100/70 shadow-xl shadow-blue-900/10 backdrop-blur-xl dark:border-white/10 dark:from-[#122653]/85 dark:via-[#111d3c]/80 dark:to-[#21163f]/80 dark:shadow-black/30">
              <div className="absolute size-48 rounded-full border border-blue-400/25 dark:border-blue-300/20" />
              <div className="absolute size-36 rounded-full border border-dashed border-violet-400/35 dark:border-violet-300/30" />
              <div className="relative grid size-28 place-items-center rounded-[2rem] bg-gradient-to-br from-blue-500 to-indigo-700 text-white shadow-2xl shadow-blue-600/35 dark:from-brand-700 dark:to-brand-600">
                <Smartphone className="size-12" strokeWidth={1.6} />
                <span className="absolute -bottom-2 -left-3 grid size-11 place-items-center rounded-2xl border-4 border-white bg-emerald-600 text-white shadow-lg dark:border-[#132346]"><CheckCircle2 className="size-5" /></span>
              </div>
              <Sparkles className="absolute right-[18%] top-[24%] size-6 text-violet-500 dark:text-violet-300" />
              <ShieldCheck className="absolute bottom-[20%] left-[18%] size-7 text-blue-500 dark:text-cyan-300" />
              <div className="absolute bottom-5 right-5 rounded-xl border border-white/70 bg-white/65 px-3 py-2 text-[11px] font-bold text-slate-700 backdrop-blur dark:border-white/10 dark:bg-white/5 dark:text-slate-700">سریع، امن، بدون رمز عبور</div>
            </div>
          </div>}

          <div className="mx-auto w-full max-w-[470px]" dir="rtl">
            <div className="relative overflow-hidden rounded-[2rem] border border-white/80 bg-white/80 p-5 shadow-[0_26px_80px_-30px_rgba(30,64,175,.36)] backdrop-blur-2xl dark:border-white/10 dark:bg-[#0b1530]/85 dark:shadow-[0_28px_90px_-34px_rgba(0,0,0,.85)] sm:p-7">
              <div aria-hidden="true" className="pointer-events-none absolute -right-20 -top-24 size-48 rounded-full bg-blue-400/15 blur-3xl dark:bg-blue-400/10" />
              <div aria-hidden="true" className="pointer-events-none absolute -bottom-20 -left-16 size-48 rounded-full bg-violet-400/15 blur-3xl dark:bg-violet-500/10" />

              <div className="relative flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    if (step === 'code' || (step === 'details' && !registrationComplete)) goBackToPhone();
                    else if (step === 'pending') { setStep('phone'); setMobile(''); setError(''); }
                    else if (presentation === 'modal') onClose?.();
                    else navigate('/');
                  }}
                  disabled={step === 'details' && registrationComplete}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white/70 px-3 py-2 text-xs font-bold text-slate-600 transition hover:border-blue-300 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-700 dark:hover:border-blue-300/30 dark:hover:text-white"
                >
                  {presentation === 'modal' && step === 'phone' ? <X className="size-4" /> : <ArrowRight className="size-4" />}
                  {presentation === 'modal' && step === 'phone' ? 'بستن' : 'بازگشت'}
                </button>
                <div className="flex items-center gap-2">
                  <div className="hidden sm:block"><BrandLockup compact /></div>
                  <BrandMark className="size-10 sm:hidden" />
                  <ThemeToggle />
                </div>
              </div>

              {step === 'phone' ? (
                <div className="relative mt-7">
                  <div className="mx-auto mb-5 grid size-[4.5rem] place-items-center rounded-[1.55rem] bg-gradient-to-br from-blue-500 to-indigo-700 text-white shadow-lg shadow-blue-700/25 ring-4 ring-blue-100/80 dark:from-brand-700 dark:to-brand-600 dark:ring-blue-400/10">
                    <Smartphone className="size-8" />
                  </div>
                  <div className="text-center">
                    <h1 className="text-2xl font-black tracking-tight text-[#132849] dark:text-white">ورود یا ثبت‌نام</h1>
                    <p className="mx-auto mt-2 max-w-sm text-sm leading-7 text-slate-500 dark:text-slate-700">
                      شماره موبایل را وارد کنید؛ برای حساب‌های موجود ورود انجام می‌شود و برای شماره‌های جدید، ثبت‌نام را ادامه می‌دهید.
                    </p>
                  </div>
                  <form className="mt-6 space-y-4" onSubmit={(event) => { event.preventDefault(); void requestCode('sms'); }}>
                    <Field label="شماره موبایل" hint="کد تأیید برای شما پیامک می‌شود؛ در مرحله بعد می‌توانید تماس صوتی را انتخاب کنید." required>
                      <div className="relative">
                        <Input
                          value={mobile}
                          onChange={(event) => setMobile(event.target.value)}
                          placeholder="09123456789"
                          inputMode="tel"
                          dir="ltr"
                          autoComplete="tel"
                          className="h-14 rounded-2xl border-slate-200 bg-white/90 pl-12 text-left text-lg font-bold tracking-[0.06em] shadow-inner shadow-slate-900/[0.02] placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-500 focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 dark:border-white/10 dark:bg-white/[0.06] dark:text-white dark:placeholder:text-slate-400"
                        />
                        <Smartphone className="absolute left-4 top-1/2 size-5 -translate-y-1/2 text-blue-500 dark:text-blue-300" />
                      </div>
                    </Field>
                    {error && <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-6 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-800">{error}</p>}
                    <Button type="submit" className="h-13 w-full rounded-2xl bg-gradient-to-l from-blue-600 via-indigo-600 to-violet-600 text-base font-extrabold text-white shadow-lg shadow-blue-700/25 transition hover:-translate-y-0.5 hover:shadow-xl disabled:opacity-60" loading={loading} disabled={!validMobile}>
                      دریافت کد با پیامک <ArrowLeft className="size-4" />
                    </Button>
                  </form>
                  <div className="mt-5 flex items-center justify-center gap-2 text-[11px] text-slate-500 dark:text-slate-500">
                    <LockKeyhole className="size-3.5 text-emerald-700 dark:text-emerald-300" /> شماره شما برای ورود امن و سریع استفاده می‌شود.
                  </div>
                </div>
              ) : step === 'code' ? (
                <div className="relative mt-6">
                  <div aria-hidden="true" className="relative mx-auto mb-4 flex h-28 w-48 items-center justify-center">
                    <span className="absolute h-24 w-40 rotate-[-12deg] rounded-[50%] border-2 border-blue-400/35 shadow-[0_0_28px_rgba(59,130,246,.18)] dark:border-cyan-300/25" />
                    <span className="absolute size-24 rounded-full bg-blue-400/20 blur-2xl dark:bg-violet-500/20" />
                    <div className="relative grid h-24 w-14 -rotate-[10deg] place-items-center rounded-[1.2rem] border-[3px] border-blue-200 bg-gradient-to-b from-slate-800 to-[#10234c] text-white shadow-xl shadow-blue-800/25 dark:border-blue-300/50 dark:from-[#0b1324] dark:to-[#10234c]">
                      <div className="absolute inset-1.5 rounded-[.85rem] bg-gradient-to-br from-blue-500 via-indigo-600 to-violet-700 dark:from-brand-700 dark:via-brand-600 dark:to-brand-700" />
                      <Smartphone className="relative size-8 opacity-50" />
                      <ShieldCheck className="absolute size-7 text-cyan-100 drop-shadow-[0_0_8px_rgba(103,232,249,.9)]" />
                    </div>
                    <span className="absolute bottom-1 left-[3.1rem] grid size-9 place-items-center rounded-xl border-2 border-white bg-emerald-600 text-white shadow-lg shadow-emerald-600/30 dark:border-[#101d3c]">
                      <CheckCircle2 className="size-5" />
                    </span>
                    <span className="absolute right-8 top-2 size-2.5 rounded-full bg-cyan-400 shadow-[0_0_14px_rgba(34,211,238,.9)]" />
                  </div>
                  <div className="text-center">
                    <h1 className="text-xl font-black text-[#132849] dark:text-white">تأیید شماره موبایل</h1>
                    <p className="mt-1.5 text-sm leading-6 text-slate-500 dark:text-slate-700">
                      کد تأیید برای شماره <b dir="ltr" className="inline-block font-extrabold text-slate-800 dark:text-white">{mobile}</b> ارسال شد؛ لطفاً کد شش‌رقمی را وارد کنید.
                    </p>
                    <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                      {deliveredChannel === 'voice' ? 'کد از طریق تماس صوتی اعلام شد.' : 'کد از طریق پیامک ارسال شد.'}
                      {' '}{flow === 'register' ? 'پس از تأیید، ساخت حساب را ادامه می‌دهید.' : 'پس از تأیید وارد حساب خود می‌شوید.'}
                    </p>
                  </div>

                  <form onSubmit={verifyCode} className="mt-6 space-y-4">
                    <OtpInput value={code} onChange={setCode} length={6} autoFocus verified={verified} onComplete={() => { void verifyCodeRef.current(); }} />
                    <div className={`flex items-center justify-center gap-1.5 text-[11px] ${expiresIn > 0 ? 'text-blue-700 dark:text-blue-300' : 'font-bold text-rose-700 dark:text-rose-300'}`}>
                      <Clock3 className="size-3.5" /> {expiresIn > 0 ? `اعتبار کد: ${formatTime(expiresIn)}` : 'اعتبار کد تمام شده است؛ کد تازه درخواست کنید.'}
                    </div>
                    {debugCode && <p className="rounded-xl border border-amber-300/50 bg-amber-50/90 px-3 py-2.5 text-center text-xs text-amber-900 dark:border-amber-300/20 dark:bg-amber-500/10 dark:text-amber-900">کد آزمایشی محیط توسعه: <b dir="ltr">{debugCode}</b></p>}
                    {flow === 'login' && <SliderCaptcha
                      purpose="login_customer"
                      audience="customer"
                      identifier={mobile}
                      resetKey={captchaResetKey}
                      onSolve={setCaptcha}
                      onClear={() => setCaptcha(null)}
                    />}
                    {verified && <div role="status" className="flex items-center justify-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="size-4" /> شماره موبایل تأیید شد</div>}
                    {error && <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-6 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-800">{error}</p>}
                    <Button type="submit" className={verified ? 'h-13 w-full rounded-2xl bg-emerald-600 text-base font-extrabold text-white shadow-lg shadow-emerald-700/20' : 'h-13 w-full rounded-2xl bg-gradient-to-l from-blue-600 via-indigo-600 to-violet-600 text-base font-extrabold text-white shadow-lg shadow-blue-700/25'} loading={loading} disabled={!verified && (code.length !== 6 || expiresIn === 0)}>
                      {verified ? 'کد تأیید شد' : flow === 'register' ? 'تأیید شماره و ادامه ثبت‌نام' : 'تأیید و ورود'}
                      {verified ? <CheckCircle2 className="size-4" /> : <ArrowLeft className="size-4" />}
                    </Button>
                  </form>

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button type="button" disabled={loading || countdown > 0} onClick={() => void requestCode('voice')} className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-blue-300/70 bg-gradient-to-l from-blue-700 to-blue-800 px-2 py-1.5 text-[11px] font-extrabold text-white shadow-md shadow-blue-800/15 transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-55 dark:border-blue-300/25 dark:from-brand-700 dark:to-brand-600">
                      <span className="flex items-center gap-1.5"><PhoneCall className="size-3.5 shrink-0" /> تماس صوتی</span>
                      {countdown > 0 && <span className="text-[9px] font-semibold opacity-85">پس از {fa(countdown)} ثانیه</span>}
                    </button>
                    <button type="button" disabled={loading || countdown > 0} onClick={() => void requestCode('sms')} className="flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl border border-violet-300/60 bg-gradient-to-l from-brand-700 via-brand-700 to-brand-600 px-2 py-1.5 text-[11px] font-extrabold text-white shadow-md shadow-blue-800/15 transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-55">
                      <span className="flex items-center gap-1.5"><MessageSquareText className="size-3.5 shrink-0" /> ارسال مجدد پیامک</span>
                      {countdown > 0 && <span className="text-[9px] font-semibold opacity-85">پس از {fa(countdown)} ثانیه</span>}
                    </button>
                  </div>
                  <p className="flex items-center justify-center gap-1.5 pt-2 text-[10px] text-slate-500 dark:text-slate-500"><Headset className="size-3.5" /> اگر کد را دریافت نکردید، با پشتیبانی تماس بگیرید.</p>
                </div>
              ) : step === 'details' ? (
                <div className="relative mt-6">
                  <div className="mx-auto mb-4 grid size-[4.25rem] place-items-center rounded-[1.45rem] bg-gradient-to-br from-blue-500 to-indigo-700 text-white shadow-lg shadow-blue-700/25 ring-4 ring-blue-100/80 dark:from-brand-700 dark:to-brand-600 dark:ring-blue-400/10"><UserRound className="size-8" /></div>
                  <div className="text-center">
                    <h1 className="text-xl font-black text-[#132849] dark:text-white">تکمیل اطلاعات حساب</h1>
                    <p className="mt-1.5 text-sm leading-6 text-slate-500 dark:text-slate-700">شماره <b dir="ltr" className="inline-block text-slate-800 dark:text-white">{mobile}</b> تأیید شد. نام و شهر را وارد کنید تا حساب ساخته شود.</p>
                  </div>
                  {registrationComplete && <p role="status" className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs leading-6 text-emerald-800 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:text-emerald-800">اطلاعات ثبت شد؛ برای جلوگیری از ثبت دوباره، فقط نشست را بررسی می‌کنیم.</p>}
                  <form onSubmit={submitRegistration} className="mt-5 space-y-4">
                    <Field label="نام و نام خانوادگی" hint="این نام در حساب و درخواست‌های شما نمایش داده می‌شود." required>
                      <Input value={fullName} onChange={(event) => setFullName(event.target.value)} maxLength={120} autoComplete="name" disabled={registrationComplete} />
                    </Field>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="استان محل سکونت" required>
                        <Select
                          value={province}
                          onChange={(event) => { setProvince(event.target.value); setCityId(''); }}
                          placeholder={citiesLoading ? 'در حال دریافت شهرها…' : 'انتخاب استان'}
                          options={provinces.map((name) => ({ value: name, label: name }))}
                          disabled={registrationComplete || citiesLoading || Boolean(citiesError)}
                        />
                      </Field>
                      <Field label="شهر محل سکونت" hint="شهر از فهرست رسمی انتخاب شود." required>
                        <Select
                          value={cityId}
                          onChange={(event) => setCityId(event.target.value)}
                          placeholder={province ? 'انتخاب شهر' : 'ابتدا استان را انتخاب کنید'}
                          options={citiesInProvince.map((city) => ({ value: city.id, label: city.name }))}
                          disabled={registrationComplete || !province || citiesLoading || Boolean(citiesError)}
                        />
                      </Field>
                    </div>
                    {citiesLoading && <p role="status" className="text-center text-xs text-slate-500 dark:text-slate-500">در حال دریافت فهرست شهرها…</p>}
                    {citiesError && <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-6 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-800">
                      <p>{citiesError}</p>
                      <button type="button" className="mt-1 font-extrabold underline underline-offset-2" onClick={() => {
                        setCitiesLoading(true); setCitiesError('');
                        void api.get<{ data: CityOption[] }>('/api/public/cities')
                          .then((response) => setCities(response.data))
                          .catch(() => setCitiesError('دریافت فهرست شهرها ناموفق بود. دوباره تلاش کنید.'))
                          .finally(() => setCitiesLoading(false));
                      }}>تلاش دوباره</button>
                    </div>}
                    <div className="rounded-2xl border border-blue-200/80 bg-blue-50/65 p-4 dark:border-blue-300/15 dark:bg-blue-400/[0.06]">
                      <div className="mb-1 flex items-center gap-2 text-sm font-extrabold text-slate-800 dark:text-white"><Gift className="size-4 text-blue-600 dark:text-blue-300" /> کد دعوت <span className="text-[10px] font-medium text-slate-500 dark:text-slate-500">اختیاری</span></div>
                      <p className="mb-3 text-xs leading-6 text-slate-500 dark:text-slate-700">اگر کسی شما را دعوت کرده، کد او را وارد کنید. کد پس از ساخت حساب به‌صورت امن ثبت می‌شود.</p>
                      <Field label="کد دعوت (اختیاری)">
                        <Input
                          value={referralCode}
                          onChange={(event) => { setReferralCode(event.target.value); if (event.target.value.trim()) saveReferral(event.target.value.trim()); else clearReferral(); }}
                          dir="ltr"
                          className="text-left"
                          placeholder="کد معرف"
                          autoComplete="off"
                          disabled={registrationComplete}
                        />
                      </Field>
                    </div>
                    <p className="flex items-start gap-2 rounded-xl bg-slate-100/75 px-3 py-2.5 text-[11px] leading-6 text-slate-600 dark:bg-white/[0.04] dark:text-slate-700"><MapPin className="mt-1 size-3.5 shrink-0 text-blue-600 dark:text-blue-300" />برای ثبت درخواست، کد ملی را هم بعداً در پروفایل تکمیل کنید.</p>
                    {error && <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs leading-6 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-800">{error}</p>}
                    <Button type="submit" className="h-13 w-full rounded-2xl bg-gradient-to-l from-blue-600 via-indigo-600 to-violet-600 text-base font-extrabold text-white shadow-lg shadow-blue-700/25" loading={loading} disabled={!registrationComplete && (citiesLoading || cities.length === 0)}>
                      {registrationComplete ? 'بررسی نشست و ادامه' : 'ساخت حساب و ادامه'} <ArrowLeft className="size-4" />
                    </Button>
                  </form>
                </div>
              ) : (
                <div className="relative mt-8 text-center">
                  <div className="mx-auto mb-4 grid size-16 place-items-center rounded-[1.5rem] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="size-9" /></div>
                  <h1 className="text-xl font-black text-slate-900 dark:text-white">{flow === 'register' ? 'درخواست ثبت‌نام ارسال شد' : 'حساب شما در انتظار تأیید است'}</h1>
                  <p className="mt-3 text-sm leading-7 text-slate-600 dark:text-slate-700">{flow === 'register' ? 'شماره موبایل و مشخصات شما برای بررسی به دفتر ارسال شد. پس از فعال‌شدن حساب، با همین شماره وارد شوید.' : 'پس از تأیید حساب، با همین شماره موبایل وارد شوید.'}</p>
                  <Button className="mt-6 w-full" onClick={() => { setStep('phone'); setMobile(''); setCode(''); setError(''); }}>بازگشت</Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
  );

  if (presentation === 'page') return <PublicLayout>{content}</PublicLayout>;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-slate-950/65 p-2 backdrop-blur-sm sm:p-5"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="ورود و ثبت‌نام" tabIndex={-1} className="my-auto w-full max-w-[486px] outline-none">
        {content}
      </div>
    </div>,
    document.body,
  );
}
