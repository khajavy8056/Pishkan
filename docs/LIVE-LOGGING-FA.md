# راهنمای لاگ‌گیری، آرشیو روزانه و عیب‌یابی (Linux/Ubuntu)

این سند رفتار فعلی سامانهٔ لاگ در نسخهٔ لینوکسی/سرور را توضیح می‌دهد.

## منابع لاگ

سامانه چند منبع لاگ دارد که هرکدام نقش متفاوتی دارند:

- **`system_logs` در دیتابیس**: رخدادهای ساختاریافتهٔ مهم (API، امنیت، پرداخت، بکاپ، پردازش پس‌زمینه، هشدارها و ...). این منبع برای پنل مدیر/مرکز پایش و فیلتر/جست‌وجوی ساختاریافته استفاده می‌شود.
- **آرشیو روزانهٔ JSONL** در مسیر `/var/log/pishkan/api-YYYY-MM-DD.jsonl`: هر رویداد ساختاریافته به‌صورت یک خط JSON (best-effort) هم در فایل روزانه نوشته می‌شود. این منبع برای گزینهٔ ۳ SSH (نمای زنده/آرشیو روزانه) و بررسی بدون وابستگی به DB استفاده می‌شود.
- **journald/systemd** (`pishkan-api`, `nginx`): خروجی استاندارد سرویس‌ها و خط‌های `[trace]` خلاصه‌شده برای رخدادهای مهم.
- **Nginx trace log**: `/var/log/nginx/pishkan.trace.log` (قالب محدود و بدون query/body/raw IP/user-agent/cookie).

این منابع مکمل هم هستند؛ نبود یک ردیف در یک منبع به معنی نبود همان رخداد در همهٔ منابع نیست.

## سطوح اهمیت (Level)

سطوح استاندارد پشتیبانی‌شده:

`TRACE`, `DEBUG`, `INFO`, `NOTICE`, `WARNING`, `ERROR`, `CRITICAL`, `ALERT`, `EMERGENCY`, `SECURITY`

راهنمای رنگ در نمایش ترمینال (گزینهٔ ۳):

- `TRACE`/`DEBUG`: خاکستری
- `INFO`: آبی/فیروزه‌ای
- `NOTICE`: فیروزه‌ای روشن
- `WARNING`: زرد/نارنجی
- `ERROR`: قرمز
- `CRITICAL`/`ALERT`/`EMERGENCY`: قرمز پررنگ/متمایز
- `SECURITY`: بنفش (متمایز)

## فیلدهای مهم هر رویداد

هر رویداد ساختاریافته تا جای ممکن شامل این موارد است:

- زمان (`ts`) با منطقهٔ زمانی مشخص (UTC، `Z`)
- سطح (`level`)
- سرویس/ماژول (`service`, `module`, `category`)
- عملیات (`action`) و نتیجه (`result`: `success` / `failure` / `denied` / `partial`)
- شناسهٔ درخواست (`requestId`) و شناسهٔ همبستگی (`correlationId`)
- مدت اجرا (`durationMs`) در عملیات‌های اندازه‌گیری‌شده
- پیام قابل فهم (`message`) و جزئیات فنی محدود (`details`)
- کد خطا (`errorCode`) و شناسهٔ موجودیت (`entityId`) در صورت وجود

> نکته: داده‌های حساس (رمز، توکن، کلید، کوکی، کد OTP، دادهٔ کارت/درگاه و...) نباید در لاگ ذخیره شوند؛ پیش از ثبت، پاک‌سازی/ماسک انجام می‌شود. با این حال قبل از اشتراک‌گذاری هر لاگ، محتوا را بررسی کنید.

## سیاست نگهداری (۷ روز)

سیاست نگهداری لاگ‌ها **۷ روز** است:

- **DB (`system_logs`)**: رکوردهای قدیمی‌تر از ۷ روز به‌صورت خودکار پاک می‌شوند (همچنین endpoint ادمین برای prune وجود دارد).
- **آرشیو روزانهٔ JSONL**: فایل‌های `api-YYYY-MM-DD.jsonl` قدیمی‌تر از ۷ روز به‌صورت خودکار حذف می‌شوند.
- **logrotate**: برای `/var/log/pishkan/*.log` و `/var/log/pishkan/*.jsonl` پیکربندی rotate با نگهداری ۷ روز نصب می‌شود.
- **journald**: یک drop-in سیستمی برای `MaxRetentionSec=7day` نصب می‌شود و تایمر نگهداری روزانه `journalctl --vacuum-time=7d` را اجرا می‌کند.

هشدار مهم: تنظیم `journald` سیستمی (global) است و روی سرورهای اشتراکی ممکن است روی لاگ سایر سرویس‌ها هم اثر بگذارد. برای سرور اختصاصی تک‌پیشخوان این تنظیم با سیاست ۷ روزه هماهنگ است.

## گزینهٔ ۳ در منوی SSH (Live Logs / Daily Archive)

در پنل SSH، گزینهٔ **۳** وارد زیرمنوی لاگ می‌شود:

### حالت ۱: Live Logs

- ابتدا تاریخچهٔ اخیر (پیش‌فرض ۲ ساعت اخیر، قابل انتخاب) نمایش داده می‌شود.
- سپس رویدادهای جدید به‌صورت زنده دنبال می‌شوند.
- نمایش شامل لاگ ساختاریافتهٔ API و (در صورت وجود) `nginx trace` است.
- فیلترها: سطح، سرویس/دسته، نوع عملیات (`action`)، متن، Request ID، Correlation ID.
- کلیدهای تعاملی در حالت follow: `space`/`p` توقف موقت، `r`/`Enter` ادامه، `q` یا `Ctrl+C` خروج.

معادل CLI:

```bash
sudo pishkan logs live -f -n 60
# یا با فیلتر:
sudo pishkan logs live -f --since-hours 2 --level ERROR,WARNING --service payment --request-id <ID>
```

اگر آرشیو JSONL هنوز ساخته نشده باشد (مثلاً بلافاصله بعد از بروزرسانی)، دستور به‌صورت fallback تاریخچهٔ journald را نشان می‌دهد و سپس دنبال می‌کند.

### حالت ۲: Daily Log Archive

- فهرست آرشیوهای ۷ روز اخیر نمایش داده می‌شود.
- روز انتخاب می‌شود و رویدادهای همان روز به‌ترتیب زمان نمایش داده می‌شوند.
- فیلترها: سطح، سرویس/دسته، نوع عملیات، متن، Request ID، Correlation ID.

معادل CLI:

```bash
sudo pishkan logs list-days
sudo pishkan logs archive --day 2026-12-10
sudo pishkan logs archive --day 2026-12-10 --level ERROR,CRITICAL --search payment --request-id <ID>
```

## دستورات مفید (سرور لینوکسی)

```bash
# سلامت سرویس‌ها
sudo pishkan status
sudo pishkan doctor
sudo pishkan diagnose-site

# لاگ زنده (سازگار با قبل)
sudo pishkan logs live -f -n 60

# آرشیو روزانه
sudo pishkan logs list-days
sudo pishkan logs archive --day YYYY-MM-DD

# نگهداری/پاک‌سازی دستی (همان کاری که تایمر انجام می‌دهد)
sudo pishkan logs maintenance

# وضعیت تایمر نگهداری لاگ
sudo systemctl status pishkan-log-maintenance.timer --no-pager
```

## نصب / فعال‌سازی

در نصب جدید (`scripts/install.sh`) موارد زیر نصب/فعال می‌شوند:

- `deploy/logrotate/pishkan` → `/etc/logrotate.d/pishkan`
- `deploy/journald/pishkan.conf` → `/etc/systemd/journald.conf.d/pishkan.conf`
- `deploy/systemd/pishkan-log-maintenance.{service,timer}` → systemd
- تایمر `pishkan-log-maintenance.timer` فعال می‌شود.

در سرورهای موجود، پس از دریافت نسخهٔ جدید:

```bash
sudo pishkan update
sudo pishkan provision
```

(`provision` / `update` assets نگهداری لاگ را دوباره اعمال می‌کنند.)

## عیب‌یابی

- **لاگ زنده چیزی نشان نمی‌دهد**: بررسی کنید سرویس `pishkan-api` فعال باشد و رویداد جدید تولید شده باشد. مسیر آرشیو `/var/log/pishkan` باید وجود داشته و قابل نوشتن باشد.
- **فایل آرشیو JSONL وجود ندارد**: پس از دیپلوی نسخهٔ جدید، با اولین رویداد ساختاریافته ساخته می‌شود. از fallback journald استفاده کنید.
- **پر شدن دیسک**: تایمر نگهداری، logrotate و vacuum journald باید فعال باشند. وضعیت را با `systemctl status pishkan-log-maintenance.timer` و فضای دیسک (`df -h`) بررسی کنید.
- **خطای DB در لاگ**: رویداد `db.connection.lost` و هشدارهای دیتابیس را در مرکز پایش/لاگ بررسی کنید. خطای نوشتن لاگ نباید باعث قطعی API شود.
- **رد شدن درخواست در API**: `requestId`/`correlationId` را از پاسخ خطا یا لاگ بگیرید و در حالت زنده/آرشیو جست‌وجو کنید.

## محدودیت‌ها

- آرشیو فایل JSONL از پس از دیپلوی این نسخه به‌بعد پر می‌شود؛ تاریخچهٔ قدیمی‌تر همچنان در `system_logs` (تا ۷ روز) و journald (طبق سیاست سیستم) ممکن است موجود باشد.
- Vacuum مربوط به journald در این تنظیمات **سیستمی/سراسری** است.
- نمایش زنده منابع را یکپارچه می‌کند، اما جایگزین کامل تحلیل Cloudflare/WAF/مرورگر/شبکه نیست. اگر درخواست به سرور نرسیده باشد، در لاگ سرور هم دیده نمی‌شود.
- تشخیص علت ریشه‌ای برای همهٔ خطاهای ۵۰۰ قطعی نیست؛ لاگ‌ها شواهد (requestId، مرحله، کد خطا، مسیر امن) را برای پیگیری فراهم می‌کنند.
