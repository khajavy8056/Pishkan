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

## ۰٫۵ دو مسیر انتشار — یکی را انتخاب کنید

| | **الف) Cloudflare Workers** | **ب) زیردامنه روی سرور خودتان (nginx)** |
|---|---|---|
| چه چیزی لازم است | اکانت Cloudflare + توکن API | دسترسی SSH به سرور + گواهی TLS |
| فایل‌ها کجا هستند | روی شبکهٔ Cloudflare | `/var/www/pishkan-app/current` روی سرور خودتان |
| پروکسی `/api` | Worker (هم‌مبدأ) | nginx (هم‌مبدأ) — همان نتیجه برای CORS |
| سقف آپلود | ۱۰۰MB (پلن Free) | سقف خودتان (`client_max_body_size`) |
| گواهی TLS | خودکار | Cloudflare Origin Certificate یا Let's Encrypt |
| انتشار | `wrangler deploy` در CI | `rsync` در CI (قدیم ۴ نسخهٔ آخر می‌مانند) |
| هزینه | پلن Free کافی است | همان سرور فعلی؛ هزینهٔ اضافه ندارد |
| نگهداری | صفر | به‌روزرسانی nginx/سیستم با خودتان |

هر دو مسیر با همان کد و همان بیلد کار می‌کنند؛ تفاوت فقط «چه کسی فایل را سرو
می‌کند» است. مسیر (ب) همان چیزی است که خودتان گفتید: یک زیردامنه در Cloudflare
که به IP سرور وصل شود. بقیهٔ این سند مسیر (الف) را کامل توضیح می‌دهد و بخش
**۱۴** مسیر (ب) را.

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

## ۱۴. مسیر (ب): زیردامنه روی سرور خودتان با nginx

این مسیر به توکن Cloudflare **نیاز ندارد**؛ فقط DNS و SSH.

### ۱۴٫۱ رکورد DNS

در Cloudflare → **DNS → Records → Add record**:

| Type | Name | Content | Proxy status |
|---|---|---|---|
| `A` | `app` | IP سرور شما | **Proxied** (نارنجی) — پیشنهادی |
| `AAAA` | `app` | IPv6 سرور (اگر دارد) | Proxied |

- **Proxied**: ترافیک از Cloudflare می‌گذرد (TLS مجانی، کش، ضدحمله) و nginx باید
  گواهی **Cloudflare Origin Certificate** داشته باشد؛ حالت SSL/TLS = **Full
  (strict)**.
- **DNS only** (ابر خاکستری): Cloudflare فقط DNS است و گواهی را باید خودتان
  (Let's Encrypt) بگیرید. این حالت ساده‌ترین است اگر certbot روی سرور دارید.

هیچ رکورد دیگری لازم نیست؛ `app.example.com` نباید به پنل وب یا چیز دیگری اشاره
کند.

### ۱۴٫۲ آماده‌سازی سرور (یک بار)

```bash
# ۱) کاربر انتشار (بدون دسترسی عمومی shell مطلوب است)
sudo adduser --disabled-password --gecos "" deploy
sudo mkdir -p /var/www/pishkan-app/releases
sudo chown -R deploy:deploy /var/www/pishkan-app
sudo chmod 755 /var/www/pishkan-app

# ۲) کلید SSH برای GitHub (کلید خصوصی را در Secret می‌گذاریم)
sudo -u deploy ssh-keygen -t ed25519 -N "" -f /home/deploy/.ssh/id_deploy
sudo -u deploy bash -c 'cat /home/deploy/.ssh/id_deploy.pub >> /home/deploy/.ssh/authorized_keys'
sudo chmod 600 /home/deploy/.ssh/authorized_keys

# ۳) کلید خصوصی را بردارید و در GitHub بگذارید (و بعد پاک کنید)
sudo cat /home/deploy/.ssh/id_deploy

# ۴) nginx
sudo cp /path/to/repo/apps/web-app/deploy/nginx-app.conf /etc/nginx/sites-available/app.example.com
sudo ln -sf /etc/nginx/sites-available/app.example.com /etc/nginx/sites-enabled/
#   داخل فایل: server_name و مسیر گواهی و پورت API را درست کنید
sudo nginx -t && sudo systemctl reload nginx
```

نکته‌های فایل nginx (`apps/web-app/deploy/nginx-app.conf`):

- `root /var/www/pishkan-app/current;` — سیم‌لینک به نسخهٔ فعال.
- `location ~ ^/(api|uploads|downloads)(/|$)` → `proxy_pass http://127.0.0.1:3000;`
  یعنی **همان API خودتان، هم‌مبدأ با اپ**؛ پس `CORS_ORIGINS` تغییری لازم ندارد.
  اگر API روی پورت/آدرس دیگری است، همین یک خط را عوض کنید.
- `try_files $uri $uri/ /index.html;` → deep link و refresh به اپ می‌رسند.
- `Cache-Control: no-cache` برای `index.html`, `sw.js`, `pishkan-bridge.js`.
- `types { application/wasm wasm; … }` → بدون این، موتور Flutter بالا نمی‌آید.
- `client_max_body_size 40m` → سقف آپلود مدارک؛ با سقف خود API هم‌ترازش کنید.

### ۱۴٫۳ سکرت‌های GitHub (مسیر ب)

| نام | مقدار | الزامی |
|---|---|---|
| `SSH_HOST` | `app.example.com` یا IP سرور | ✅ |
| `SSH_USER` | `deploy` | ✅ |
| `SSH_KEY` | محتوای کلید خصوصی (همان `id_deploy`) | ✅ |
| `SSH_TARGET` | `/var/www/pishkan-app` (پیش‌فرض) | ➖ |
| `SSH_PORT` | اگر ۲۲ نیست | ➖ |

با وجود `SSH_HOST` و `SSH_USER`، مرحلهٔ «Deploy to the office server» در همان
workflow اجرا می‌شود: بیلد را در `releases/<timestamp>/` می‌ریزد، سیم‌لینک
`current` را اتمیک جابه‌جا می‌کند و سه نسخهٔ قبلی را نگه می‌دارد.

### ۱۴٫۴ انتشار و تأیید

- انتشار: merge به `main` (خودکار) یا Actions → «Web app (PWA)» → Run workflow با
  `deploy=true`.
- اگر می‌خواهید دستی بزنید (بدون CI): artifact `pishkan-webapp` را دانلود کنید و
  ```bash
  rsync -az --delete build/web/ deploy@SERVER:/var/www/pishkan-app/releases/$(date -u +%Y%m%dT%H%M%SZ)/
  ssh deploy@SERVER 'ln -sfn /var/www/pishkan-app/releases/<همان پوشه> /var/www/pishkan-app/current'
  ```
- تأیید: همان دستورهای `curl` بخش ۹، منتها روی زیردامنهٔ خودتان.
  ```bash
  curl -I https://app.example.com/
  curl -s -X POST https://app.example.com/api/auth/otp/request \
    -H 'content-type: application/json' -d '{"mobile":"09121234567","kind":"customer"}'
  ```

### ۱۴٫۵ برگشت سریع

```bash
ssh deploy@SERVER 'ls -1dt /var/www/pishkan-app/releases/*'
ssh deploy@SERVER 'ln -sfn /var/www/pishkan-app/releases/<نسخهٔ قبلی> /var/www/pishkan-app/current'
```

### ۱۴٫۶ چه چیزی را در Cloudflare **نکنید**

- قانون **Cache Everything** برای این زیردامنه نگذارید؛ `index.html` و `sw.js`
  باید همیشه تازه باشند (خود nginx هدر درست را می‌دهد).
- اگر Proxied است، در **SSL/TLS → Overview** حالت را روی Full (strict) بگذارید و
  Origin Certificate را در nginx بگذارید؛ حالت Flexible باعث حلقهٔ ریدایرکت
  می‌شود.
- رکورد `app` را به پنل وب یا دامنهٔ API اشاره ندهید؛ اپ باید ریشهٔ زیردامنهٔ
  خودش باشد (scope سرویس‌ورکر و `start_url` روی `/` هستند).
