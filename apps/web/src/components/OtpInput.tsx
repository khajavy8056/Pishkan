import { useEffect, useId, useRef } from 'react';

type Props = {
  value: string;
  onChange: (value: string) => void;
  length?: number;
  autoFocus?: boolean;
  verified?: boolean;
  onComplete?: (code: string) => void;
};

/**
 * Professional OTP input: one real input (paste/accessibility/autofill preserved)
 * with visual digit boxes. Also attempts Web OTP API auto-read when available.
 */
export function OtpInput({ value, onChange, length = 6, autoFocus, verified = false, onComplete }: Props) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  const count = Math.min(8, Math.max(4, length));
  const normalized = value.slice(0, count);
  const activeIndex = Math.min(normalized.length, count - 1);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    if (normalized.length === count) onCompleteRef.current?.(normalized);
  }, [normalized, count]);

  // Web OTP API (best-effort): auto-read SMS code on supported Android browsers/WebViews.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nav: any = navigator as any;
    if (!nav.credentials || !('OTPCredential' in window)) return;
    const ac = new AbortController();
    nav.credentials
      .get({ otp: { transport: ['sms'] }, signal: ac.signal })
      .then((cred: any) => {
        const code = String(cred?.code || '').replace(/\D/g, '').slice(0, count);
        if (code) onChange(code);
      })
      .catch(() => {
        // ignore (unsupported, denied, aborted, timeout)
      });
    return () => ac.abort();
  }, [count, onChange]);

  const handleChange = (raw: string) => {
    const next = raw
      .replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10))
      .replace(/\D/g, '')
      .slice(0, count);
    onChange(next);
  };

  return (
    <div className="group relative mx-auto w-full max-w-[420px]" dir="ltr">
      <input
        ref={inputRef}
        id={id}
        aria-label="کد تأیید"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={normalized}
        onChange={(event) => handleChange(event.target.value)}
        className="peer absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
      />
      <div aria-hidden="true" className="grid gap-2 sm:gap-3" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
        {Array.from({ length: count }, (_, index) => {
          const filled = Boolean(normalized[index]);
          const active = normalized.length < count ? index === activeIndex : index === count - 1;
          const isCurrent = !filled && index === normalized.length;
          return (
            <span
              key={index}
              className={[
                'flex aspect-[4/5] min-h-[56px] items-center justify-center rounded-2xl border-2 text-2xl font-extrabold tabular-nums transition-all duration-200',
                filled
                  ? verified
                    ? 'border-emerald-500 bg-emerald-50 text-emerald-800 shadow-[0_8px_18px_-10px_rgba(16,185,129,0.45)] dark:bg-emerald-500/15 dark:text-emerald-200'
                    : 'border-brand-500 bg-brand-50 text-brand-900 shadow-[0_8px_18px_-10px_rgba(31,111,238,0.55)] dark:bg-brand-950/50 dark:text-brand-200'
                  : isCurrent
                    ? 'border-brand-400 bg-white text-navy-900 shadow-[0_0_0_4px_rgba(59,125,221,0.10),0_8px_18px_-12px_rgba(31,111,238,0.5)] dark:bg-surface-2 dark:text-text'
                    : 'border-line-strong bg-surface text-navy-900 dark:text-text',
                active ? 'group-focus-within:ring-0' : '',
              ].join(' ')}
            >
              {normalized[index] ?? (isCurrent ? <span className="h-6 w-[2px] animate-pulse rounded-full bg-brand-400" /> : '')}
            </span>
          );
        })}
      </div>
    </div>
  );
}
