import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, BookOpen, TestTube2 } from 'lucide-react';
import { Button } from './ui';
import { api, ApiFailure } from '../lib/api';

const ExternalLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="font-bold text-brand-700 underline underline-offset-2">{children} ↗</a>
);

export type BackupDrillTarget = 'local' | 'sftp' | 'ftp' | 'gdrive';
export type BackupStorageGuideHandle = { runDrill: (target: BackupDrillTarget) => void; test: (target: Exclude<BackupDrillTarget, 'local'>) => void };

export const BackupStorageGuide = forwardRef<BackupStorageGuideHandle, { unsaved: boolean }>(function BackupStorageGuide({ unsaved }, ref) {
  type Target = BackupDrillTarget;
  type Step = { name: string; status: 'done' | 'failed'; message: string };
  type Job = { status: string; progress: number; message: string; result?: { target?: Target; steps?: Step[] } | null };
  const [busy, setBusy] = useState(false);
  const [drill, setDrill] = useState<Job | null>(null);
  const [drillBusy, setDrillBusy] = useState(false);
  const mounted = useRef(true);
  const storageKey = 'pishkan.backup-drill-job';
  const poll = async (jobId: string) => {
    while (mounted.current) {
      const response = await api.get<{ data: Job }>(`/api/system/backups/jobs/${encodeURIComponent(jobId)}`);
      if (!mounted.current) return;
      setDrill(response.data);
      if (response.data.status !== 'running') { sessionStorage.removeItem(storageKey); return; }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  };
  const errorResult = (error: unknown, target?: Target) => {
    if (mounted.current) setDrill({ status: 'failed', progress: 0, message: error instanceof ApiFailure ? error.message : 'دریافت وضعیت آزمون ممکن نشد؛ عملیات ممکن است در سرور ادامه داشته باشد. صفحه را دوباره باز کنید.', result: { target } });
  };
  useEffect(() => {
    mounted.current = true;
    const jobId = sessionStorage.getItem(storageKey);
    if (jobId) {
      setDrillBusy(true);
      void poll(jobId).catch(errorResult).finally(() => { if (mounted.current) setDrillBusy(false); });
    }
    return () => { mounted.current = false; };
  }, []);
  const runDrill = async (target: Target) => {
    if (unsaved || busy || drillBusy) return;
    setDrillBusy(true);
    setDrill({ status: 'running', progress: 0, message: 'در حال شروع آزمون عملی…', result: { target, steps: [] } });
    try {
      const started = await api.post<{ data: { id: string } }>('/api/system/backups/drills', { target });
      sessionStorage.setItem(storageKey, started.data.id);
      await poll(started.data.id);
    } catch (error) { errorResult(error, target); }
    finally { if (mounted.current) setDrillBusy(false); }
  };
  const [result, setResult] = useState<{ ok: boolean; target?: string; message: string } | null>(null);
  const test = async (target?: 'sftp' | 'ftp' | 'gdrive') => {
    if (unsaved || busy || drillBusy) return;
    setBusy(true);
    setResult(null);
    try {
      const response = target
        ? await api.post<{ data: { ok: boolean; target: string; message: string } }>('/api/system/backups/external/test', { target })
        : await api.post<{ data: { ok: boolean; target: string; message: string } }>('/api/system/backups/external/test');
      setResult(response.data);
    } catch (error) {
      setResult({ ok: false, target, message: error instanceof ApiFailure ? error.message : 'آزمایش اتصال انجام نشد. مجوز، تنظیمات و ارتباط را بررسی کنید.' });
    } finally { setBusy(false); }
  };
  useImperativeHandle(ref, () => ({ runDrill, test }));
  return (
    <section id="backup-test-results" aria-label="راهنمای ذخیره‌سازی پشتیبان" className="mb-5 space-y-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4 text-xs leading-6 text-navy-800">
      <h3 className="flex items-center gap-2 text-sm font-bold text-navy-900"><BookOpen className="size-4 text-accent" /> راهنمای اتصال فضای پشتیبان</h3>
      <p>می‌توانید یک مقصد یا هم‌زمان SFTP، FTPS و Google Drive را انتخاب کنید؛ برای هر نوع فقط یک حساب قابل تنظیم است. حالت چند مقصد را صریحاً فعال و هر مقصد دلخواه را جداگانه انتخاب کنید. S3، WebDAV و اتصال مستقیم SMB/NAS پشتیبانی نمی‌شود؛ اگر NAS سرویس SFTP دارد از روش SFTP استفاده کنید.</p>
      <p className="rounded-xl bg-amber-50 p-3 text-amber-950"><AlertTriangle className="ml-1 inline size-4" /> فایل‌های محلی API و نسخه‌های قبلی رمزگذاری نشده‌اند. انتقال خارجی رمزگذاری‌شده فقط با فعال‌سازی صریح و فایل عبارت مستقلِ آماده‌شده توسط مدیر سرور انجام می‌شود؛ برای بکاپ فقط دیتابیس انتقال در این حالت رد می‌شود. فایل موقت plaintext، مقصد مورد اعتماد و فضای رمزگذاری‌شده را فراموش نکنید. حذف خودکار مقصد اختیاری و پیش‌فرض خاموش است؛ نسخه‌های قدیمی بدون تاریخچهٔ جدید و بکاپ محلی حذف نمی‌شوند. فضای هر دو را پایش کنید.</p>
      <details className="rounded-xl bg-surface p-3">
        <summary className="cursor-pointer font-bold">آموزش قدم‌به‌قدم Google Drive</summary>
        <ol className="mt-3 list-decimal space-y-2 pr-5">
          <li>با حساب مالک فضای پشتیبان وارد <ExternalLink href="https://console.cloud.google.com/">Google Cloud Console</ExternalLink> شوید؛ از انتخابگر بالای صفحه یک پروژهٔ جدید بسازید و همان پروژه را انتخاب کنید.</li>
          <li>در <ExternalLink href="https://console.cloud.google.com/apis/library/drive.googleapis.com">کتابخانهٔ Google Drive API</ExternalLink>، دکمهٔ Enable را بزنید.</li>
          <li>در <ExternalLink href="https://console.cloud.google.com/auth/overview">Google Auth Platform</ExternalLink>، تنظیمات Branding و ایمیل پشتیبانی را تکمیل کنید. در Audience نوع External و حساب خود را به Test users اضافه کنید. نام بخش‌ها ممکن است در کنسول گوگل تغییر کند.</li>
          <li>در Data Access، محدودهٔ <code dir="ltr">https://www.googleapis.com/auth/drive.file</code> را اضافه کنید. این دسترسی همهٔ فایل‌های Drive را در اختیار برنامه قرار نمی‌دهد.</li>
          <li>در <ExternalLink href="https://console.cloud.google.com/apis/credentials">Credentials</ExternalLink> روی Create Credentials و OAuth client ID بزنید، نوع Web application را انتخاب کنید و نشانی <code dir="ltr">https://developers.google.com/oauthplayground</code> را دقیقاً در Authorized redirect URIs ثبت کنید. Client ID و Client Secret را در جای امن نگه دارید.</li>
          <li><ExternalLink href="https://developers.google.com/oauthplayground/">OAuth 2.0 Playground</ExternalLink> را باز کنید. چرخ‌دندهٔ بالا را بزنید، Use your own OAuth credentials را فعال و همان Client ID و Client Secret را وارد کنید. Access type را Offline بگذارید.</li>
          <li>در مرحلهٔ ۱، نشانی محدودهٔ <code dir="ltr">https://www.googleapis.com/auth/drive.file</code> را انتخاب یا وارد کنید و Authorize APIs را بزنید. با همان حساب Drive وارد شوید و دسترسی را تأیید کنید. در مرحلهٔ ۲، Exchange authorization code for tokens را بزنید و Refresh Token را کپی کنید.</li>
          <li>در فرم پایین این صفحه مقصد Google Drive و سه مقدار Client ID، Client Secret و Refresh Token را وارد و ذخیره کنید. برای شروع شناسهٔ پوشه را خالی بگذارید تا ریشهٔ My Drive استفاده شود. پوشه‌ای که خارج از برنامه ساخته شده ممکن است با دسترسی محدود drive.file قابل استفاده نباشد؛ پس از ثبت شناسه حتماً آزمایش کنید.</li>
          <li>«آزمایش Google Drive» را بزنید، سپس در <Link to="/admin/operations?tab=backup" className="font-bold text-brand-700 underline">عملیات ← پشتیبان‌گیری</Link> یک بکاپ بسازید و بازخوانی هر جزء را در تاریخچه ببینید. به‌طور دوره‌ای بازیابی را روی محیط آزمایشی اجرا کنید.</li>
        </ol>
        <p className="mt-3">در حالت Testing، توکن‌های پروژهٔ خارجی ممکن است پس از هفت روز منقضی شوند؛ انتشار برنامه، سیاست‌ها، محدودیت‌های حساب و نیاز احتمالی به بررسی گوگل را در کنسول بررسی کنید. لغو دسترسی یا سیاست‌های امنیتی گوگل نیز می‌تواند توکن را باطل کند.</p>
      </details>
      <details className="rounded-xl bg-surface p-3">
        <summary className="cursor-pointer font-bold">آموزش هاست، سرور دوم یا NAS با SFTP / FTPS</summary>
        <ol className="mt-3 list-decimal space-y-2 pr-5">
          <li>از ارائه‌دهندهٔ هاست یا مدیر NAS، نام میزبان، پورت، نام کاربری، مسیر پوشه و رمز یا کلید خصوصی را بگیرید. کاربری با دسترسی محدود به پوشهٔ پشتیبان بسازید و فضای خالی را بررسی کنید.</li>
          <li>برای SFTP معمولاً پورت ۲۲ است. اثر انگشت کلید میزبان با قالب <code dir="ltr">SHA256:...</code> را از یک کانال مستقل با مدیر مقصد تطبیق دهید؛ گرفتن و قبول خودکار اثر انگشت از همان اتصال امن نیست. اگر کلید خصوصی وارد شود، به‌جای رمز استفاده می‌شود.</li>
          <li>برای هاست FTP، گزینهٔ FTPS و گواهی معتبر سرور الزامی است؛ FTP بدون TLS در محیط عملیاتی پذیرفته نمی‌شود. معمولاً پورت ۲۱ و امکان ارتباط passive لازم است. SFTP و FTPS دو پروتکل متفاوت‌اند.</li>
          <li>مقصد و فیلدهای مربوط را پایین همین صفحه وارد، ذخیره و آزمایش کنید. اگر خطا می‌دهد پورت، دیوارهٔ آتش، رمز، اثر انگشت، مجوز خواندن/نوشتن/حذف در پوشه و فضای خالی را بررسی کنید.</li>
        </ol>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" loading={busy} disabled={unsaved || drillBusy} onClick={() => test()}><TestTube2 className="size-4" /> آزمایش مقصد تکی ذخیره‌شده</Button>
        <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => test('sftp')}>آزمایش SFTP</Button>
        <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => test('ftp')}>آزمایش FTPS</Button>
        <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => test('gdrive')}>آزمایش Google Drive</Button>
        <span>{unsaved ? 'ابتدا تغییرات پشتیبان را ذخیره کنید.' : 'هر مقصد را جداگانه آزمایش کنید. یک فایل تصادفی نوشته، بازخوانی و حذف می‌شود؛ این آزمون جایگزین بازیابی آزمایشی نیست.'}</span>
      </div>
      <div className="space-y-2 rounded-xl bg-surface p-3">
        <p className="font-bold">آزمون عملی ساخت و بازیابی کامل</p>
        <p>برای هر مقصد، نسخهٔ کامل تازه ساخته و در محیط جداگانه بازیابی می‌شود؛ داده‌های اصلی جایگزین نمی‌شوند. نسخهٔ ایمنی محلی نگه داشته می‌شود. مقصد خارجی به فایل عبارت بازیابی API نیاز دارد و فقط بستهٔ رمزگذاری‌شده دریافت می‌کند. این عملیات ممکن است زمان و فضای زیادی مصرف کند.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => runDrill('local')}>تست کامل فضای محلی</Button>
          <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => runDrill('sftp')}>تست کامل SFTP</Button>
          <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => runDrill('ftp')}>تست کامل FTPS</Button>
          <Button size="sm" variant="ghost" disabled={unsaved || busy || drillBusy} onClick={() => runDrill('gdrive')}>تست کامل Google Drive</Button>
        </div>
        {drill && <div role="status" className={drill.status === 'failed' || drill.status === 'interrupted' ? 'text-rose-800' : 'text-navy-800'}>
          <p>{drill.result?.target && <span dir="ltr">{drill.result.target}: </span>}{drill.message} ({drill.progress}٪)</p>
          <ul>{drill.result?.steps?.map((step, index) => <li key={`${step.name}-${index}`}>{step.status === 'done' ? '✓' : '✕'} {step.name}: {step.message}</li>)}</ul>
        </div>}
      </div>
      {result && !unsaved && <p role="status" className={result.ok ? 'text-emerald-800' : 'text-rose-800'}>{result.target && <span dir="ltr">{result.target}: </span>}{result.message}</p>}
    </section>
  );
});
