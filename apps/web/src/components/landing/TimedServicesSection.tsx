import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, Hourglass, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { faNum } from '../../lib/format';

type TimedCard = {
  serviceId: string; slug: string; title: string; serviceTitle: string; shortDescription: string;
  startsAt: string; endsAt: string; serverNow: string; image?: string | null; icon?: string | null; actionLabel: string;
  statusText: string; status: 'scheduled' | 'active' | 'ended'; timerFormat: string; isTestData?: boolean;
  sourceUrl?: string | null; sourceTitle?: string; verificationStatus?: string;
  /** Per-service palette from the admin window; falls back to the shared ring colors. */
  appearance?: Record<string, unknown>;
};
const faDate = (date: string) => new Intl.DateTimeFormat('fa-IR', { dateStyle: 'long', timeZone: 'Asia/Tehran' }).format(new Date(date));

type LiveCountdown = { status: 'scheduled' | 'active' | 'ended'; days: number; hours: number; minutes: number; seconds: number; progress: number };

function useCountdown(card: TimedCard): LiveCountdown {
  const [now, setNow] = useState(() => Date.parse(card.serverNow) || Date.now());
  useEffect(() => {
    const serverTime = Date.parse(card.serverNow) || Date.now();
    const offset = serverTime - Date.now();
    const timer = window.setInterval(() => setNow(Date.now() + offset), 1000);
    return () => window.clearInterval(timer);
  }, [card.serverNow]);
  return useMemo(() => {
    const start = Date.parse(card.startsAt);
    const end = Date.parse(card.endsAt);
    const serverTime = Date.parse(card.serverNow) || now;
    const status: LiveCountdown['status'] = now < start ? 'scheduled' : now >= end ? 'ended' : 'active';
    const target = status === 'scheduled' ? start : end;
    const total = Math.max(1, status === 'scheduled' ? start - serverTime : end - start);
    const remainingMs = Math.max(0, target - now);
    const seconds = Math.floor(remainingMs / 1000);
    return {
      status,
      days: Math.floor(seconds / 86400),
      hours: Math.floor(seconds % 86400 / 3600),
      minutes: Math.floor(seconds % 3600 / 60),
      seconds: seconds % 60,
      progress: status === 'ended' ? 0 : Math.max(0, Math.min(1, remainingMs / total)),
    };
  }, [card, now]);
}

function CountdownDial({ card, time }: { card: TimedCard; time: LiveCountdown }) {
  const ended = time.status === 'ended';
  const scheduled = time.status === 'scheduled';
  const pad = (value: number) => faNum(String(value).padStart(2, '0'));
  const clock = `${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`;
  const progress = ended ? 0 : Math.round(time.progress * 360);
  const badge = ended ? 'مهلت تمام شد' : time.days > 0
    ? `${faNum(time.days)} روز ${scheduled ? 'تا شروع' : 'مانده'}`
    : `${clock} ${scheduled ? 'تا شروع' : 'مانده'}`;
  return <div className={`timed-dial ${ended ? 'is-ended' : scheduled ? 'is-scheduled' : 'is-active'}`}
    role="timer" aria-label={ended ? 'مهلت پایان یافته' : `${scheduled ? 'شروع در' : 'زمان باقی‌مانده'} ${faNum(time.days)} روز، ${pad(time.hours)} ساعت، ${pad(time.minutes)} دقیقه و ${pad(time.seconds)} ثانیه`}>
    <span className="timed-dial-kicker">{badge}</span>
    <div className="timed-dial-ring" style={{ '--timed-progress': `${progress}deg` } as React.CSSProperties} aria-hidden="true">
      <div className="timed-dial-image"><img src={card.image || card.icon || '/images/services/other.png'} alt="" loading="lazy" /></div>
    </div>
  </div>;
}

function TimedCardView({ card, index, dense }: { card: TimedCard; index: number; dense: boolean }) {
  const time = useCountdown(card);
  const ended = time.status === 'ended';
  const scheduled = time.status === 'scheduled';
  // Distinct red, amber, blue, violet and green rings echo the reference cards.
  const colors: [string, string, string][] = [
    ['#ef5269', '#ff8a67', '#8a243b'],
    ['#f1a125', '#f66a38', '#8a4d12'],
    ['#248fe1', '#13b5d1', '#164c88'],
    ['#8658d8', '#bd4bc9', '#56358d'],
    ['#22a884', '#54c77a', '#17634d'],
  ];
  // A window may carry its own themed palette (set when the deadline was
  // configured); it wins so each service wears colors that fit its subject,
  // while the shared ring colors remain the fallback for everything else.
  const appearance = card.appearance ?? {};
  const hex = (key: string, fallback: string) => {
    const value = appearance[key];
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
  };
  const themed: [string, string, string] = [
    hex('activeColor', colors[index % colors.length]![0]),
    hex('secondaryColor', colors[index % colors.length]![1]),
    hex('inkColor', colors[index % colors.length]![2]),
  ];
  const [accent, secondary, ink] = ended ? [hex('endedColor', '#94a3b8'), '#cbd5e1', '#475569']
    : scheduled ? [hex('scheduledColor', '#8658d8'), hex('secondaryColor', '#bd4bc9'), hex('inkColor', '#56358d')]
      : themed;
  const cardStyle = { '--timed-accent': accent, '--timed-secondary': secondary, '--timed-ink': ink } as React.CSSProperties;
  const content = <>
    <div className="timed-card-art" style={cardStyle}>
      {card.isTestData && <span className="timed-card-test-badge">دادهٔ آزمایشی</span>}
      <CountdownDial card={card} time={time} />
    </div>
    <div className="timed-card-content">
      <h3>{card.title}</h3>
      <p>{card.shortDescription || card.serviceTitle}</p>
      <div className="timed-card-deadline"><CalendarClock size={15} /> <span>پایان: {faDate(card.endsAt)}</span></div>
      {card.verificationStatus === 'verified' && card.sourceUrl && <span className="timed-card-source" title={card.sourceUrl}>منبع: {card.sourceTitle || 'اطلاعیه رسمی'}</span>}
      <div className={`timed-card-live-caption ${ended ? 'is-ended' : scheduled ? 'is-scheduled' : 'is-active'}`}>
        <span className="timed-live-dot" />{ended ? 'این مهلت به پایان رسیده' : scheduled ? 'شمارش معکوس تا شروع' : 'در حال اجرا · شمارش تا پایان'}
      </div>
      <span className="timed-card-action">{ended ? 'مشاهده جزئیات' : card.actionLabel || 'ثبت درخواست'} <ArrowLeft size={16} /></span>
    </div>
  </>;
  const className = `timed-service-card ${ended ? 'is-ended' : scheduled ? 'is-scheduled' : 'is-active'} ${dense ? 'is-dense' : ''}`;
  const tiltWithPointer = (event: React.PointerEvent<HTMLAnchorElement>) => {
    if (event.pointerType !== 'mouse') return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    event.currentTarget.style.setProperty('--tilt-x', `${(x - .5) * 9}deg`);
    event.currentTarget.style.setProperty('--tilt-y', `${(.5 - y) * 9}deg`);
    event.currentTarget.style.setProperty('--shine-x', `${x * 100}%`);
    event.currentTarget.style.setProperty('--shine-y', `${y * 100}%`);
  };
  const resetTilt = (event: React.PointerEvent<HTMLAnchorElement>) => {
    event.currentTarget.style.setProperty('--tilt-x', '0deg');
    event.currentTarget.style.setProperty('--tilt-y', '0deg');
    event.currentTarget.style.setProperty('--shine-x', '50%');
    event.currentTarget.style.setProperty('--shine-y', '30%');
  };
  return <Link to={`/services/${card.slug}`} className={className} style={cardStyle}
    onPointerMove={tiltWithPointer} onPointerLeave={resetTilt}
    aria-label={`${card.title}، ${ended ? 'مشاهده جزئیات' : card.actionLabel || 'ثبت درخواست'}`}>{content}</Link>;
}

export function TimedServicesSection() {
  const [items, setItems] = useState<TimedCard[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => api.get<{ data: TimedCard[] }>('/api/public/timed-services').then((result) => { if (alive) setItems(result.data ?? []); }).catch(() => undefined);
    void load();
    const refresh = window.setInterval(() => void load(), 60_000);
    return () => { alive = false; window.clearInterval(refresh); };
  }, []);
  if (!items.length) return null;
  return <section className="timed-services-section py-12 sm:py-16" aria-label="خدمات زمان‌دار" dir="rtl">
    <div className="lp-container">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="timed-section-kicker"><Sparkles size={15} /> فرصت‌های دارای مهلت مشخص</span>
          <h2 className="timed-section-title">مهلت‌های مهم</h2>
          <p className="timed-section-description">مهلت ثبت درخواست هر خدمت را ببینید و پیش از پایان اقدام کنید.</p>
        </div>
        <div className="timed-live-indicator"><span className="timed-live-indicator-dot" /><Hourglass size={16} /> تایمر زنده · تغییر خودکار وضعیت</div>
      </div>
      <div className={`timed-services-grid ${items.length > 5 ? 'has-many' : ''} ${items.length > 8 ? 'is-dense' : ''}`}
        style={{ '--timed-count': items.length } as React.CSSProperties} role="group" aria-label="فهرست افقی خدمات زمان‌دار؛ برای دیدن موردهای بیشتر لمس و بکشید">
        {items.map((card, index) => <TimedCardView key={card.serviceId} card={card} index={index} dense={items.length > 8} />)}
      </div>
    </div>
  </section>;
}
