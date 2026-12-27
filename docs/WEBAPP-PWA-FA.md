# اپ وب نصب‌شدنی مشتریان (PWA) — آیفون و اندروید

این سند توضیح می‌دهد `apps/web-app` چیست، چه چیزی با اپ اندروید یکی است، چه چیزی
عمداً تفاوت دارد، چطور منتشر می‌شود و چه چیزهایی هنوز به دستگاه واقعی یا به تنظیم
بیرونی نیاز دارند.

> **قاعدهٔ کلی:** این اپ یک *پورت* از همان اپ اندروید است، نه یک سایت تازه شبیه اپ.
> همان `lib/`، همان ویجت‌ها، همان تم، همان صفحات و همان متن‌ها. تفاوت‌ها فقط جایی
> است که مرورگر چیزی را که اندروید دارد نمی‌دهد (دوربین زنده، اثر انگشت،
> اعلان با اپ بسته، فایل روی دیسک) — و هر تفاوت در ادامه صریح آمده است.

## ۱. چرا `apps/web-app` و نه تغییر دادن `apps/mobile`

- ساختار Flutter برای وب به `web/`، `MaterialApp` بدون اندروید-فقط‌ها، و
  وابستگی‌های سازگار با مرورگر نیاز دارد؛ دست‌زدن به `apps/mobile` یعنی خطر
  شکستن بیلد APK و امضای رسمی.
- `apps/web` هم پنل وب React است (مشتری/کارمند/مدیر) و نباید با اپ مشتری قاطی شود.
- در نتیجه: یک بستهٔ Flutter سوم و مستقل، با CI مستقل، که همان API را صدا می‌زند.

## ۲. نقشهٔ پرونده‌ها

```
apps/web-app/
  lib/                     همان سورس اپ اندروید + تغییرات پلتفرمی
    platform/              لایهٔ تازهٔ وب (تنها بخش نوساز)
      picked_document.dart فایل در حافظه به‌جای مسیر روی دیسک
      net_image.dart       تصویر با توکن (چون <img> هدر نمی‌فرستد)
      files.dart           سپردن فایل به دانلودر مرورگر
      web_bridge.dart      قرارداد Dart ↔ مرورگر (با stub برای تست)
      web_bridge_web.dart  پیاده‌سازی با dart:js_interop
      web_bridge_stub.dart حالت غیرمرورگر (تست)
    services/push.dart     Web Push (VAPID) به‌جای FCM
    services/notifier.dart اعلان مرورگر + تایمر به‌جای WorkManager
    screens/install_guide.dart  «افزودن به صفحهٔ اصلی» و وضعیت واقعی اعلان
  web/
    index.html             متاهای iOS، اسپلش، لودر سفارشی، ثبت Service Worker
    manifest.webmanifest   نام/آیکن/رنگ/حالت مستقل/میان‌برs
    sw.js                  Worker اصلی: Flutter Worker را import می‌کند + push
    pishkan-bridge.js      پل مرورگر (بدون build step)
    icons/, splash/        آیکن‌های iOS/اندروید و تصاویر لانچ iOS
  worker/index.js          Cloudflare Worker: فایل‌های استاتیک + پروکسی same-origin
  wrangler.jsonc           تنظیم انتشار
  scripts/serve-preview.mjs سرور پیش‌نمایش محلی با همان قرارداد پروکسی
```

## ۳. تفاوت‌های واقعی با اپ اندروید

| موضوع | اندروید | وب | نتیجه برای مشتری |
|---|---|---|---|
| فایل/مدرک | `File` روی دیسک | بایت در حافظه | یکسان: انتخاب، آپلود، کیفیت‌سنجی سرور |
| دوربین مدرک | پیش‌نمایش زندهٔ درون‌برنامه + برش | دوربین سیستم گوشی | عکس همان است؛ برش/چراغ درون‌برنامه در وب نیست |
| فایل تحویلی | `OpenFilex` | دانلودر مرورگر | فایل در Downloads / فایل‌های iOS |
| تصویر خصوصی | هدر توکن با کلاینت بومی | fetch با توکن + نمایش از حافظه | یکسان |
| اعلان درون‌برنامه‌ای | پلاگین اعلان | فهرست اعلان‌ها + Notification API | یکسان |
| اعلان با اپ بسته | FCM | Web Push | روی iOS فقط ۱۶٫۴+ و فقط پس از نصب |
| پس‌زمینه | WorkManager | تایمر تا وقتی اپ باز است | اعلان بسته فقط با Web Push |
| اثر انگشت | `local_auth` | ندارد | ورود با کد یک‌بارمصرف |
| دیپ‌لینک | `pishkan://` | پارامتر URL | لمس اعلان همان صفحه را باز می‌کند |
| به‌روزرسانی | APK جدید | Service Worker + دکمه | اپ خودش نسخهٔ تازه را می‌گیرد |

## ۴. نصب روی آیفون (چیزی که Safari می‌دهد)

Safari هیچ دکمهٔ نصبی نمی‌دهد (`beforeinstallprompt` وجود ندارد). مسیر واقعی:

1. صفحه را در **Safari** باز کنید (نه در اینستاگرام/تلگرام).
2. دکمهٔ **اشتراک‌گذاری** (مربع با فلش).
3. **Add to Home Screen** → **Add**.
4. اپ را از آیکن باز کنید: بدون نوار آدرس، با اسپلش اختصاصی.

در اپ: **پروفایل → اپ روی این دستگاه → نصب روی صفحهٔ اصلی** همین مراحل را با
شماره و به‌صورت خودکار برای همان دستگاه (iOS/اندروید/دسکتاپ) نشان می‌دهد.

روی اندروید/Chrome دکمهٔ نصب واقعی است (Install sheet) و همان‌جا باز می‌شود.

## ۵. اعلان‌ها

- **درون‌برنامه‌ای:** همان فهرست اعلان‌های اپ؛ آک (`delivered_at`) همان قرارداد
  قبلی را دارد، پس پیامک تکراری فرستاده نمی‌شود.
- **Web Push:** استاندارد VAPID. سرور از قبل پیاده‌سازی دارد
  (`/api/push/public-key`, `/api/push/subscribe`, `/api/push/unsubscribe`,
  `/api/push/subscription-status`). هیچ تغییری در بک‌اند لازم نشد.
- **پیوند اشتراک با حساب:** اشتراک به مرورگر تعلق دارد، پس در هر ورود دوباره به
  حساب جاری بسته می‌شود و در خروج کامل، ابتدا از سرور حذف و بعد در مرورگر لغو
  می‌شود (`PushService.unregisterFromServer()`).
- **لمس اعلان:** Service Worker پنجرهٔ باز را پیدا می‌کند و لینک را در همان
  فرایند می‌فرستد؛ اگر اپ بسته بود، `/?link=/app/requests/<id>` را باز می‌کند و
  `PushService` لینک را به `openCustomerNotification` تحویل می‌دهد.

محدودیت‌های صادقانه (همه در UI هم گفته می‌شوند):

| محدودیت | رفتار |
|---|---|
| iOS < 16.4 | Web Push ندارد → پیام «این نسخهٔ iOS پشتیبانی نمی‌کند» |
| iOS در تب Safari (نصب‌نشده) | اشتراک ممکن نیست → پیام «اول به صفحهٔ اصلی اضافه کنید» |
| اجازهٔ اعلان | فقط با لمس دکمه (Safari درخواست بدون gesture را نادیده می‌گیرد) |
| اپ بسته، بدون push | تایمر فقط تا وقتی صفحه باز است کار می‌کند |
| `sms.push_enabled` خاموش | پیام «ارسال لحظه‌ای در تنظیمات دفتر خاموش است» |

## ۶. ورود، نشست و خروج

- ورود همان جریان OTP موبایل است؛ توکن در `flutter_secure_storage` (وب:
  رمزنگاری‌شده با WebCrypto در localStorage) و پروفایل هم همان‌جا نگه داشته
  می‌شود، پس بستن و بازکردن PWA نشست را از دست نمی‌دهد.
- انقضای نشست: هر پاسخ `401` نشست را پاک می‌کند و کاربر به صفحهٔ ورود می‌رود
  (همان رفتار اپ).
- خروج کامل: `signOut` توکن، پروفایل، کش تصاویر (`clearImageCache`)، کش عمومی
  محتوا، اشتراک push و توکن نشستِ Service Worker را پاک می‌کند. با «برگشت» به
  صفحهٔ قبلی هیچ داده‌ای نمایش داده نمی‌شود، چون صفحه‌ها بدون نشست
  `home` را به Splash → Login می‌فرستند.
- در حالت نصب‌شده هر بار باز شدن از آیکن، بوت کامل و بررسی نشست انجام می‌شود.

## ۷. کش و به‌روزرسانی

- `sw.js` **تنها** Worker ثبت‌شده و **خودبسنده** است: پوستهٔ اپ (index،
  manifest، آیکن‌ها) را در install پیش‌کش می‌کند، دارایی‌های هش‌دار را
  cache-first با تازه‌سازی پس‌زمینه نگه می‌دارد و ناوبری را network-first با
  بازگشت به پوسته انجام می‌دهد.
- ⚠️ نکتهٔ مهمی که در تست واقعی مرورگر پیدا شد: `flutter_service_worker.js`
  تولیدشدهٔ Flutter در نسخه‌های فعلی یک «سنگ قبر» است و در activate خودش را
  unregister می‌کند. نسخهٔ قبلی این پروژه آن را import می‌کرد و در نتیجه مرورگر
  Worker ما را (و با آن push و آفلاین را) بی‌صدا دور می‌ریخت. الان هیچ
  `importScripts` ای وجود ندارد، `index.html` هم `flutter_bootstrap.js` را
  بارگذاری نمی‌کند و CI با `node --check` و یک grep منفی جلوی بازگشت این باگ را
  می‌گیرد.
- `index.html` و Worker با `no-cache` سرو می‌شوند، دارایی‌ها با کش نسخه‌دار.
- پاسخ‌های `/api`, `/uploads`, `/downloads` هرگز کش نمی‌شوند
  (`runtimeCaching` و مسیر `NetworkOnly` در Worker).
- هیچ داده‌ای از حساب در کش عمومی ذخیره نمی‌شود؛ تصاویر فقط در حافظهٔ همان
  نشست‌اند و در خروج پاک می‌شوند.
- نسخهٔ تازه: Worker در پس‌زمینه دانلود می‌شود؛ پیام/دکمهٔ «به‌روزرسانی» پیام
  `SKIP_WAITING` می‌فرستد و صفحه یک بار reload می‌شود. سیاست حداقل نسخه
  (`app.min_version`) همان‌طور که در اپ اجرا می‌شود، اینجا هم بوت را می‌بندد.

## ۸. استقرار

`.github/workflows/webapp.yml`:

1. `flutter analyze` و `flutter test`
2. `flutter build web --release --no-web-resources-cdn`
   (CanvasKit همراه اپ بسته می‌شود؛ `gstatic` در دسترس مشتری نیست)
3. بررسی اینکه `sw.js`, `manifest`, پل و آیکن iOS واقعاً در خروجی هستند
   (نبودشان یعنی نصب پوچ) + `node --check build/web/sw.js`
4. آپلود artifact `pishkan-webapp`
5. اگر سکرت‌ها موجود باشند: `wrangler deploy`

`sms.push_enabled` و `app.min_version` از پنل مدیریت همان‌طور که برای اپ اندروید
تنظیم می‌شوند، برای این اپ هم اثر دارند.

### زیردامنهٔ اختصاصی (مثلاً `app.takpishkhan.com`)

بدون هیچ تنظیمی، Worker با نام `pishkan-app` روی
`https://pishkan-app.<account>.workers.dev` بالا می‌آید. برای زیردامنهٔ خودتان:

1. **دامنه در همان اکانت Cloudflare باشد** (Zone فعال، نیم‌سرورها روی Cloudflare).
2. در `apps/web-app/wrangler.jsonc` خط `routes` را از حالت توضیح خارج کنید:
   ```jsonc
   "routes": [{ "pattern": "app.takpishkhan.com", "custom_domain": true }]
   ```
   با `custom_domain: true` خودِ Cloudflare رکورد DNS و گواهی TLS را می‌سازد
   (پیشنهادی). اگر DNS را دستی می‌خواهید: یک رکورد `CNAME app → pishkan-app.<account>.workers.dev`
   با پروکسی نارنجی بسازید و از `{ "pattern": "app.takpishkhan.com/*", "zone_name": "takpishkhan.com" }`
   استفاده کنید — در این حالت گواهی را هم خودتان باید صادر کنید.
3. در `vars` مقدار `API_ORIGIN` را روی آدرس واقعی API بگذارید (پیش‌فرض
   `https://takpishkhan.com`) و `ALLOW_ORIGIN_REWRITE` را همان `false` نگه دارید
   اگر می‌توانید `CORS_ORIGINS` سرور را ویرایش کنید.
4. سکرت‌های GitHub (Settings → Secrets and variables → Actions):
   - `CLOUDFLARE_API_TOKEN` — دسترسی‌ها: Account → *Workers Scripts: Edit*،
     Zone → *Workers Routes: Edit*، Zone → *Zone: Read*، Account → *Account
     Settings: Read*.
   - `CLOUDFLARE_ACCOUNT_ID` — از داشبورد Cloudflare (Workers & Pages → Overview).
5. استقرار: Actions → «Web app (PWA)» → Run workflow با `deploy=true` (یا هر
   push روی `main` وقتی سکرت‌ها موجودند). مرحلهٔ deploy فقط با وجود همین دو
   سکرت اجرا می‌شود؛ نبودشان بیلد را خراب نمی‌کند.
6. **مبدأ (Origin) را مجاز کنید**: `https://app.takpishkhan.com` را به
   `CORS_ORIGINS` سرور اضافه کنید؛ در غیر این صورت API همهٔ درخواست‌ها را با
   «درخواست از مبدأ نامعتبر» رد می‌کند. اگر ویرایش سرور ممکن نیست،
   `ALLOW_ORIGIN_REWRITE=true` را در `vars` بگذارید (فقط چون Worker در اختیار
   خود دفتر است).
7. بررسی نهایی:
   ```bash
   curl -I https://app.takpishkhan.com                          # 200 + text/html
   curl -s https://app.takpishkhan.com/manifest.webmanifest | head -c 120
   curl -s -o /dev/null -w '%{http_code}\n' https://app.takpishkhan.com/main.dart.js
   curl -s -X POST https://app.takpishkhan.com/api/auth/otp/request \
     -H 'content-type: application/json' -d '{"mobile":"09121234567","kind":"customer"}'
   ```

این اپ باید روی زیردامنهٔ خودش باشد (ریشهٔ `/`)، نه زیر مسیری از پنل وب: scope
Service Worker و `start_url` روی `/` تنظیم شده‌اند.

### سکرت‌ها و تنظیمات لازم (خارج از مخزن)

| نام | کجا | چه کاری |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | GitHub → Secrets → Actions | انتشار روی Cloudflare |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub → Secrets → Actions | همان |
| `API_ORIGIN` | `apps/web-app/wrangler.jsonc` (پیش‌فرض `https://takpishkhan.com`) | مقصد پروکسی `/api` |

بدون سکرت‌ها workflow سبز می‌ماند ولی منتشر نمی‌کند (فقط artifact).

**هیچ تغییر CORS روی سرور تولید لازم نیست**، چون Worker مسیرهای API را
same-origin پروکسی می‌کند. فقط اگر بخواهید اپ را بدون Worker و با
`API_BASE_URL=https://takpishkhan.com` بیلد کنید، باید دامنهٔ اپ به
`CORS_ORIGINS` سرور اضافه شود.

### بازگشت از درگاه پرداخت

اپ اندروید با `pishkan://payment/return?...` برمی‌گردد. در PWA مرورگر چنین
اسکیمی را به اپ نصب‌شده نمی‌دهد، پس:
- اگر درگاه به همان مبدا برگردد (`?paymentId=..&purpose=..&result=..`)، اپ
  خودش آن را می‌خواند و وضعیت را از سرور می‌گیرد؛
- برای بازگشت مطمئن، نشانی بازگشت درگاه در تنظیمات پرداخت باید به دامنهٔ همین
  PWA اشاره کند (تنظیم بیرونی، در سند `docs/PAYMENT...`/پنل مدیریت). فعلاً وضعیت
  پرداخت پس از بازگشت دستی به اپ هم از سرور خوانده می‌شود و گم نمی‌شود.

## ۹. آزمون‌ها و آنچه هنوز روی دستگاه واقعی لازم است

خودکار در CI:

- `flutter analyze`, `flutter test` (شامل `test/pwa_shell_test.dart`: وجود آیکن‌ها،
  متاهای iOS، تصاویر لانچ، هندلر push و نبود Worker دوم)
- ساخت واقعی `flutter build web` و بررسی محتوای خروجی
- پیش‌نمایش محلی با `scripts/serve-preview.mjs` (همان قرارداد پروکسی)

### اگر ورود «برگشت به صفحهٔ لاگین» داد

دو علت شناخته‌شده دارد و هر دو در نسخهٔ فعلی بسته شده‌اند:

1. **مرورگر ذخیرهٔ امن را نمی‌پذیرد.** `flutter_secure_storage` روی وب از
   WebCrypto (AES-GCM) استفاده می‌کند و آن فقط در «بافت امن» در دسترس است؛
   داخل iframe محدود، روی `http://` یا در حالت ناشناس می‌تواند رد شود. قبلاً
   `signIn` در این حالت خطا می‌داد و نشستِ تازه را پاک می‌کرد، یعنی کد درست بود
   ولی اپ بلافاصله به لاگین برمی‌گشت. الان نشست در حافظه می‌ماند، صفحهٔ خانه یک
   بار پیام می‌دهد که «تا وقتی این صفحه باز است وارد مانده‌اید» و راه‌حل (تب
   تازه، آدرس `https`) را می‌گوید.
2. **اجرای بستهٔ قبلی از کش.** `main.dart.js` بین بیلدها نام ثابت دارد؛ اگر
   Worker آن را cache-first سرو کند، بعد از هر انتشار یک بار اپ دیروز اجرا
   می‌شود. الان اسکریپت‌های ورودی network-first هستند و نسخهٔ کش پوسته `v3` است.

برای دیدن خطاهای واقعی مرورگر، سرور پیش‌نمایش هر error/rejection/console.warn و
هر پاسخ ناموفق `/api` را در لاگ خودش چاپ می‌کند و در
`GET /__preview/log` نگه می‌دارد.

### پیش‌نمایش بدون صفحهٔ ورود

ورود مشتری با پیامک است و در پیش‌نمایش نه تلفنی در کار است نه کدی؛ پس
`serve-preview.mjs` به‌صورت پیش‌فرض با `--auto-login` اجرا می‌شود:

```bash
node apps/web-app/scripts/serve-preview.mjs --port 8080        # ورود خودکار روشن
node apps/web-app/scripts/serve-preview.mjs --no-auto-login    # صفحهٔ ورود، مثل اپ
node apps/web-app/scripts/serve-preview.mjs --auto-login=09121234567
```

نحوهٔ کار: سرور پیش‌نمایش یک نشست واقعی از همان API می‌گیرد (مسیر توسعهٔ OTP با
`sms.provider=console`)، آن را در همان حافظهٔ رمزنگاری‌شده‌ای که خود اپ
(`flutter_secure_storage`) استفاده می‌کند می‌نویسد و صفحه را یک بار reload
می‌کند؛ اپ مستقیم روی «خانه» باز می‌شود. نشست در
`apps/web-app/build/.preview-session.json` کش می‌شود (خارج از گیت) تا هر بار
حساب تازه ساخته نشود و محدودیت‌های امنیتی ورود (کپچای ریسک‌محور) درگیر نشوند.
هیچ‌کدام از این‌ها در بیلد، در `worker/index.js` یا در محیط واقعی وجود ندارد.

در همین دور، بستهٔ ساخته‌شده در یک مرورگر واقعی (Chromium هدلس، اندازهٔ iPhone،
با همان UA سافاری) باز و اجرا شد: صفحهٔ ورود، ورود با OTP، صفحهٔ خانه، بازگشت
نشست پس از reload سرد، فعال شدن Service Worker و باز شدن اپ در حالت **آفلاین**
— همه با همین بک‌اند و همین حساب انجام شد. تصاویر:

| حالت | تصویر |
| --- | --- |
| ورود | `docs/assets/webapp/login.png` |
| خانه (بعد از ورود با OTP) | `docs/assets/webapp/home.png` |
| آفلاین (از کش Worker) | `docs/assets/webapp/offline.png` |

![ورود](assets/webapp/login.png)
![خانه](assets/webapp/home.png)
![آفلاین](assets/webapp/offline.png)

**نیازمند دستگاه واقعی (هنوز انجام نشده):**

1. نصب روی **iPhone واقعی** (Safari → Add to Home Screen) و باز شدن بدون نوار مرورگر.
2. نوار وضعیت/نوچ/Home indicator در حالت `black-translucent`.
3. دوربین در حالت نصب‌شده (`<input capture>`) و آپلود HEIC.
4. اجازهٔ اعلان با لمس و رسیدن Web Push واقعی روی iOS 16.4+.
5. رفتار کیبورد (بالا آمدن صفحه، دکمهٔ امن) در فرم پویا.
6. بازگشت از درگاه پرداخت در همان مرورگر.
7. iPhone SE/قدیمی برای اندازهٔ متن و اسکرول.

آزمون در شبیه‌ساز/مرورگر دسکتاپ جای این‌ها را نمی‌گیرد و در گزارش تحویل هم همین
طور تفکیک شده است.
