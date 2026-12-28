import { useState, type ReactNode } from 'react';
import { Apple, ChevronDown, Smartphone } from 'lucide-react';

export type InstallRow = {
  title: string;
  hint?: string;
  href?: string;
  download?: boolean;
  icon: ReactNode;
  tone?: 'brand' | 'emerald' | 'sky' | 'slate';
};

const TONES: Record<string, string> = {
  brand: 'border-brand-200 bg-brand-50 text-brand-900 hover:bg-brand-100',
  emerald: 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100',
  sky: 'border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100',
  slate: 'border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100',
};

function Group({
  id,
  label,
  caption,
  icon,
  accent,
  children,
  defaultOpen = false,
}: {
  id: string;
  label: string;
  caption: string;
  icon: ReactNode;
  accent: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`overflow-hidden rounded-2xl border ${accent}`}>
      <button
        type="button"
        className="flex w-full items-center gap-3 px-3 py-3 text-right"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/75 ring-1 ring-black/5">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-black">{label}</span>
          <span className="mt-0.5 block text-[11px] font-semibold opacity-70">{caption}</span>
        </span>
        <ChevronDown className={`size-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      <div id={id} hidden={!open} className="grid gap-2 border-t border-black/5 bg-white/60 p-2">
        {children}
      </div>
    </div>
  );
}

function Row({ row }: { row: InstallRow }) {
  const body = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white ring-1 ring-black/5">{row.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-bold">{row.title}</span>
        {row.hint ? <span className="mt-0.5 block text-[10.5px] font-semibold opacity-70">{row.hint}</span> : null}
      </span>
    </>
  );
  const base = `flex items-center gap-3 rounded-xl border px-3 py-2.5 transition ${TONES[row.tone ?? 'slate']}`;
  if (!row.href) {
    return <div className={`${base} opacity-60`} aria-disabled="true">{body}</div>;
  }
  return (
    <a className={base} href={row.href} {...(row.download ? { download: '' } : {})}>
      {body}
    </a>
  );
}

/**
 * One download surface for both platforms.
 *
 * Android expands into its three install routes; iOS expands into the web app,
 * because iOS installs from the browser rather than a store. Used by the landing
 * section and the download page so the two never drift apart.
 */
export function AppDownloadAccordion({
  android,
  iosHref,
  iosLabel = 'نسخهٔ iOS (وب‌اپ)',
  iosCaption = 'از سافاری نصب می‌شود؛ همان حساب و پرونده‌های اندروید',
  iosHint,
  className = '',
  defaultOpen = 'android',
}: {
  android: InstallRow[];
  iosHref: string;
  iosLabel?: string;
  iosCaption?: string;
  iosHint?: string;
  className?: string;
  defaultOpen?: 'android' | 'ios' | null;
}) {
  return (
    <div className={`grid gap-2.5 ${className}`}>
      <Group
        id="install-android"
        label="نسخهٔ اندروید"
        caption="دانلود مستقیم، کافه‌بازار یا مایکت"
        icon={<Smartphone className="size-4 text-brand-800" />}
        accent="border-brand-200 bg-gradient-to-b from-brand-50 to-white"
        defaultOpen={defaultOpen === 'android'}
      >
        {android.map((row) => (
          <Row row={row} key={row.title} />
        ))}
      </Group>

      <Group
        id="install-ios"
        label="نسخهٔ iOS (آیفون)"
        caption={iosCaption}
        icon={<Apple className="size-4 text-slate-800" />}
        accent="border-slate-200 bg-gradient-to-b from-slate-50 to-white"
        defaultOpen={defaultOpen === 'ios'}
      >
        <Row row={{ title: iosLabel, hint: iosHint ?? 'باز کردن و نصب روی صفحهٔ اصلی', href: iosHref, icon: <Apple className="size-4 text-slate-700" />, tone: 'slate' }} />
      </Group>
    </div>
  );
}
