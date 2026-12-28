# اپ وب نصب‌شدنی مشتریان (PWA) — `apps/web-app`

همان اپلیکیشن مشتریان که در `apps/mobile` برای اندروید ساخته شده است، اینجا برای
**مرورگر** ساخته می‌شود تا روی **آیفون** (Safari → Add to Home Screen) و اندروید
نصب شود و در حالت مستقل، بدون نوار مرورگر، باز شود.

- سورس، تصاویر، فونت‌ها، تم، ویجت‌ها، صفحات و منطق **از همان اپ** آمده است؛
  ظاهر و رفتار تغییر نکرده است.
- به همان بک‌اند و همان حساب‌های کاربری وصل می‌شود؛ هیچ دیتابیس یا سامانهٔ
  موازی ساخته نشده است.
- `apps/mobile` و `apps/web` دست‌نخورده‌اند.

## چه چیزی برای وب عوض شده است (و چرا)

| قابلیت | اندروید | وب (این اپ) |
|---|---|---|
| فایل و مدرک | `File` روی دیسک | بایت‌ها در حافظه (`lib/platform/picked_document.dart`) — مرورگر مسیر قابل‌خواندن نمی‌دهد |
| دوربین مدرک | پیش‌نمایش زندهٔ `camera` + برش | دوربین سیستم گوشی (`<input capture>`) و بازبینی عکس در همان صفحه |
| باز کردن فایل تحویلی | `OpenFilex` | برنامهٔ دانلود مرورگر (`lib/platform/files.dart`) |
| تصاویر نیازمند ورود | `CachedNetworkImage` با هدر | دریافت با توکن و نمایش از حافظه (`lib/platform/net_image.dart`) — `img` هدر نمی‌فرستد |
| اعلان درون‌برنامه‌ای | پلاگین اعلان اندروید | همان فهرست اعلان‌ها + Notification API (`lib/services/notifier.dart`) |
| اعلان با اپ بسته | FCM + سرویس نیتیو | **Web Push** استاندارد با VAPID (`lib/services/push.dart` + `web/sw.js`) |
| پس‌زمینه | WorkManager | تایمر تا وقتی صفحه باز است + Web Push برای حالت بسته |
| اثر انگشت | `local_auth` | در دسترس نیست؛ ورود با کد یک‌بارمصرف (بدون ادعای دروغین) |
| دیپ‌لینک | `app_links` (`pishkan://`) | پارامترهای URL روی همان مبدا (`?invite=`, `?paymentId=`, `?link=`) |
| به‌روزرسانی | نصب APK جدید | Service Worker + دکمهٔ «به‌روزرسانی» |

## ساخت و اجرا

```bash
cd apps/web-app
flutter pub get
flutter analyze
flutter test
flutter build web --release --no-web-resources-cdn \
  --dart-define=APP_ENV=production --dart-define=API_BASE_URL=auto
node scripts/serve-preview.mjs      # http://127.0.0.1:8080 با پروکسی /api
```

`API_BASE_URL=auto` یعنی «همان مبدایی که صفحه از آن باز شده»؛ در استقرار، Worker
مسیرهای `/api` را به API دفتر پروکسی می‌کند تا اپ same-origin بماند (بدون نیاز به
تغییر CORS روی سرور تولید).

## استقرار

`.github/workflows/webapp.yml` بیلد را می‌سازد و در صورت وجود سکرت‌های
`CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID` روی Cloudflare Workers منتشر
می‌کند (`wrangler.jsonc` + `worker/index.js`). جزئیات و محدودیت‌های واقعی:
[`docs/WEBAPP-PWA-FA.md`](../../docs/WEBAPP-PWA-FA.md).
