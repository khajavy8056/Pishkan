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

function Group({
  id,
  label,
  caption,
  icon,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  caption: string;
  icon: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`appdl__group${open ? ' is-open' : ''}`}>
      <button type="button" className="appdl__head" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="appdl__icon" aria-hidden="true">{icon}</span>
        <span className="appdl__titles">
          <span className="appdl__label">{label}</span>
          <span className="appdl__caption">{caption}</span>
        </span>
        <ChevronDown className="appdl__chev" aria-hidden="true" />
      </button>
      <div id={id} hidden={!open} className="appdl__body">
        {children}
      </div>
    </div>
  );
}

function Row({ row }: { row: InstallRow }) {
  const body = (
    <>
      <span className="appdl__row-icon" aria-hidden="true">{row.icon}</span>
      <span className="appdl__row-titles">
        <span className="appdl__row-title">{row.title}</span>
        {row.hint ? <span className="appdl__row-hint">{row.hint}</span> : null}
      </span>
    </>
  );
  const cls = `appdl__row appdl__row--${row.tone ?? 'slate'}${row.href ? '' : ' is-unavailable'}`;
  if (!row.href) {
    return <div className={cls} aria-disabled="true">{body}</div>;
  }
  return (
    <a className={cls} href={row.href} {...(row.download ? { download: '' } : {})}>
      {body}
    </a>
  );
}

/**
 * One download surface for both platforms, used by the landing section and the
 * download page so they can never drift apart.
 *
 * Both groups start collapsed: the two labels are the choice, and opening one is
 * the customer's answer to it. Styling lives in landing.css as .appdl__* so the
 * light and dark themes use the same surface/line tokens as the rest of the page
 * instead of hard-coded whites that turned grey in dark mode.
 */
export function AppDownloadAccordion({
  android,
  iosHref,
  iosLabel = 'نسخهٔ iOS (وب‌اپ)',
  iosCaption = 'از سافاری نصب می‌شود؛ همان حساب و پرونده‌های اندروید',
  iosHint = 'نصب روی صفحهٔ اصلی، با همان حساب',
  className = '',
}: {
  android: InstallRow[];
  iosHref: string;
  iosLabel?: string;
  iosCaption?: string;
  iosHint?: string;
  className?: string;
}) {
  const [open, setOpen] = useState<'android' | 'ios' | null>(null);
  const toggle = (key: 'android' | 'ios') => setOpen((current) => (current === key ? null : key));
  return (
    <div className={`appdl ${className}`}>
      <Group
        id="install-android"
        label="نسخهٔ اندروید"
        caption="دانلود مستقیم، کافه‌بازار یا مایکت"
        icon={<Smartphone className="size-4" />}
        open={open === 'android'}
        onToggle={() => toggle('android')}
      >
        {android.map((row) => (
          <Row row={row} key={row.title} />
        ))}
      </Group>

      <Group
        id="install-ios"
        label="نسخهٔ iOS (آیفون)"
        caption={iosCaption}
        icon={<Apple className="size-4" />}
        open={open === 'ios'}
        onToggle={() => toggle('ios')}
      >
        <Row
          row={{
            title: iosLabel,
            hint: iosHint,
            href: iosHref,
            icon: <Apple className="size-4" />,
            tone: 'slate',
          }}
        />
      </Group>
    </div>
  );
}
