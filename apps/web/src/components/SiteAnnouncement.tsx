import { ArrowLeft, Megaphone } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSite } from '../lib/site';

/** The same announcement on the landing page and the other public pages. */
export function SiteAnnouncement() {
  const { setting } = useSite();
  const text = setting('site.support_notice').trim();
  if (!text) return null;
  const configuredColor = setting('broadcast.site_color');
  const background = /^#[\da-f]{6}$/i.test(configuredColor) ? configuredColor : '#155e75';
  const rgb = [1, 3, 5].map((start) => parseInt(background.slice(start, start + 2), 16) / 255)
    .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const foreground = luminance > 0.179 ? '#111827' : '#ffffff';
  const candidate = setting('broadcast.site_link').trim();
  const link = candidate.startsWith('/') && !candidate.startsWith('//') && !/[\\\u0000-\u0020]/.test(candidate) ? candidate : '';
  const label = setting('broadcast.site_button').trim();
  return (
    <div style={{ background, color: foreground }} className="border-b border-current/10 px-4 py-2 text-center text-xs leading-6">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <Megaphone className="size-4 shrink-0" aria-hidden="true" />
        {link && !label ? <Link to={link} className="font-bold underline underline-offset-4">{text}</Link> : <span className="font-bold">{text}</span>}
        {link && label && <Link to={link} className="inline-flex items-center gap-1 rounded-full border border-current/40 px-3 py-0.5 font-bold no-underline transition hover:bg-white/20">{label}<ArrowLeft aria-hidden="true" className="size-4 motion-safe:animate-pulse" /></Link>}
      </div>
    </div>
  );
}
