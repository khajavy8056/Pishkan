import { useId } from 'react';

/** One real field preserves paste, accessibility, and OS one-time-code autofill. */
export function OtpInput({ value, onChange, length = 5 }: { value: string; onChange: (value: string) => void; length?: number }) {
  const id = useId();
  const count = Math.min(8, Math.max(4, length));
  return (
    <div className="group relative mx-auto max-w-sm" dir="ltr">
      <input id={id} aria-label="کد تأیید" type="text" inputMode="numeric" autoComplete="one-time-code"
        value={value} maxLength={count} onChange={(event) => onChange(event.target.value.replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10)).replace(/\D/g, '').slice(0, count))}
        className="peer absolute inset-0 z-10 h-full w-full cursor-text opacity-0" />
      <div aria-hidden="true" className="flex justify-center gap-1.5 sm:gap-2">
        {Array.from({ length: count }, (_, index) => (
          <span key={index} className={`flex h-12 min-w-0 flex-1 items-center justify-center rounded-xl border text-xl font-bold transition-all duration-200 ${value[index] ? 'scale-105 border-brand-500 bg-brand-50 text-brand-900 shadow-sm' : 'border-line-strong bg-surface text-navy-900'} group-focus-within:border-brand-500`}>
            {value[index] ?? ''}
          </span>
        ))}
      </div>
    </div>
  );
}
