import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Check, Copy, Sparkles, X } from 'lucide-react';

/**
 * «سال نو مبارک» — a small corner card that carries a *real* discount code.
 *
 * Three rules shaped this component:
 *
 * 1. **Nothing is invented.** The code, the percentage and the expiry come from
 *    `/api/public/new-year`, which only answers `active` while the code can be
 *    redeemed in the checkout. If the office disables the code, the card simply
 *    stops appearing — no second place to update.
 * 2. **It must not get in the way.** It waits a moment after load, sits in the
 *    bottom corner (full width at the bottom on phones), pauses its own
 *    countdown while the pointer or the keyboard is inside it, and closes for a
 *    day when dismissed. It is client-side only: no layout shift, no effect on
 *    the server-rendered HTML, sitemap or LCP.
 * 3. **It is previewable.** `?ny=1` shows it out of season so the office can
 *    check the wording and the code before the window opens.
 */

type Offer = {
  enabled: boolean;
  active: boolean;
  code: string | null;
  percent: number | null;
  title: string | null;
  minAmount: number;
  startsAt: string | null;
  expiresAt: string | null;
  reason: string;
};

const STORAGE_KEY = 'pishkan.newyear.card.dismissed';
const VISIBLE_AFTER_MS = 1200;
const AUTO_HIDE_MS = 25_000;

function dismissedToday(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    return raw === new Date().toISOString().slice(0, 10);
  } catch {
    return false;
  }
}

function rememberDismissal(): void {
  try {
    localStorage.setItem(STORAGE_KEY, new Date().toISOString().slice(0, 10));
  } catch { /* private mode: the card simply shows again next time */ }
}

function jalaliExpiry(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('fa-IR', { day: 'numeric', month: 'long' }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function NewYearCard() {
  const location = useLocation();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [mounted, setMounted] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const [paused, setPaused] = useState(false);
  const timer = useRef<number | null>(null);

  // `?ny=1` is the owner's preview switch: it shows the card out of season, but
  // still only with a code that exists — never a placeholder.
  const preview = useMemo(() => new URLSearchParams(location.search).get('ny') === '1', [location.search]);

  useEffect(() => {
    let live = true;
    fetch('/api/public/new-year', { headers: { accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (live && body?.data) setOffer(body.data as Offer); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);

  const showable = Boolean(offer?.enabled && offer?.code && (offer.active || preview) && !dismissedToday());

  useEffect(() => {
    if (!showable || hidden) return undefined;
    const appear = window.setTimeout(() => setMounted(true), VISIBLE_AFTER_MS);
    return () => window.clearTimeout(appear);
  }, [showable, hidden]);

  const armAutoHide = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMounted(false), AUTO_HIDE_MS);
  }, []);

  useEffect(() => {
    if (!mounted || paused) {
      if (timer.current) window.clearTimeout(timer.current);
      return undefined;
    }
    armAutoHide();
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [mounted, paused, armAutoHide]);

  // While the card is on screen the «back to top» button steps aside (the same
  // rule the chat panel already uses), so the two never stack on a phone.
  useEffect(() => {
    if (!mounted) return undefined;
    document.body.dataset.newYearCard = 'true';
    return () => { delete document.body.dataset.newYearCard; };
  }, [mounted]);

  const close = () => {
    setMounted(false);
    setHidden(true);
    rememberDismissal();
  };

  useEffect(() => {
    if (!mounted) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mounted]);

  const copy = async () => {
    if (!offer?.code) return;
    try {
      await navigator.clipboard.writeText(offer.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch { /* clipboard unavailable: the code is visible to type */ }
  };

  // `hidden` matters: dismissing must remove the card from the tree (and from
  // the accessibility tree), not leave an invisible `role=complementary` behind.
  if (!showable || hidden) return null;

  const percent = offer?.percent ?? null;
  const expiry = jalaliExpiry(offer?.expiresAt ?? null);

  return (
    <div
      dir="rtl"
      role="complementary"
      aria-label="تبریک سال نو و کد تخفیف"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`fixed z-40 inset-x-3 bottom-[calc(9.25rem+env(safe-area-inset-bottom))] sm:inset-x-auto sm:bottom-6 sm:start-6 sm:w-[300px] transition-all duration-500 ${
        mounted ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-3 opacity-0'
      }`}
    >
      <div className="relative overflow-hidden rounded-2xl border border-amber-200/80 bg-surface p-3.5 shadow-xl shadow-navy-900/10">
        <button
          type="button"
          onClick={close}
          aria-label="بستن کارت تبریک"
          className="absolute end-2 top-2 grid size-6 place-items-center rounded-full text-navy-400 transition hover:bg-surface-2 hover:text-navy-700"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>

        <p className="flex items-center gap-1.5 text-[0.82rem] font-black text-navy-900">
          <Sparkles className="size-4 text-amber-500" aria-hidden="true" />
          سال نو مبارک
        </p>
        <p className="mt-1 pe-4 text-[11px] leading-5 text-navy-500">
          {percent
            ? `${percent}٪ تخفیف روی خدمات تا ${expiry || 'پایان بازهٔ تخفیف'}`
            : 'تخفیف ویژهٔ سال نو روی خدمات'}
        </p>

        <div className="mt-2.5 flex items-center gap-1.5">
          <code dir="ltr" className="flex-1 rounded-lg border border-dashed border-amber-300 bg-amber-50/70 px-2.5 py-1.5 text-center font-mono text-[0.8rem] font-bold tracking-wider text-navy-900">
            {offer?.code}
          </code>
          <button
            type="button"
            onClick={copy}
            className="inline-flex items-center gap-1 rounded-lg bg-navy-900 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-navy-800"
          >
            {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
            {copied ? 'کپی شد' : 'کپی'}
          </button>
        </div>

        <Link
          to="/services"
          className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-accent hover:underline"
        >
          ثبت درخواست با این کد
        </Link>

        {preview && !offer?.active ? (
          <p className="mt-2 rounded-md bg-surface-2 px-2 py-1 text-[10px] leading-4 text-navy-500">
            پیش‌نمایش مدیر — این کارت الان در بازهٔ نمایش نیست.
          </p>
        ) : null}
      </div>
    </div>
  );
}
