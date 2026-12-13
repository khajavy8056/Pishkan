import { useEffect, useState } from 'react';

type Step = { key: string; label: string; status: string; message?: string; at?: string | null };
type MigrationStatus = {
  active: boolean;
  status: string;
  oldDomain: string;
  newDomain: string;
  startedAt?: string | null;
  updatedAt?: string | null;
  completedAt?: string | null;
  error?: string | null;
  progressPercent?: number;
  steps?: Step[];
  checks?: { dnsOk?: boolean; httpsOk?: boolean; checkedAt?: string; message?: string } | null;
  showMigrationPage?: boolean;
  showMovedPage?: boolean;
  redirectNewToOld?: boolean;
  redirectToOldUrl?: string | null;
};

const STEP_LABELS: Record<string, string> = {
  backup_settings: 'پشتیبان‌گیری از تنظیمات',
  update_settings: 'به‌روزرسانی تنظیمات دامنه',
  rewrite_users: 'به‌روزرسانی ایمیل کاربران',
  rewrite_mailboxes: 'به‌روزرسانی رکوردهای صندوق ایمیل',
  update_env: 'به‌روزرسانی تنظیمات سرور',
  update_nginx: 'به‌روزرسانی Nginx',
  mail_reset: 'بازتنظیم سرویس ایمیل برای دامنه جدید',
  generate_zone: 'ساخت فایل DNS Zone',
  wait_dns: 'انتظار برای اتصال دامنه جدید (DNS/SSL)',
  finalize: 'تکمیل انتقال',
};

function stepLabel(step: Step): string {
  return STEP_LABELS[step.key] || step.label || step.key;
}

function statusIcon(status: string) {
  if (status === 'done') return '✅';
  if (status === 'running') return '⏳';
  if (status === 'failed') return '❌';
  if (status === 'skipped') return '➖';
  return '•';
}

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
    return () => { alive = false; window.clearInterval(t); };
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
          <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', fontFamily: 'Vazirmatn, Tahoma, sans-serif', direction: 'rtl', color: '#10233d', background: '#f7f9fc', padding: 24 }}>
            <div>در حال انتقال به دامنه فعلی...</div>
          </div>
        );
      }
    } catch {
      // ignore and fall through
    }
  }

  if (!data.showMigrationPage && !data.showMovedPage) return <>{children}</>;

  const percent = Math.max(0, Math.min(100, Number(data.progressPercent || 0)));
  const isMoved = !!data.showMovedPage;
  const newDomain = data.newDomain || '';
  const newUrl = newDomain ? `https://${newDomain}` : '/';

  return (
    <div style={{
      minHeight: '100vh',
      background: 'linear-gradient(180deg, #f7f9fc 0%, #eef3f8 100%)',
      color: '#10233d',
      fontFamily: 'Vazirmatn, Tahoma, sans-serif',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      direction: 'rtl',
    }}>
      <div style={{
        width: '100%',
        maxWidth: 860,
        background: '#fff',
        border: '1px solid #dbe5f0',
        borderRadius: 24,
        boxShadow: '0 20px 60px rgba(16,35,61,0.08)',
        padding: '28px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
          <div style={{ width: 52, height: 52, borderRadius: 16, background: isMoved ? '#e8f7ee' : '#eef4ff', display: 'grid', placeItems: 'center', fontSize: 24 }}>
            {isMoved ? '✓' : '↗'}
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 28, lineHeight: 1.4 }}>{isMoved ? 'انتقال دامنه انجام شد' : 'در حال انتقال به دامنه جدید'}</h1>
            <p style={{ margin: '6px 0 0', color: '#5b6f86', fontSize: 14, lineHeight: 1.9 }}>
              {isMoved
                ? `سامانه به دامنه جدید منتقل شده است. برای ورود از آدرس جدید استفاده کنید.`
                : `در حال انتقال تنظیمات و سرویس‌ها به دامنه جدید هستیم. این صفحه وضعیت انتقال را نشان می‌دهد.`}
            </p>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 20 }}>
          <InfoBox label="دامنه قبلی" value={data.oldDomain || '—'} ltr />
          <InfoBox label="دامنه جدید" value={data.newDomain || '—'} ltr />
          <InfoBox label="وضعیت" value={isMoved ? 'تکمیل شد' : (data.status === 'waiting_dns' ? 'در انتظار اتصال دامنه' : 'در حال انجام')} />
          <InfoBox label="پیشرفت" value={`${percent}%`} ltr />
        </div>

        {!isMoved && (
          <>
            <div style={{ marginBottom: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#5b6f86', marginBottom: 8 }}>
                <span>پیشرفت انتقال</span>
                <span dir="ltr">{percent}%</span>
              </div>
              <div style={{ width: '100%', height: 14, background: '#e9eef5', borderRadius: 999, overflow: 'hidden' }}>
                <div style={{ width: `${percent}%`, height: '100%', background: 'linear-gradient(90deg, #1f6feb, #3fbf8f)', borderRadius: 999, transition: 'width 0.5s ease' }} />
              </div>
            </div>

            <div style={{ border: '1px solid #e6edf5', borderRadius: 16, padding: 16, marginBottom: 16 }}>
              <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>مراحل انتقال</div>
              <div style={{ display: 'grid', gap: 8 }}>
                {(data.steps || []).map((step) => (
                  <div key={step.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0', borderBottom: '1px solid #f0f4f8' }}>
                    <span style={{ width: 24, textAlign: 'center' }}>{statusIcon(step.status)}</span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, color: '#10233d' }}>{stepLabel(step)}</div>
                      {step.message ? <div style={{ fontSize: 11, color: '#6a7f95', marginTop: 3, direction: 'ltr', textAlign: 'right' }}>{step.message}</div> : null}
                    </div>
                    <div style={{ fontSize: 11, color: '#7b8da1' }}>
                      {step.status === 'done' ? 'انجام شد' : step.status === 'running' ? 'در حال انجام' : step.status === 'failed' ? 'خطا' : step.status === 'skipped' ? 'رد شد' : 'در انتظار'}
                    </div>
                  </div>
                ))}
                {(!data.steps || data.steps.length === 0) && <div style={{ fontSize: 13, color: '#6a7f95' }}>در حال آماده‌سازی...</div>}
              </div>
            </div>

            <div style={{ borderRadius: 14, background: '#f7fafc', padding: 14, fontSize: 12, lineHeight: 1.9, color: '#5b6f86' }}>
              <strong style={{ color: '#10233d' }}>وضعیت اتصال دامنه جدید: </strong>
              {data.status === 'waiting_dns'
                ? 'تنظیمات سمت سرور انجام شده است. سیستم هر چند ثانیه اتصال دامنه جدید را بررسی می‌کند. بعد از ثبت DNS در Cloudflare و فعال شدن SSL، انتقال به‌صورت خودکار تکمیل می‌شود.'
                : 'در حال انجام مراحل انتقال...'}
              {data.checks?.message ? <div style={{ marginTop: 6, direction: 'ltr', textAlign: 'right' }}>{data.checks.message}</div> : null}
              {data.error ? <div style={{ marginTop: 8, color: '#b42318' }}>خطا: {data.error}</div> : null}
            </div>
          </>
        )}

        {isMoved && (
          <div style={{ border: '1px solid #d7efe2', background: '#f3fbf7', borderRadius: 18, padding: 20 }}>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 2, color: '#234' }}>
              دامنه قبلی دیگر برای استفاده فعال نیست. سایت روی دامنه جدید آماده است.
            </p>
            <div style={{ marginTop: 16, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <a href={newUrl} style={{ display: 'inline-block', background: '#10233d', color: '#fff', textDecoration: 'none', padding: '12px 20px', borderRadius: 12, fontSize: 14, fontWeight: 700 }}>
                ورود به سایت جدید
              </a>
              <span dir="ltr" style={{ fontSize: 13, color: '#4f657d' }}>{newUrl}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function InfoBox({ label, value, ltr }: { label: string; value: string; ltr?: boolean }) {
  return (
    <div style={{ background: '#f7f9fc', border: '1px solid #e7edf4', borderRadius: 14, padding: '12px 14px' }}>
      <div style={{ fontSize: 11, color: '#6a7f95', marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: '#10233d', direction: ltr ? 'ltr' : undefined, textAlign: ltr ? 'right' : undefined }}>{value}</div>
    </div>
  );
}
