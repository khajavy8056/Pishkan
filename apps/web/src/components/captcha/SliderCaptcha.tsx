import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api, ApiFailure } from '../../lib/api';

export type CaptchaSolve =
  | { provider: 'basic_slider'; challengeId: string; x: number }
  | { provider: 'arcaptcha'; challengeId: string; token: string };

type Challenge = {
  required: boolean;
  reason?: string;
  provider: string;
  challengeId: string;
  expiresInSeconds?: number;
  kind: 'slider' | 'external';
  slider?: { width: number; height: number; pieceSize: number; pad?: number; y: number; startX?: number; backgroundSvg: string; pieceSvg: string };
  external?: { siteKey: string; scriptUrl: string; widget: 'arcaptcha' };
};

type Status = 'idle' | 'loading' | 'ready' | 'verifying' | 'success' | 'wrong' | 'error';

function dataSvg(svg?: string) {
  if (!svg) return '';
  try {
    // base64 is the most reliable way to embed SVGs (including #id references).
    const bytes = new TextEncoder().encode(svg);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `data:image/svg+xml;base64,${btoa(binary)}`;
  } catch {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
}

export function SliderCaptcha({
  purpose,
  audience,
  identifier,
  onSolve,
  onClear,
  resetKey,
}: {
  purpose: 'login_staff' | 'login_customer';
  audience: 'staff' | 'customer';
  identifier: string;
  onSolve: (solve: CaptchaSolve | null) => void;
  onClear?: () => void;
  resetKey?: number;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState('');
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [revealed, setRevealed] = useState(audience === 'staff');
  const [solvedPayload, setSolvedPayload] = useState<CaptchaSolve | null>(null);
  const puzzleRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const startRef = useRef<{ pointerId: number; startX: number; originX: number } | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearCloseTimer = () => {
    if (closeTimer.current) { window.clearTimeout(closeTimer.current); closeTimer.current = null; }
  };

  const resetLocal = () => {
    clearCloseTimer();
    setChallenge(null);
    setError('');
    setDragX(0);
    setDragging(false);
    setStatus('idle');
    setSolvedPayload(null);
    onSolve(null);
    onClear?.();
  };

  const load = async (opts?: { openAfter?: boolean }) => {
    clearCloseTimer();
    setLoading(true);
    setError('');
    setDragX(0);
    setDragging(false);
    setStatus('loading');
    setSolvedPayload(null);
    onSolve(null);
    onClear?.();
    try {
      const res = await api.post<{ data: Challenge }>('/api/captcha/public/challenge', { purpose, audience, identifier: identifier || '' });
      const c = res.data;
      if (c.required) {
        setRevealed(true);
        setChallenge(c);
        setDragX(c.slider?.startX ?? 0);
        setStatus('ready');
        if (opts?.openAfter) setOpen(true);
      } else {
        // Not required now (customer low-risk) — keep hidden and mark as not needed.
        setChallenge(c);
        setRevealed(false);
        setStatus('idle');
        setOpen(false);
      }
    } catch (err) {
      if (audience === 'staff' || revealed || opts?.openAfter) {
        setChallenge(null);
        setStatus('error');
        setError(err instanceof ApiFailure ? err.message : 'بارگذاری اعتبارسنجی امنیتی ناموفق بود.');
        if (opts?.openAfter) setOpen(true);
      } else {
        setChallenge(null);
        setStatus('idle');
      }
    } finally {
      setLoading(false);
    }
  };

  // Probe on mount / reset so staff sees the gate and customer learns if required.
  useEffect(() => {
    void load();
    return () => clearCloseTimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purpose, audience, resetKey]);

  // Arcaptcha external widget
  useEffect(() => {
    if (!open || !challenge?.required || challenge.kind !== 'external' || challenge.provider !== 'arcaptcha' || !challenge.external) return;
    const ext = challenge.external;
    const containerId = `arcaptcha-${challenge.challengeId}`;
    let cancelled = false;
    const ensureScript = () => new Promise<void>((resolve, reject) => {
      const existing = document.querySelector(`script[data-arcaptcha="1"]`) as HTMLScriptElement | null;
      if (existing && (window as any).arcaptcha) return resolve();
      if (existing) { existing.addEventListener('load', () => resolve(), { once: true }); existing.addEventListener('error', () => reject(new Error('script')), { once: true }); return; }
      const s = document.createElement('script');
      s.src = ext.scriptUrl;
      s.async = true;
      s.defer = true;
      s.dataset.arcaptcha = '1';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('script'));
      document.head.appendChild(s);
    });

    ensureScript().then(() => {
      if (cancelled) return;
      const w = window as any;
      const container = document.getElementById(containerId);
      if (!container) return;
      container.innerHTML = '';
      const cbName = `__arcaptcha_${challenge.challengeId.replace(/[^a-zA-Z0-9]/g, '')}`;
      (window as any)[cbName] = (token: string) => {
        if (cancelled) return;
        const payload: CaptchaSolve = { provider: 'arcaptcha', challengeId: challenge.challengeId, token: String(token || '') };
        setSolvedPayload(payload);
        setStatus('success');
        onSolve(payload);
        closeTimer.current = window.setTimeout(() => setOpen(false), 700);
      };
      if (w.arcaptcha?.render) {
        try {
          w.arcaptcha.render(`#${containerId}`, { site_key: ext.siteKey, callback: cbName });
        } catch {
          container.innerHTML = `<div class="arcaptcha" data-site-key="${ext.siteKey}" data-callback="${cbName}"></div>`;
          try { w.arcaptcha.render?.(); } catch { /* ignore */ }
        }
      } else {
        container.innerHTML = `<div class="arcaptcha" data-site-key="${ext.siteKey}" data-callback="${cbName}"></div>`;
      }
    }).catch(() => {
      if (!cancelled) { setStatus('error'); setError('بارگذاری ویجت کپچا ناموفق بود. اتصال اینترنت را بررسی کنید.'); }
    });
    return () => { cancelled = true; };
  }, [open, challenge?.challengeId]);

  const begin = async () => {
    if (status === 'success' && solvedPayload) { setOpen(true); return; }
    setOpen(true);
    if (!challenge || !challenge.required || status === 'error' || status === 'wrong') {
      await load({ openAfter: true });
    }
  };

  const slider = challenge?.slider;
  const maxX = slider ? Math.max(0, slider.width - slider.pieceSize) : 0;
  const pad = slider ? (slider.pad ?? Math.round(slider.pieceSize * 0.2)) : 10;
  const progress = maxX > 0 ? dragX / maxX : 0;

  const submitSlider = async (xValue: number) => {
    if (!challenge || !slider) return;
    const x = Math.round(Math.max(0, Math.min(maxX, xValue)));
    setDragX(x);
    setStatus('verifying');
    setError('');
    try {
      const res = await api.post<{ data: { ok: boolean; code?: string; message?: string } }>('/api/captcha/public/verify', {
        challengeId: challenge.challengeId,
        purpose,
        audience,
        identifier: identifier || '',
        x,
      });
      if (res.data?.ok) {
        const payload: CaptchaSolve = { provider: 'basic_slider', challengeId: challenge.challengeId, x };
        setSolvedPayload(payload);
        setStatus('success');
        onSolve(payload);
        closeTimer.current = window.setTimeout(() => setOpen(false), 650);
        return;
      }
      setStatus('wrong');
      setError(res.data?.message || 'جای‌گذاری پازل درست نبود. دوباره تلاش کنید.');
      closeTimer.current = window.setTimeout(() => { void load({ openAfter: true }); }, 900);
    } catch (err) {
      setStatus('wrong');
      setError(err instanceof ApiFailure ? err.message : 'اعتبارسنجی ناموفق بود. دوباره تلاش کنید.');
      closeTimer.current = window.setTimeout(() => { void load({ openAfter: true }); }, 1100);
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (status !== 'ready' || !slider) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    startRef.current = { pointerId: e.pointerId, startX: e.clientX, originX: dragX };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId || !dragging || status !== 'ready' || !slider) return;
    const area = puzzleRef.current;
    const rect = area?.getBoundingClientRect();
    const areaWidth = rect?.width ?? slider.width;
    const scale = areaWidth / slider.width;
    const dx = (e.clientX - s.startX) / (scale || 1);
    setDragX(Math.max(0, Math.min(maxX, s.originX + dx)));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId || status !== 'ready') return;
    setDragging(false);
    startRef.current = null;
    void submitSlider(dragX);
  };

  // Staff: show the gate even while loading (fail-closed UX). Customer: invisible unless required.
  if (!revealed && audience !== 'staff') return null;
  if (audience !== 'staff' && !loading && !challenge?.required && status === 'idle') return null;

  const solved = status === 'success' && !!solvedPayload;
  const statusLabel = solved
    ? 'تأیید شد — ربات نیستید'
    : loading || status === 'loading'
      ? 'در حال آماده‌سازی اعتبارسنجی...'
      : status === 'error'
        ? 'اعتبارسنجی آماده نیست'
        : 'من ربات نیستم';

  const statusHint = solved
    ? 'اعتبارسنجی امنیتی با موفقیت انجام شد.'
    : status === 'error'
      ? 'برای تلاش دوباره کلیک کنید.'
      : 'برای ادامه روی این بخش کلیک کنید.';

  return (
    <>
      <button
        type="button"
        onClick={() => { if (solved) { setOpen(true); return; } void begin(); }}
        className={`group relative flex w-full items-center gap-3 overflow-hidden rounded-2xl border px-3.5 py-3.5 text-right shadow-sm transition-all duration-200 ${
          solved
            ? 'border-emerald-400/60 bg-emerald-50/80 hover:bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/15'
            : status === 'error'
              ? 'border-rose-300/80 bg-rose-50/80 hover:bg-rose-50 dark:border-rose-500/40 dark:bg-rose-500/10 dark:hover:bg-rose-500/15'
              : 'border-sky-200/90 bg-gradient-to-l from-sky-50/90 via-white to-white hover:border-sky-300 hover:shadow-md dark:border-sky-400/20 dark:from-sky-500/10 dark:via-surface-2 dark:to-surface-2 dark:hover:border-sky-400/35'
        }`}
        aria-label="اعتبارسنجی امنیتی"
        aria-expanded={open}
      >
        <span
          className={`flex size-7 shrink-0 items-center justify-center rounded-lg border-2 transition-all duration-200 ${
            solved
              ? 'border-emerald-500 bg-emerald-500 text-white shadow-sm shadow-emerald-500/25'
              : status === 'error'
                ? 'border-rose-400 bg-white text-rose-500 dark:bg-rose-500/10'
                : loading || status === 'loading'
                  ? 'border-sky-300 bg-white dark:border-sky-400/40 dark:bg-surface'
                  : 'border-slate-300 bg-white text-transparent shadow-[inset_0_1px_2px_rgba(15,23,42,0.08)] group-hover:border-sky-400 dark:border-slate-500/60 dark:bg-slate-800/80 dark:shadow-none dark:group-hover:border-sky-400/70'
          }`}
        >
          {solved ? (
            <CheckCircle2 className="size-4" />
          ) : status === 'error' ? (
            <AlertCircle className="size-4" />
          ) : loading || status === 'loading' ? (
            <span className="inline-block size-4 animate-spin rounded-full border-2 border-sky-200 border-t-sky-600 dark:border-sky-500/30 dark:border-t-sky-300" />
          ) : (
            <span className="size-3 rounded-[4px] bg-slate-100 dark:bg-slate-700/60" />
          )}
        </span>

        <span className="min-w-0 flex-1">
          <span className={`block text-[13px] font-semibold leading-5 ${solved ? 'text-emerald-800 dark:text-emerald-200' : status === 'error' ? 'text-rose-700 dark:text-rose-200' : 'text-slate-800 dark:text-navy-900'}`}>
            {statusLabel}
          </span>
          <span className={`mt-0.5 block text-[11px] leading-4 ${solved ? 'text-emerald-700/80 dark:text-emerald-300/80' : status === 'error' ? 'text-rose-600/80 dark:text-rose-300/80' : 'text-slate-500 dark:text-navy-500'}`}>
            {statusHint}
          </span>
        </span>

        <span className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[10px] font-medium ${
          solved
            ? 'border-emerald-200 bg-white/80 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
            : status === 'error'
              ? 'border-rose-200 bg-white/80 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
              : 'border-sky-200/80 bg-white/90 text-slate-600 dark:border-sky-400/20 dark:bg-surface dark:text-navy-400'
        }`}>
          <ShieldCheck className={`size-3.5 ${solved ? 'text-emerald-600 dark:text-emerald-300' : status === 'error' ? 'text-rose-500 dark:text-rose-300' : 'text-sky-600 dark:text-sky-300'}`} />
          <span>امنیت</span>
        </span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-900/55 p-4 backdrop-blur-sm sm:items-center" role="dialog" aria-modal="true" aria-label="اعتبارسنجی امنیتی">
          <div className="w-full max-w-[430px] overflow-hidden rounded-[28px] border border-slate-200/90 bg-white shadow-2xl dark:border-slate-700/60 dark:bg-surface" dir="rtl">
            <div className={`h-1 w-full ${solved ? 'bg-emerald-500' : status === 'wrong' || status === 'error' ? 'bg-rose-500' : 'bg-gradient-to-l from-sky-400 via-blue-500 to-sky-500'}`} />
            <div className="p-4 sm:p-5">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-navy-900">
                  <span className={`flex size-8 items-center justify-center rounded-xl ${solved ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'}`}>
                    <ShieldCheck className="size-4.5" />
                  </span>
                  {solved ? 'اعتبارسنجی انجام شد' : 'تأیید کنید ربات نیستید'}
                </div>
                <p className="mt-1.5 pr-10 text-[11px] leading-5 text-slate-500 dark:text-navy-500">
                  {solved ? 'می‌توانید پنجره را ببندید و ادامه دهید.' : 'قطعه پازل را بکشید و دقیقاً در جای خالی قرار دهید.'}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" className="inline-flex size-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 dark:border-line dark:bg-surface-2 dark:text-navy-500 dark:hover:text-navy-800" onClick={() => void load({ openAfter: true })} aria-label="تازه‌سازی چالش" title="تازه‌سازی">
                  <RefreshCw className={`size-4 ${loading || status === 'loading' ? 'animate-spin' : ''}`} />
                </button>
                <button type="button" className="inline-flex size-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 dark:border-line dark:bg-surface-2 dark:text-navy-500 dark:hover:text-navy-800" onClick={() => setOpen(false)} aria-label="بستن">
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {(loading || status === 'loading') && (
              <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 text-sm text-slate-500 dark:border-line dark:bg-surface-2/70 dark:text-navy-500">
                <span className="inline-block size-8 animate-spin rounded-full border-[3px] border-slate-200 border-t-sky-600 dark:border-line-strong dark:border-t-accent" />
                <span className="font-medium">در حال آماده‌سازی چالش امنیتی...</span>
              </div>
            )}

            {status === 'error' && !challenge?.slider && !loading && (
              <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-700 dark:text-rose-300">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p>{error || 'بارگذاری اعتبارسنجی امنیتی ناموفق بود.'}</p>
                    <button type="button" className="mt-3 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-medium hover:bg-rose-500/10" onClick={() => void load({ openAfter: true })}>تلاش دوباره</button>
                  </div>
                </div>
              </div>
            )}

            {challenge?.kind === 'external' && challenge.provider === 'arcaptcha' && status !== 'loading' && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-line dark:bg-surface-2/50">
                <div id={`arcaptcha-${challenge.challengeId}`} className="min-h-[88px] overflow-hidden rounded-xl" />
                {error ? <p className="mt-2 text-[11px] text-rose-600 dark:text-rose-300">{error}</p> : null}
                {solved ? <p className="mt-2 flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-300"><CheckCircle2 className="size-3.5" /> اعتبارسنجی امنیتی انجام شد.</p> : null}
              </div>
            )}

            {challenge?.kind === 'slider' && slider && status !== 'loading' && (
              <div>
                <div className={`overflow-hidden rounded-2xl border-2 shadow-sm transition ${status === 'success' ? 'border-emerald-500 shadow-emerald-500/15' : status === 'wrong' ? 'border-rose-500 shadow-rose-500/15' : 'border-slate-200 dark:border-slate-600/60'}`} style={{ aspectRatio: `${slider.width} / ${slider.height}` }}>
                  <div ref={puzzleRef} className="relative mx-auto h-full w-full select-none bg-slate-900" dir="ltr">
                    <img src={dataSvg(slider.backgroundSvg)} alt="پازل امنیتی" className="block h-full w-full" draggable={false} />
                    {/* target hint ring */}
                    <div
                      className="pointer-events-none absolute border-2 border-white/30"
                      style={{ left: `${(dragX / slider.width) * 100}%`, top: 0, width: `${(slider.pieceSize / slider.width) * 100}%`, height: '100%', opacity: 0 }}
                    />
                    {/* draggable piece */}
                    <img
                      src={dataSvg(slider.pieceSvg)}
                      alt="قطعه پازل"
                      draggable={false}
                      onPointerDown={onPointerDown}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onPointerCancel={onPointerUp}
                      className={`absolute top-0 z-10 ${status === 'ready' ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
                      style={{
                        left: `${((dragX - pad) / slider.width) * 100}%`,
                        width: `${((slider.pieceSize + pad * 2) / slider.width) * 100}%`,
                        height: '100%',
                        filter: status === 'success'
                          ? 'drop-shadow(0 0 0 rgba(16,185,129,0)) drop-shadow(0 0 10px rgba(16,185,129,0.95)) brightness(1.02)'
                          : status === 'wrong'
                            ? 'drop-shadow(0 0 0 rgba(244,63,94,0)) drop-shadow(0 0 10px rgba(244,63,94,0.95)) brightness(1.02)'
                            : 'drop-shadow(0 5px 10px rgba(0,0,0,0.60)) drop-shadow(0 1px 2px rgba(0,0,0,0.35)) drop-shadow(0 0 1.5px rgba(255,255,255,0.95)) brightness(1.04) saturate(1.06)',
                        transition: dragging ? 'none' : 'left 140ms ease-out, filter 180ms ease',
                        touchAction: 'none',
                      }}
                    />
                    {status === 'success' && (
                      <div className="absolute inset-0 flex items-center justify-center bg-emerald-500/10">
                        <div className="flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-lg">
                          <CheckCircle2 className="size-5" />
                          تأیید شد
                        </div>
                      </div>
                    )}
                    {status === 'wrong' && (
                      <div className="absolute inset-0 flex items-center justify-center bg-rose-500/10">
                        <div className="flex items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-sm font-bold text-white shadow-lg">
                          <AlertCircle className="size-5" />
                          درست نبود
                        </div>
                      </div>
                    )}
                    {status === 'verifying' && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/10">
                        <div className="flex items-center gap-2 rounded-full bg-surface/95 px-4 py-2 text-sm font-medium text-navy-800 shadow-lg">
                          <span className="inline-block size-4 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
                          در حال بررسی...
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-3" dir="ltr">
                  <div ref={trackRef} className={`relative h-12 rounded-2xl border ${status === 'success' ? 'border-emerald-400/60 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10' : status === 'wrong' ? 'border-rose-400/60 bg-rose-50 dark:border-rose-500/40 dark:bg-rose-500/10' : 'border-slate-200 bg-slate-100/90 dark:border-slate-600/60 dark:bg-surface-2/80'}`}>
                    <div
                      className={`absolute inset-y-0 left-0 rounded-2xl transition-[width] ${status === 'success' ? 'bg-emerald-500/15 dark:bg-emerald-500/20' : status === 'wrong' ? 'bg-rose-500/10 dark:bg-rose-500/15' : 'bg-sky-500/10 dark:bg-accent/10'}`}
                      style={{ width: `calc(${progress * 100}% + 44px)`, maxWidth: '100%' }}
                    />
                    <div className={`pointer-events-none absolute inset-0 flex items-center justify-center px-14 text-[11px] font-medium ${status === 'success' ? 'text-emerald-700 dark:text-emerald-300' : status === 'wrong' ? 'text-rose-600 dark:text-rose-300' : 'text-slate-500 dark:text-navy-500'}`}>
                      {status === 'success' ? 'پازل درست قرار گرفت' : status === 'wrong' ? 'در حال بارگذاری چالش جدید...' : status === 'verifying' ? 'لطفاً صبر کنید...' : 'قطعه را با این دکمه حرکت دهید تا جای خالی پر شود'}
                    </div>
                    <div
                      role="slider"
                      aria-label="لغزنده پازل امنیتی"
                      aria-valuemin={0}
                      aria-valuemax={maxX}
                      aria-valuenow={Math.round(dragX)}
                      tabIndex={status === 'ready' ? 0 : -1}
                      onPointerDown={onPointerDown}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      onPointerCancel={onPointerUp}
                      onKeyDown={(e) => {
                        if (status !== 'ready' || !slider) return;
                        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                          e.preventDefault();
                          const step = e.key === 'ArrowRight' ? 6 : -6;
                          const next = Math.max(0, Math.min(maxX, dragX + step));
                          setDragX(next);
                        }
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void submitSlider(dragX);
                        }
                      }}
                      className={`absolute top-1 bottom-1 flex w-11 touch-none select-none items-center justify-center rounded-xl border shadow-sm transition-colors ${
                        status === 'success'
                          ? 'border-emerald-600 bg-emerald-500 text-white'
                          : status === 'wrong'
                            ? 'border-rose-600 bg-rose-500 text-white'
                            : 'border-slate-300 bg-white text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.12)] hover:border-sky-400 hover:bg-sky-50 hover:text-sky-700 dark:border-slate-500/60 dark:bg-surface-3 dark:text-navy-800 dark:hover:bg-surface-2'
                      } ${status === 'ready' ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
                      style={{ left: `calc(${progress * 100}% - ${progress * 44}px)` }}
                    >
                      {status === 'success' ? <CheckCircle2 className="size-5" /> : status === 'wrong' ? <X className="size-5" /> : status === 'verifying' ? <span className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> : (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
                      )}
                    </div>
                  </div>
                </div>

                {error ? <p className={`mt-2 text-[11px] ${status === 'wrong' ? 'text-rose-600 dark:text-rose-300' : 'text-navy-500'}`}>{error}</p> : null}
                {status === 'ready' ? <p className="mt-2 text-[11px] text-navy-400">قطعه پازل را بکشید تا دقیقاً در جای خالی بنشیند. اگر تصویر نامشخص است، تازه‌سازی کنید.</p> : null}
              </div>
            )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
