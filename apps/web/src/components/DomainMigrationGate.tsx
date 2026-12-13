import { useEffect, useState } from 'react';

type MigrationStatus = {
  active: boolean;
  status: string;
  oldDomain: string;
  newDomain: string;
  progressPercent?: number;
  showMigrationPage?: boolean;
  showMovedPage?: boolean;
  redirectNewToOld?: boolean;
  redirectToOldUrl?: string | null;
};

export function DomainMigrationGate({ children }: { children?: any }) {
  const [data, setData] = useState<MigrationStatus | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/public/domain-migration/status', { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (alive) setData(json?.data ?? null);
      } catch {
        // ignore
      }
    };
    load();
    const t = window.setInterval(load, 5000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);

  if (!data) return <>{children}</>;

  if (data.redirectNewToOld && data.redirectToOldUrl) {
    const target = data.redirectToOldUrl;
    try {
      const currentHost = window.location.hostname.toLowerCase();
      const targetHost = new URL(target).hostname.toLowerCase();
      if (currentHost !== targetHost) {
        window.location.replace(target + window.location.pathname + window.location.search + window.location.hash);
        return (
          <Shell>
            <Card>
              <Spinner />
              <Title>در حال انتقال...</Title>
              <Subtitle>لطفاً چند لحظه صبر کنید.</Subtitle>
            </Card>
          </Shell>
        );
      }
    } catch {
      // ignore and fall through
    }
  }

  if (!data.showMigrationPage && !data.showMovedPage) return <>{children}</>;

  const percent = Math.max(0, Math.min(100, Number(data.progressPercent || 0)));
  const isMoved = !!data.showMovedPage;
  const newDomain = (data.newDomain || '').trim();
  const newUrl = newDomain ? `https://${newDomain}` : '/';

  return (
    <Shell>
      <Card>
        <Badge moved={isMoved}>{isMoved ? 'انتقال تکمیل شد' : 'در حال انتقال'}</Badge>

        <div style={{ marginTop: 22, marginBottom: 10 }}>
          {isMoved ? <SuccessMark /> : <TransferMark />}
        </div>

        <Title>{isMoved ? 'سایت به آدرس جدید منتقل شد' : 'در حال انتقال سایت به آدرس جدید هستیم'}</Title>
        <Subtitle>
          {isMoved
            ? 'از این پس خدمات از طریق آدرس جدید ارائه می‌شود. برای ورود، از دکمه زیر استفاده کنید.'
            : 'این انتقال به‌صورت زمان‌بندی‌شده در حال انجام است. لطفاً تا پایان انتقال شکیبا باشید.'}
        </Subtitle>

        {!isMoved && (
          <div style={{ marginTop: 28 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, color: '#6b7f95', marginBottom: 10 }}>
              <span>پیشرفت انتقال</span>
              <span style={{ fontVariantNumeric: 'tabular-nums', direction: 'ltr' }}>{percent}%</span>
            </div>
            <div style={{ width: '100%', height: 12, background: '#e9eef5', borderRadius: 999, overflow: 'hidden', boxShadow: 'inset 0 1px 2px rgba(16,35,61,0.06)' }}>
              <div
                style={{
                  width: `${percent}%`,
                  height: '100%',
                  background: 'linear-gradient(90deg, #2f6fed 0%, #4fb7a3 100%)',
                  borderRadius: 999,
                  transition: 'width 0.8s ease',
                  boxShadow: '0 2px 8px rgba(47,111,237,0.25)',
                }}
              />
            </div>
            <div style={{ marginTop: 14, fontSize: 12, color: '#7a8b9d' }}>
              پس از تکمیل، آدرس جدید به‌صورت خودکار فعال می‌شود.
            </div>
          </div>
        )}

        {isMoved && (
          <div style={{ marginTop: 28, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <a
              href={newUrl}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                background: '#16345f',
                color: '#fff',
                textDecoration: 'none',
                padding: '14px 28px',
                borderRadius: 14,
                fontSize: 15,
                fontWeight: 700,
                boxShadow: '0 10px 24px rgba(22,52,95,0.18)',
                minWidth: 220,
              }}
            >
              ورود به سایت جدید
              <span aria-hidden="true" style={{ fontSize: 18, lineHeight: 1 }}>←</span>
            </a>
            {newDomain ? <div style={{ fontSize: 13, color: '#5f738a', direction: 'ltr' }}>{newDomain}</div> : null}
          </div>
        )}

        <div style={{ marginTop: 28, paddingTop: 18, borderTop: '1px solid #edf1f6', fontSize: 11, color: '#96a6b8' }}>
          {isMoved ? 'این آدرس دیگر فعال نیست.' : 'از شکیبایی شما سپاسگزاریم.'}
        </div>
      </Card>
    </Shell>
  );
}

function Shell({ children }: { children: any }) {
  return (
    <div
      style={{
        minHeight: '100vh',
        background:
          'radial-gradient(1200px 500px at 50% -100px, rgba(70,130,220,0.16), transparent 70%), linear-gradient(180deg, #f7f9fc 0%, #eef3f8 100%)',
        color: '#10233d',
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        direction: 'rtl',
      }}
    >
      {children}
    </div>
  );
}

function Card({ children }: { children: any }) {
  return (
    <div
      style={{
        width: '100%',
        maxWidth: 680,
        background: 'rgba(255,255,255,0.96)',
        border: '1px solid #dfe8f2',
        borderRadius: 28,
        boxShadow: '0 24px 70px rgba(16,35,61,0.10)',
        padding: '36px 32px 28px',
        textAlign: 'center',
        backdropFilter: 'blur(6px)',
      }}
    >
      {children}
    </div>
  );
}

function Badge({ children, moved }: { children: any; moved: boolean }) {
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 14px',
        borderRadius: 999,
        background: moved ? '#ecf8f1' : '#eef4ff',
        color: moved ? '#1f7a57' : '#2f5fa8',
        fontSize: 12,
        fontWeight: 700,
        border: `1px solid ${moved ? '#d6eee2' : '#dbe7fb'}`,
      }}
    >
      <span style={{ width: 8, height: 8, borderRadius: 999, background: moved ? '#2f9b6f' : '#3f7de8', boxShadow: moved ? 'none' : '0 0 0 4px rgba(63,125,232,0.10)' }} />
      {children}
    </div>
  );
}

function Title({ children }: { children: any }) {
  return <h1 style={{ margin: '0 0 12px', fontSize: 32, lineHeight: 1.5, fontWeight: 800, letterSpacing: '-0.02em', color: '#10233d' }}>{children}</h1>;
}

function Subtitle({ children }: { children: any }) {
  return <p style={{ margin: 0, fontSize: 15, lineHeight: 2, color: '#5f738a', maxWidth: 520, marginInline: 'auto' }}>{children}</p>;
}

function Spinner() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
      <div
        style={{
          width: 42,
          height: 42,
          borderRadius: '50%',
          border: '3px solid #e5edf6',
          borderTopColor: '#3f7de8',
        }}
      />
    </div>
  );
}

function TransferMark() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="tg1" x1="16" y1="20" x2="80" y2="76" gradientUnits="userSpaceOnUse">
            <stop stopColor="#3B7DDD" />
            <stop offset="1" stopColor="#59B3A2" />
          </linearGradient>
        </defs>
        <circle cx="48" cy="48" r="44" fill="#F2F7FC" stroke="#DCE8F5" strokeWidth="2" />
        <circle cx="48" cy="48" r="30" fill="url(#tg1)" fillOpacity="0.10" stroke="url(#tg1)" strokeWidth="1.5" />
        <path d="M34 43H60" stroke="url(#tg1)" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M54 37L60 43L54 49" stroke="url(#tg1)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M62 55H36" stroke="#8AA3BF" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M42 49L36 55L42 61" stroke="#8AA3BF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="48" cy="48" r="43" stroke="#EAF1F8" strokeWidth="2" strokeDasharray="5 7" />
      </svg>
    </div>
  );
}

function SuccessMark() {
  return (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <circle cx="48" cy="48" r="44" fill="#F2FAF6" stroke="#D7EBE1" strokeWidth="2" />
        <circle cx="48" cy="48" r="28" fill="#2F9B6F" fillOpacity="0.10" stroke="#2F9B6F" strokeWidth="1.5" />
        <path d="M38 48.5L45 55.5L59 41.5" stroke="#2F9B6F" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
