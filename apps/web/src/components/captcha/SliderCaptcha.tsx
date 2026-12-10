import { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck, AlertCircle } from 'lucide-react';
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
  slider?: { width: number; height: number; pieceSize: number; y: number; backgroundSvg: string; pieceSvg: string };
  external?: { siteKey: string; scriptUrl: string; widget: 'arcaptcha' };
};

function dataSvg(svg?: string) {
  if (!svg) return '';
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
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
  const [loading, setLoading] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState('');
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [solved, setSolved] = useState(false);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const startRef = useRef<{ pointerId: number; startX: number; originX: number } | null>(null);
  const [revealed, setRevealed] = useState(audience === 'staff');

  const load = async () => {
    setLoading(true);
    setError('');
    setSolved(false);
    setDragX(0);
    onSolve(null);
    onClear?.();
    try {
      const res = await api.post<{ data: Challenge }>('/api/captcha/public/challenge', { purpose, audience, identifier: identifier || '' });
      setChallenge(res.data);
      if (res.data.required) setRevealed(true);
      if (!res.data.required) {
        // Not required now (customer low-risk) — keep hidden.
        setChallenge({ ...res.data, required: false });
        setRevealed(false);
      }
    } catch (err) {
      // For staff, show error (fail-closed UX). For customer risk probe failures, stay silent.
      if (audience === 'staff' || revealed) {
        setChallenge(null);
        setError(err instanceof ApiFailure ? err.message : 'بارگذاری اعتبارسنجی امنیتی ناموفق بود.');
      } else {
        setChallenge(null);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [purpose, audience, resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Arcaptcha external widget
  useEffect(() => {
    if (!challenge?.required || challenge.kind !== 'external' || challenge.provider !== 'arcaptcha' || !challenge.external) return;
    const ext = challenge.external;
    const containerId = `arcaptcha-${challenge.challengeId}`;
    let cancelled = false;
    const ensureScript = () => new Promise<void>((resolve, reject) => {
      const existing = document.querySelector(`script[data-arcaptcha="1"]`) as HTMLScriptElement | null;
      if (existing && (window as any).arcaptcha) return resolve();
      if (existing) { existing.addEventListener('load', () => resolve()); existing.addEventListener('error', () => reject(new Error('script'))); return; }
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
        setSolved(true);
        onSolve({ provider: 'arcaptcha', challengeId: challenge.challengeId, token: String(token || '') });
      };
      if (w.arcaptcha?.render) {
        try {
          w.arcaptcha.render(`#${containerId}`, { site_key: ext.siteKey, callback: cbName });
        } catch {
          // fallback to data-attribute widget
          container.innerHTML = `<div class="arcaptcha" data-site-key="${ext.siteKey}" data-callback="${cbName}"></div>`;
          try { w.arcaptcha.render?.(); } catch { /* ignore */ }
        }
      } else {
        container.innerHTML = `<div class="arcaptcha" data-site-key="${ext.siteKey}" data-callback="${cbName}"></div>`;
      }
    }).catch(() => {
      if (!cancelled) setError('بارگذاری ویجت کپچا ناموفق بود. اتصال اینترنت را بررسی کنید.');
    });
    return () => { cancelled = true; };
  }, [challenge?.challengeId]);

  // Staff: always show loading/error area. Customer: stay invisible until required.
  if (loading && !challenge) {
    if (audience !== 'staff' && !revealed) return null;
    return (
      <div className="rounded-2xl border border-slate-200 bg-slate-50/80 px-3 py-3 text-xs text-navy-500">
        <div className="flex items-center gap-2"><span className="inline-block size-4 animate-spin rounded-full border-2 border-slate-300 border-t-navy-700" /> در حال آماده‌سازی اعتبارسنجی امنیتی...</div>
      </div>
    );
  }

  if (error && !challenge) {
    if (audience !== 'staff' && !revealed) return null;
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3 py-3 text-xs text-rose-800">
        <div className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" /><div className="flex-1"><p>{error}</p><button type="button" className="mt-2 font-medium underline" onClick={() => void load()}>تلاش دوباره</button></div></div>
      </div>
    );
  }

  if (!challenge || !challenge.required) return null;

  if (challenge.kind === 'external' && challenge.provider === 'arcaptcha') {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white/80 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-navy-700"><ShieldCheck className="size-4 text-emerald-600" /> اعتبارسنجی امنیتی</div>
          <button type="button" className="inline-flex items-center gap-1 text-[11px] text-navy-500 hover:text-navy-800" onClick={() => void load()}><RefreshCw className="size-3.5" />تازه‌سازی</button>
        </div>
        <div id={`arcaptcha-${challenge.challengeId}`} className="min-h-[88px] overflow-hidden rounded-xl" />
        {error ? <p className="mt-2 text-[11px] text-rose-700">{error}</p> : null}
        {solved ? <p className="mt-2 text-[11px] text-emerald-700">اعتبارسنجی امنیتی انجام شد.</p> : null}
      </div>
    );
  }

  const slider = challenge.slider;
  if (!slider) return null;
  const maxX = Math.max(0, slider.width - slider.pieceSize);
  const progress = maxX > 0 ? dragX / maxX : 0;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (solved) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    startRef.current = { pointerId: e.pointerId, startX: e.clientX, originX: dragX };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId || !dragging || solved) return;
    const track = trackRef.current;
    const rect = track?.getBoundingClientRect();
    const trackWidth = rect?.width ?? slider.width;
    const scale = trackWidth / slider.width;
    const dx = (e.clientX - s.startX) / (scale || 1);
    const next = Math.max(0, Math.min(maxX, s.originX + dx));
    setDragX(next);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.pointerId !== e.pointerId) return;
    setDragging(false);
    startRef.current = null;
    // Snap/submit current position as the answer.
    const x = Math.round(Math.max(0, Math.min(maxX, dragX)));
    setDragX(x);
    setSolved(true);
    onSolve({ provider: 'basic_slider', challengeId: challenge.challengeId, x });
  };

  return (
    <div className="rounded-2xl border border-slate-200/90 bg-white/80 p-3 shadow-sm">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-navy-700">
          <ShieldCheck className={solved ? 'size-4 text-emerald-600' : 'size-4 text-navy-500'} />
          <span>{solved ? 'اعتبارسنجی امنیتی انجام شد' : 'پازل امنیتی را کامل کنید'}</span>
        </div>
        <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-navy-500 hover:bg-slate-100 hover:text-navy-800" onClick={() => void load()}>
          <RefreshCw className="size-3.5" /> تازه‌سازی
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100" style={{ aspectRatio: `${slider.width} / ${slider.height}` }}>
        <div ref={trackRef} className="relative mx-auto h-full w-full select-none" style={{ maxWidth: '100%' }}>
          <img src={dataSvg(slider.backgroundSvg)} alt="" className="block h-full w-full" draggable={false} />
          <img
            src={dataSvg(slider.pieceSvg)}
            alt=""
            draggable={false}
            className="pointer-events-none absolute top-0"
            style={{
              left: `${(dragX / slider.width) * 100}%`,
              width: `${((slider.pieceSize + 10) / slider.width) * 100}%`,
              height: '100%',
              filter: solved ? 'drop-shadow(0 0 0 rgba(16,185,129,.0))' : 'drop-shadow(0 2px 3px rgba(0,0,0,.35))',
              transition: dragging ? 'none' : 'left 120ms ease-out',
            }}
          />
        </div>
      </div>

      <div className="mt-3">
        <div className="relative h-11 rounded-xl border border-slate-200 bg-slate-50">
          <div className="absolute inset-y-0 right-0 rounded-xl bg-emerald-500/10" style={{ width: `${Math.max(8, progress * 100)}%` }} />
          <div className="absolute inset-0 flex items-center justify-center px-12 text-[11px] text-navy-400">
            {solved ? 'در صورت خطا، تازه‌سازی را بزنید' : 'قطعه را بکشید و در جای درست رها کنید'}
          </div>
          <div
            role="slider"
            aria-label="لغزنده پازل امنیتی"
            aria-valuemin={0}
            aria-valuemax={maxX}
            aria-valuenow={Math.round(dragX)}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={(e) => {
              if (solved) return;
              if (e.key === 'ArrowLeft') { e.preventDefault(); const x = Math.max(0, dragX - 2); setDragX(x); setSolved(true); onSolve({ provider: 'basic_slider', challengeId: challenge.challengeId, x: Math.round(x) }); }
              if (e.key === 'ArrowRight') { e.preventDefault(); const x = Math.min(maxX, dragX + 2); setDragX(x); setSolved(true); onSolve({ provider: 'basic_slider', challengeId: challenge.challengeId, x: Math.round(x) }); }
            }}
            className="absolute top-1/2 flex h-9 w-11 -translate-y-1/2 touch-none select-none items-center justify-center rounded-lg border border-slate-300 bg-white text-navy-700 shadow-sm"
            style={{ right: `calc(${(1 - progress) * 100}% - ${(1 - progress) * 44}px)`, cursor: solved ? 'default' : 'grab' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </div>
        </div>
      </div>
      {error ? <p className="mt-2 text-[11px] text-rose-700">{error}</p> : null}
    </div>
  );
}
