# انتشار اپ وب روی Cloudflare — قدم به قدم

این سند فقط «چه کاری، کجا، به چه ترتیبی» است. هیچ سکرتی داخل آن نیست و نباید
باشد. با این ترتیب، بعد از merge همان workflow موجود اپ را روی زیردامنه منتشر
می‌کند و لازم نیست هیچ دستوری روی لپ‌تاپ خودتان بزنید.

## ۰. نقشهٔ کلی

```
مشتری ──► https://app.example.com            (Cloudflare Worker + فایل‌های استاتیک)
              │
              ├─ /            → اپ Flutter (همان اپ اندروید)
              ├─ /install/    → صفحهٔ راهنمای نصب (لینکی که کنار دانلود APK می‌گذارید)
              └─ /api, /uploads, /downloads → پروکسی به سرور فعلی شما
                                              https://example.com  (همان API و همان دیتابیس)
```

- اپ در **همان مبدأ** با API اجرا می‌شود؛ نه CORS جدید لازم است، نه دیتابیس دوم.
- فقط یک متغیر در سرور API لازم است: `CORS_ORIGINS` (قدم ۷).
- Android/`apps/web`/`apps/mobile` دست نمی‌خورند.

## ۱. پیش‌نیازهایی که *قبل* از هر کاری باید آماده کنید

| # | چیز | چرا لازم است | آماده؟ |
|---|---|---|---|
| ۱ | دسترسی DNS دامنه (پنل ثبت‌کننده) | تغییر نیم‌سرورها به Cloudflare | ☐ |
| ۲ | اکانت Cloudflare (پلن **Free** کافی است) | میزبان Worker و گواهی TLS | ☐ |
| ۳ | دسترسی Admin به ریپوی GitHub | گذاشتن سکرت‌ها و اجرای workflow | ☐ |
| ۴ | دسترسی به سرور API (برای ویرایش `.env`) | افزودن `CORS_ORIGINS` | ☐ |
| ۵ | انتخاب زیردامنه | مثلاً `app.takpishkhan.com` | ☐ |
| ۶ | سرور API از اینترنت با **HTTPS** در دسترس باشد | Worker درخواست‌ها را به آن می‌فرستد | ☐ |
| ۷ | تصمیم دربارهٔ حجم فایل مشتری | سقف بدنهٔ درخواست در Worker (پلن Free: ۱۰۰MB) | ☐ |

اگر دامنه از قبل روی Cloudflare است، مرحلهٔ ۲ را رد کنید.

## ۲. دامنه را به Cloudflare بیاورید

1. داشبورد Cloudflare → **Add a site** → دامنه را وارد کنید → پلن **Free**.
2. Cloudflare رکوردهای فعلی را می‌خواند؛ مطمئن شوید رکورد `A`/`CNAME` سایت فعلی
   و رکوردهای ایمیل (MX/TXT) درست منتقل شده‌اند.
3. Cloudflare دو نیم‌سرور می‌دهد (`xxx.ns.cloudflare.com`). در پنل ثبت‌کننده
   دامنه، نیم‌سرورها را به همان دو تغییر دهید.
4. منتظر وضعیت **Active** بمانید (چند دقیقه تا ۲۴ ساعت).
5. بعد از Active:
   - **SSL/TLS → Overview** = **Full (strict)**
   - **SSL/TLS → Edge Certificates → Always Use HTTPS** = ON
   - **Speed → Brotli** = ON (اختیاری)

> اگر دامنه از قبل روی Cloudflare است: فقط مطمئن شوید Zone در **همان اکانتی**
> است که Worker را می‌سازید. `custom_domain` بدون این شرط کار نمی‌کند.

## ۳. توکن API بسازید (دقیقاً همین مجوزها)

**My Profile → API Tokens → Create Token → Create Custom Token**

| نوع | مورد | سطح |
|---|---|---|
| Account | Workers Scripts | **Edit** |
| Account | Account Settings | **Read** |
| Zone | Workers Routes | **Edit** |
| Zone | Zone | **Read** |

- **Account Resources**: Include → حساب خودتان
- **Zone Resources**: Include → دامنهٔ خودتان
- **TTL**: بدون انقضا (یا طبق سیاست امنیتی دفتر)
- توکن فقط **یک بار** نمایش داده می‌شود؛ همان لحظه در GitHub Secrets بگذارید.

> بدون `Zone: Read` ساخت Custom Domain خطای مجوز می‌دهد؛ بدون
> `Workers Routes: Edit` اتصال زیردامنه شکست می‌خورد.

## ۴. Account ID

**Workers & Pages → Overview** → در ستون کنار نام حساب، `Account ID` (یا از
آدرس داشبورد بعد از `/accounts/`).

## ۵. سکرت‌ها در GitHub

**Settings → Secrets and variables → Actions → New repository secret**

| نام | مقدار |
|---|---|
| `CLOUDFLARE_API_TOKEN` | توکن قدم ۳ |
| `CLOUDFLARE_ACCOUNT_ID` | شناسهٔ قدم ۴ |

- مرحلهٔ Deploy فقط وقتی این دو موجودند اجرا می‌شود؛ نبودشان بیلد/تست را خراب
  نمی‌کند.
- سکرت را در چت، کد، لاگ یا آدرس نگذارید. لاگ workflow فقط نامش را نشان می‌دهد،
  نه مقدارش.

## ۶. تنظیم فایل Worker

`apps/web-app/wrangler.jsonc` — چهار جای این فایل را چک کنید:

```jsonc
{
  "name": "pishkan-app",                       // ۱) یکتا در اکانت شما
  "main": "worker/index.js",
  "assets": {
    "directory": "./build/web",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*", "/uploads/*", "/downloads/*"]
  },
  // ۲) زیردامنه — این خط را از حالت توضیح خارج کنید و دامنهٔ خودتان را بگذارید
  "routes": [{ "pattern": "app.example.com", "custom_domain": true }],
  "vars": {
    "API_ORIGIN": "https://example.com",       // ۳) آدرس واقعی API
    "ALLOW_ORIGIN_REWRITE": "false"            // ۴) تا وقتی CORS_ORIGINS را می‌توانید ویرایش کنید false
  },
  "observability": { "enabled": true }
}
```

- `custom_domain: true` ⇒ Cloudflare خودش رکورد DNS و گواهی را می‌سازد
  (نیاز به Zone در همان اکانت).
- اگر DNS دستی می‌خواهید: رکورد `CNAME app → pishkan-app.<account>.workers.dev`
  با **Proxy = Proxied (نارنجی)** بسازید و به‌جای خط بالا از
  `{ "pattern": "app.example.com/*", "zone_name": "example.com" }` استفاده کنید؛
  در این حالت گواهی را هم خودتان باید صادر کنید.
- تا وقتی `routes` را باز نکرده‌اید، اپ روی
  `https://pishkan-app.<account>.workers.dev` بالا می‌آید و همان هم برای تست کافی است.

## ۷. سرور API را برای زیردامنه آماده کنید

1. در `.env` سرور (همان فایلی که API می‌خواند):
   ```dotenv
   CORS_ORIGINS=https://takpishkhan.com,https://app.takpishkhan.com
   ```
   سپس سرویس API را ری‌استارت کنید.
2. اگر پشت nginx است: هدرهای `X-Forwarded-Proto` و `X-Forwarded-Host` را پاس
   بدهید تا لینک‌های بازگشتی درست ساخته شوند.
3. اگر nginx روی allowlist IP است، IPهای Cloudflare باید مجاز باشند (یا مسیر
   `/api` از allowlist خارج شود).
4. **حجم آپلود**: درخواست‌های آپلود مدارک از Worker عبور می‌کنند؛ سقف بدنهٔ
   درخواست در پلن Free برابر ۱۰۰MB است. اگر مشتری فایل بزرگ‌تر می‌فرستد، یا پلن
   را بالا ببرید یا آپلود را روی یک زیردامنهٔ **Proxied به سرور خودتان** (بدون
   Worker) بگذارید.

> اگر ویرایش `.env` سرور ممکن نیست: `ALLOW_ORIGIN_REWRITE` را در `vars` روی
> `"true"` بگذارید. Worker درخواست را «از مبدأ خود API» معرفی می‌کند. این فقط
> چون Worker در اختیار خود دفتر است قابل قبول است؛ برای دامنه‌ای که کنترلش را
> ندارید هرگز روشن نکنید.

## ۸. انتشار

| روش | چطور | چه وقت |
|---|---|---|
| **A (پیشنهادی)** | merge به `main` | هر انتشار، خودکار |
| **B** | Actions → «Web app (PWA)» → Run workflow → `deploy=true` | تست بدون merge |
| **C** | محلی: `cd apps/web-app && flutter build web --release --no-web-resources-cdn --dart-define=APP_ENV=production --dart-define=API_BASE_URL=auto && npx wrangler deploy` | دیباگ |

روش C نیاز به `npx wrangler login` روی سیستم خودتان دارد؛ روش‌های A و B هیچ
نصب محلی لازم ندارند.

> `API_BASE_URL=auto` یعنی اپ آدرس API را از همان دامنه‌ای که باز شده می‌گیرد.
> این مقدار را عوض نکنید؛ وگرنه اپ به‌جای پروکسی، مستقیم به سرور شما (و با
> CORS) وصل می‌شود.

## ۹. تأیید بعد از انتشار

```bash
# ۱) اپ و صفحهٔ نصب
curl -I  https://app.example.com/                        # 200 + text/html
curl -s  https://app.example.com/manifest.webmanifest | head -c 160
curl -I  https://app.example.com/install/                # 200
curl -s  -o /dev/null -w '%{http_code}\n' https://app.example.com/sw.js
curl -s  -o /dev/null -w '%{http_code}\n' https://app.example.com/main.dart.js

# ۲) پروکسی API (باید همان پاسخ سرور را بدهد، نه خطای Cloudflare)
curl -s -X POST https://app.example.com/api/auth/otp/request \
  -H 'content-type: application/json' \
  -d '{"mobile":"09121234567","kind":"customer"}'
```

انتظار: پاسخ JSON با `ok` (یا خطای فارسی خود API مثل «تعداد درخواست کد زیاد
است»)، **نه** HTML، نه ۱۰۱۶، نه «درخواست از مبدأ نامعتبر».

مرورگر:

- [ ] `/` اپ را باز می‌کند؛ در تب، نوار مرورگر هست (طبیعی است).
- [ ] `Add to Home Screen` → از آیکن باز می‌شود، **بدون** نوار مرورگر.
- [ ] `/install/` روی آیفون چهار قدم را نشان می‌دهد؛ داخل اینستاگرام «کپی لینک».
- [ ] ورود با OTP انجام می‌شود و بعد از reload سرد هم نشست می‌ماند.
- [ ] دکمهٔ اعلان با لمس، اجازه می‌گیرد (iOS ۱۶.۴+ و فقط در حالت نصب‌شده).

لاگ Worker (اختیاری، برای دیباگ):

```bash
cd apps/web-app && npx wrangler tail --name pishkan-app
```

## ۱۰. عیب‌یابی

| نشانه | علت رایج | کار |
|---|---|---|
| صفحهٔ «Error 1016 / Origin DNS error» | `API_ORIGIN` غلط یا قابل resolve نیست | مقدار `vars.API_ORIGIN` را درست کنید و دوباره deploy |
| «Error 1101 – Worker threw» | خطای کد Worker | `npx wrangler tail` و لاگ را ببینید |
| «Error 522» | سرور API پاسخ نمی‌دهد (فایروال/خاموش) | سرور و allowlist IP را چک کنید |
| «درخواست از مبدأ نامعتبر» از خود API | `CORS_ORIGINS` به‌روز نشده / ری‌استارت نشده | قدم ۷ |
| بعد از deploy همان نسخهٔ قبلی را می‌بینم | کش `index.html`/`main.dart.js` | یک بار reload؛ Worker کش پوسته را `no-cache` می‌دهد |
| اعلان نمی‌رسد | iOS < 16.4 یا نصب‌نشده، یا VAPID در سرور تنظیم نشده | `GET /api/push/public-key` را ببینید |
| «افزودن به صفحهٔ اصلی» پیدا نمی‌شود | داخل مرورگر درون‌برنامه‌ای (اینستاگرام/تلگرام) | لینک را در Safari باز کنید (`/install/` همین را می‌گوید) |
| 429 یا «بدنهٔ درخواست بزرگ است» | حجم فایل بالای سقف Worker | قدم ۷ بند ۴ |

## ۱۱. بازگشت به نسخهٔ قبل

```bash
cd apps/web-app
npx wrangler deployments list --name pishkan-app
npx wrangler rollback --name pishkan-app        # آخرین نسخهٔ فعال قبلی
```

یا در GitHub: تب Actions → یک اجرای موفق قبلی → دوباره «Re-run jobs» (با
`deploy` روشن). فایل‌های استاتیک هم با همان بیلد قبلی برمی‌گردند.

## ۱۲. هزینه و محدودیت‌های پلن Free

| مورد | پلن Free |
|---|---|
| درخواست Worker | ۱۰۰٬۰۰۰ در روز |
| حجم بدنهٔ درخواست | ۱۰۰MB |
| دامنهٔ اختصاصی + گواهی | رایگان |
| فایل‌های استاتیک | رایگان (نامحدود در عمل) |
| لاگ (`wrangler tail`) | رایگان، فقط زنده |

برای چند هزار مشتری در روز، پلن Free کافی است.

## ۱۳. چک‌لیست نهایی قبل از merge

- [ ] دامنه روی Cloudflare و Active است (یا تصمیم گرفته‌اید فعلاً روی `workers.dev` بمانید).
- [ ] `CLOUDFLARE_API_TOKEN` و `CLOUDFLARE_ACCOUNT_ID` در GitHub Secrets هست.
- [ ] `wrangler.jsonc` → `name`, `API_ORIGIN`, `routes` نهایی شده.
- [ ] `CORS_ORIGINS` سرور شامل زیردامنه است و API ری‌استارت شده.
- [ ] `flutter test` و بیلد CI روی شاخه سبز است.
- [ ] لینک `/install/` در بخش دانلود سایت گذاشته شده (اختیاری: با `?apk=…`).
