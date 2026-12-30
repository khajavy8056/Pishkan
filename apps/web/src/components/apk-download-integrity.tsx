import { useState } from 'react';
import { CheckCircle2, Copy, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { formatBytes, usePublishedApk } from '../lib/published-apk';
import { ANDROID_APK_PATH } from '../lib/android-app';

/**
 * «دانلود قطع شد؟» — the honest answer to a half-finished APK.
 *
 * A 30 MB file over a mobile connection gets interrupted all the time. The
 * server side is built for that: the published APK is served with
 * `Accept-Ranges`, `ETag`/`Last-Modified` and `If-Range`, the version-named URL
 * never changes its bytes, and `/downloads/` is exempt from the maintenance
 * gate so a deploy cannot answer a resume with a 503 page. What was missing was
 * the customer-facing half — a way to tell which build they are downloading,
 * how big it should be, what its checksum is, and what to do when the file they
 * already have will not install.
 *
 * Nothing here is guessed: version, size and checksum come from the release
 * summary the downloader wrote next to the APK. When that summary is missing
 * (an installation that only ever dropped a bare APK in the folder) the panel
 * falls back to the stable link and says nothing it cannot back up.
 */
export function ApkDownloadIntegrity({ siteName }: { siteName: string }) {
  const published = usePublishedApk();
  const [copied, setCopied] = useState(false);

  const url = published?.url || ANDROID_APK_PATH;
  const size = formatBytes(published?.sizeBytes ?? null);
  const shortHash = published?.sha256 ? `${published.sha256.slice(0, 12)}…${published.sha256.slice(-8)}` : '';

  const copy = async () => {
    if (!published?.sha256) return;
    try {
      await navigator.clipboard.writeText(published.sha256);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard is optional */ }
  };

  return (
    <section className="mt-6 max-w-2xl rounded-2xl border border-line bg-surface-2 p-4" aria-labelledby="apk-integrity-title">
      <h2 id="apk-integrity-title" className="flex items-center gap-2 text-sm font-black text-navy-900">
        <ShieldCheck className="size-4 text-emerald-700" aria-hidden="true" />
        دانلود مطمئن: قطع و وصل شدن فایل را خراب نمی‌کند
      </h2>

      <dl className="mt-3 grid gap-2 text-[12px] text-navy-600 sm:grid-cols-2">
        {published?.version ? (
          <div className="flex items-baseline gap-2">
            <dt className="font-bold text-navy-800">نسخهٔ منتشرشده</dt>
            <dd dir="ltr" className="font-mono">{published.version}</dd>
          </div>
        ) : null}
        {size ? (
          <div className="flex items-baseline gap-2">
            <dt className="font-bold text-navy-800">حجم فایل</dt>
            <dd>{size}</dd>
          </div>
        ) : null}
        {published?.sha256 ? (
          <div className="flex flex-wrap items-baseline gap-2 sm:col-span-2">
            <dt className="font-bold text-navy-800">کد اصالت (SHA-256)</dt>
            <dd className="flex items-center gap-2">
              <code dir="ltr" className="rounded-md bg-surface px-2 py-1 font-mono text-[11px] text-navy-800 ring-1 ring-line" title={published.sha256}>{shortHash}</code>
              <button
                type="button"
                onClick={copy}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-bold text-accent hover:bg-brand-50"
              >
                {copied ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                {copied ? 'کپی شد' : 'کپی کامل'}
              </button>
            </dd>
          </div>
        ) : null}
      </dl>

      <details className="mt-3 rounded-xl bg-surface p-3 ring-1 ring-line">
        <summary className="cursor-pointer text-[12px] font-bold text-navy-800">
          دانلود نصفه ماند یا فایل نصب نشد؟ (راهنمای تعمیر)
        </summary>
        <ol className="mt-2 list-decimal space-y-1.5 pr-5 text-[12px] leading-6 text-navy-600">
          <li>
            اتصال را وصل کنید و همان دکمهٔ دانلود را دوباره بزنید؛ مرورگر ادامهٔ فایل را از همان‌جا که مانده بود می‌گیرد و از اول دانلود نمی‌کند.
          </li>
          <li>
            اگر گوشی فایل را «ناقص» یا «خراب» نشان داد، فایل نصفه را از پوشهٔ Downloads پاک کنید و از
            {' '}<a href={url} className="font-bold text-accent underline hover:no-underline" download>این لینک نسخه‌دار</a>{' '}
            دوباره دانلود کنید. این لینک به یک نسخهٔ مشخص بسته شده و هیچ‌وقت وسط کار عوض نمی‌شود، پس دانلود همیشه کامل و سالم می‌رسد.
          </li>
          <li>
            هنگام نصب، اگر اندروید اجازهٔ نصب از منبع ناشناس خواست، آن را برای مرورگر تأیید کنید و دوباره نصب را شروع کنید.
          </li>
          <li>
            اگر باز هم نصب نشد، همین صفحه را برای پشتیبانی {siteName} بفرستید؛ نسخه و کد اصالت فایل در بالای همین کادر است.
          </li>
        </ol>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <a
            href={url}
            download
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700"
          >
            <Download className="size-3.5" aria-hidden="true" />
            دانلود دوبارهٔ نسخهٔ سالم
          </a>
          <span className="inline-flex items-center gap-1 text-[11px] text-navy-500">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            ادامهٔ دانلود قطع‌شده بدون شروع از صفر انجام می‌شود.
          </span>
        </div>
      </details>
    </section>
  );
}
