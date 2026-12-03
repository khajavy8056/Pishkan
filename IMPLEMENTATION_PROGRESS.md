# وضعیت اجرای ممیزی و اصلاح گردش درخواست‌ها

**وضعیت: commit کد `6a559fe33774e9a2e71cfc1d51530a4496d40782` و گزارش‌های نهایی بدون force به شاخهٔ فعلی push شدند؛ آخرین بررسی پس از انتشار، working tree را clean و HEAD محلی/remote را یکسان نشان داد. PR #4 باز و به‌روز است؛ GitHub برای شاخه هیچ check گزارش نکرد.** verification آخر: API 135/135 (۲۰ فایل)، وب 27/27 (۴ فایل)، typecheck، build، contrast، Windows selftest 36/36، PowerShell static/parser 13/13 و `git diff --check` موفق. اجرای اول selftest یک مورد را به‌دلیل LF در چهار فایل `.cmd` رد کرد؛ line ending هر چهار فایل اصلاح و اجرای نهایی 36/36 شد. PowerShell/Windows Defender Firewall و Wi‑Fi واقعی روی Linux اجرا نشده‌اند؛ Zarinpal به HTTP mock محدود است.

## دامنه و معیارهای مأموریت

ممیزی ریشه‌ای چرخهٔ خدمت، درخواست، مدرک و پرداخت (نقدی/رایگان/آنلاین Sandbox)، پیوند ساختاریافتهٔ مدارک به مشتری/خدمت/درخواست، صف رسیدگی به مدارک pending، الزام دلیل رد و سابقهٔ بررسی، وضعیت‌های نیازمند بازبینی، ارجاع و RBAC در API، شمارنده‌های واقعی مدیر، زمان خدمت به دقیقه/ساعت/روز با تفکیک برآورد از مهلت قطعی، و دسترسی امن Windows از LAN. نسخهٔ Linux باید منطق مشترک محصول را حفظ کند. خطای کاربر باید روشن و فنی‌ها log شوند، بدون افشای دادهٔ حساس. DB محلی، رمز و دادهٔ آزمایشی نباید به Git وارد شود.

سناریوهای پذیرش: درخواست نقدی همراه مدرک؛ تأیید/رد مدرک پروفایل و جایگزینی آن؛ رفع نشانگر بازبینی؛ دسترسی مدیر و کارمند مجاز و رد کارمند غیرمجاز؛ مدت‌های ۳۰ دقیقه، ۲ ساعت، ۱ روز و ۴ ساعت؛ و اتصال گوشی در Wi‑Fi محلی. پرداخت نقدی/رایگان نباید به شناسهٔ پرداخت آنلاین وابسته باشد؛ پرداخت نقدی نباید درخواست را کامل کند.

## شاخه و PR — بررسی‌شده در 2026-10-31

- مخزن `khajavy8056/Pishkan`، شاخهٔ ثابت `arena/db057b54-pishkan`.
- نقطهٔ شروع، commit `ff2825802c5c1cee49f2e940f62358440c3e2e7f` بود؛ local branch ابتدا روی آن عقب‌تر بود و پیش از انتشار به سر شاخهٔ remote fast-forward شد.
- commit کد `6a559fe33774e9a2e71cfc1d51530a4496d40782` با `git push origin arena/db057b54-pishkan` (بدون force) منتشر شد؛ remote و PR #4 پس از آن head این commit را نشان دادند. commit مستندسازی `246f790` و ثبت نهایی وضعیت نیز بدون force به همین شاخه push شدند.
- شاخهٔ محلی upstream تنظیم‌شده ندارد، بنابراین مقصد push به‌صورت صریح تعیین شد. `gh pr checks 4` پاسخ داد: `no checks reported on the 'arena/db057b54-pishkan' branch`؛ این مورد به‌معنی check موفق نیست و CI نتیجه‌ای برای گزارش نداشته است.
- PR #4 باز است؛ base شاخهٔ `arena/3ec9e234-pishkan`، عنوان «موتور تصویر و مدارک + بازطراحی رابط + نصب‌کننده و مدیر گرافیکی ویندوز (۱٫۲٫۰)»: <https://github.com/khajavy8056/Pishkan/pull/4>.
- ممیزی فایل‌های staged نهایی شد: فایل DB، `.env` محرمانه یا دادهٔ آزمایشی وجود ندارد؛ تنها فایل شبیه env، `.env.example` بدون رمز است. build artifact و `node_modules` نیز ignored هستند.

## وضعیت مرحله‌ها

| مرحله | وضعیت | جزئیات |
|---|---|---|
| 1. ممیزی شاخه، PR و نقطهٔ توقف | دوباره بررسی شد | روی شاخهٔ ثابت هستیم؛ HEAD و remote tracking روی `ff282580` برابرند، PR #4 باز است و upstream محلی تنظیم نیست؛ push صریح انجام می‌شود. |
| 2. مدل داده و migration | پیاده و در suite کامل SQLite آزموده شد؛ PostgreSQL واقعی اجرا نشده | migration 017 آزموده شد و زنجیرهٔ جایگزینی/سوابق review در API پوشش دارد. |
| 3. API درخواست، پرداخت و مدارک | suite کامل پاس | نقدی/رایگان/آنلاین mock، بررسی/رد با دلیل، جایگزینی، تاریخچه و حفظ تفکیک درخواست/پرداخت پوشش دارند. Zarinpal Sandbox واقعی نیست. |
| 4. صف بررسی، ارجاع و RBAC | suite کامل پاس | scoping درخواست/مدرک، محرومیت بدون `documents.view`، assignment/claim، audit و وضعیت‌ها پوشش دارند. |
| 5. UI، catalog و مدت‌ها | test/typecheck/build پاس | `formatDuration` مشترک؛ دقیقه/ساعت/روز دقیق، فرم‌های مدرک، سابقه و جایگزینی در صفحات آزموده شدند. |
| 6. Windows LAN امن | پیاده‌سازی و آزمون ایستای Linux پاس؛ Windows واقعی باز است | opt-in، loopback fail-closed، firewall محدود به Private/LocalSubnet، Public/Domain block، installer/Manager/uninstaller و مستندات. Firewall/Wi‑Fi فیزیکی اجرا نشده‌اند. |
| 7. اعتبارسنجی نهایی | verification محلی و بازبینی staged/secrets پاس | API 135/135، web 27/27، typecheck، build، contrast، selftest 36/36، parser 13/13 و diff-check پاس؛ DB/secret/artifact ناخواسته stage نشده است. |
| 8. انتشار | انجام شد | commit کد و گزارش نهایی push شدند؛ آخرین بررسی local/remote یکسان و working tree clean بود. PR #4 باز است؛ GitHub check گزارش نکرد. |

## تغییرات مهم انجام‌شده

### درخواست، پرداخت و مدارک

- جداسازی وضعیت درخواست از وضعیت پرداخت برای نقدی/رایگان/آنلاین؛ نقدی فاکتور `issued` با `payment_status=cash_due` دارد و پرداخت آنلاین/شناسهٔ آن برای ثبت درخواست لازم نیست. ثبت وجه نقد مسیر حسابداری جداست و به‌تنهایی درخواست را complete نمی‌کند.
- فایل‌های درخواست با نیازمندی سند (از جمله file-fieldهای فرم snapshot)، مشتری و درخواست پیوند ساختاریافته دارند؛ وضعیت بررسی، رد با دلیل و تاریخچهٔ reviewer نگهداری می‌شود. جایگزینی به نیازمندی ردشده وصل می‌شود و باید همان نیازمندی را پوشش دهد.
- مدرک پروفایل pending قابل استفاده در درخواست نیست تا تأیید شود؛ مدرک ردشده قابل reuse نیست. ثبت جایگزین و تاریخچهٔ بررسی/audit در service ثبت می‌شود.
- مدت تخمینی خدمت از `deadlineAt` عملیاتی جدا شده است؛ `formatDuration` helper مشترک در `apps/web/src/lib/site.tsx` است و صفحهٔ Home از همان export استفاده می‌کند.
- Zarinpal خطاهای شبکه/HTTP/JSON/ساختار/decline/callback mismatch را با metadata محدود log می‌کند؛ payload، merchant، authority، مبلغ و callback URL در log چاپ نمی‌شوند.
- مسیر درخواست نقدی در UI درخواست را ایجاد و به صفحهٔ درخواست می‌برد؛ شروع پرداخت آنلاین مسیر جدا دارد. تست Sandbox افزوده‌شده مسیر API/DB و قواعد callback/verify را می‌سنجد اما پاسخ‌های HTTP درگاه را stub می‌کند.

### RBAC، آمار و UI

- `/api/requests/stats` برای کارکنان `requests.view` می‌خواهد؛ آمار و جمع فاکتور باز با مشتری/مسئول مجاز scope می‌شوند.
- `/api/dashboard/summary` برای staff/admin به `dashboard.view` نیاز دارد و برای مشتری خروجی مشتری‌محور باقی می‌ماند.
- شمارندهٔ دسته فقط خدمت‌های منتشرشده/قابل‌نمایش را می‌شمارد. نشانگر `needsReview` با ویرایش صریح مدیر پاک می‌شود، نه صرفاً مشاهده.
- warning key در ServiceDetail ناشی از fixture قدیمیِ بدون `documents[].key` بود؛ fallback پایدار اضافه شد و خروجی اجرای صفحه پس از اصلاح بدون warning بود.

### Windows LAN و گزارش خطا

- پیش‌فرض loopback باقی است. فعال‌سازی LAN نیازمند opt-in صریح checkbox/console/installer است؛ `.env.windows.local` مقدار `LAN_ACCESS` و `HOST` را نگه می‌دارد.
- Rule فایروال TCP برای همان پورت و Node نصب‌شده، inbound از `LocalSubnet` روی profile `Private` را مجاز و `Public`/`Domain` را block می‌کند. کد profileهای سراسری یا پیکربندی عمومی Firewall را تغییر نمی‌دهد؛ وضعیت ناامن/allow گسترده یا نبود دسترسی باعث رد LAN می‌شود.
- API روی Windows بدون تأیید Firewall از Manager، wildcard را به loopback محدود می‌کند؛ رفتار Linux از تنظیم host مشترک استفاده می‌کند و منطق محصول Windows-specific ندارد.
- Manager آدرس‌های خصوصی IPv4 و وضعیت فایروال را گزارش می‌دهد؛ رخدادهای فنی مدیر در `.data/logs/pishkan-manager.log` می‌روند. حذف rule هنگام opt-out/uninstall تلاش می‌شود؛ اگر حذف ایمن ممکن نباشد، سرور loopback-only می‌ماند.
- تست‌های selftest جدید opt-in خاموش/روشن را با dry-run بررسی می‌کنند و بیرون Windows اجازهٔ اجرای PowerShell Firewall واقعی نمی‌دهند.

## نتایج مرحلهٔ قبلی (پیش از اصلاحات نهایی؛ فقط سابقه، 2026-10-31)

| فرمان/آزمون | نتیجه |
|---|---|
| بررسی Git/PR | شاخهٔ درست، PR #4 باز، upstream و HEAD هم‌تراز (0 ahead/behind). تغییرات هنوز منتشر نشده‌اند. |
| `git diff --check` | ابتدا چهار trailing whitespace در `catalog/{seed.ts,service.ts}` یافت شد؛ پاک شدند. اجرای دوباره موفق و بدون خطا. |
| `npm run test --workspace apps/api -- tests/accounting.test.ts tests/catalog.test.ts tests/requests.test.ts tests/server-bind.test.ts tests/media.test.ts` | موفق: 5 فایل، 64/64 تست. شامل cash/free، مدارک، scope/RBAC، مدت، دسته، callback داخلی Zarinpal و bind. SQLite آزمایشی است و transport Gateway mock. |
| `npm run test --workspace apps/web -- tests/pages.test.tsx` | موفق: 1 فایل، 11/11 تست؛ React key warning پس از اصلاح fixture/fallback دیده نشد. |
| `npm run typecheck` | موفق: TypeScript هر دو workspace، API و web. |
| `node windows/lib/ps-lint.mjs` | موفق: 13/13 فایل Windows سالم و parser در دسترس، شامل اسکریپت Firewall. |
| `npm run test:windows` — اجرای نخست پس از ویرایش | 32/34؛ یک `.ps1` به دلیل از دست‌رفتن BOM پس از edit هشدار داد و تست dry-run جدید stdin را با `--job-stdin` فعال نکرده بود. هر دو علت اصلاح شدند. |
| `node windows/lib/ps-lint.mjs --fix` سپس `npm run test:windows` | موفق: static/parser 13/13 و selftest 34/34. یک مورد واقعی Firewall/Wi‑Fi به‌صراحت skip شد چون سیستم میزبان Linux است. |
| `npm test` (full) | API: 20 فایل، 129/129؛ web: 4 فایل، 24/24. همه پاس شدند. اجرای دوم web پس از اصلاح تست Theme نیز 24/24 و بدون React `act()` warning بود. |
| `npm run build` | موفق: TypeScript API build و Vite production web build (1986 modules، PWA precache 21 entries). |
| `npm run check:contrast` | موفق؛ همهٔ جفت‌های متن/زمینه در تم روشن و تیره از آستانهٔ تعریف‌شده عبور کردند. |
| `npm audit --json` | خروجی غیرصفر: 12 مورد (2 low، 10 moderate؛ 0 high/critical)، در وابستگی‌های توسعه. ابزار fix موجود را با downgrade major برای Capacitor CLI/PWA پیشنهاد می‌کند؛ تغییر خودکار/ناسازگار انجام نشد. |
| `npm audit --omit=dev` | موفق: 0 آسیب‌پذیری در dependencyهای production. |

## محدودیت‌ها و موارد باز

- PostgreSQL واقعی در این محیط نصب/اتصال نشده؛ migration و رفتارها در SQLite آزمایشی آزموده شده‌اند.
- اتصال واقعی Zarinpal Sandbox قابل اثبات نیست: آزمون API از HTTP mock استفاده می‌کند و میزبان Sandbox در دسترس نیست؛ هیچ اعتبارنامه یا callback واقعی استفاده نشده است.
- PowerShell/WinForms/Windows Defender Firewall و اتصال موبایل روی Wi‑Fi باید روی Windows واقعی اجرا شوند. Linux selftest و parser، رفتار فیزیکی فایروال/شبکه را اثبات نمی‌کنند.
- `npm ci` هشدار 12 آسیب‌پذیری dependency (2 low، 10 moderate، بدون high/critical) را نشان داد؛ `npm audit --omit=dev` صفر مورد production گزارش کرد. پیشنهاد fix با downgrade major ناسازگار بود و اعمال نشد.
- بازبینی diff و فهرست staged انجام شد؛ فایل DB، `.env` محرمانه، دادهٔ آزمایشی یا artifact تولیدی وارد commit نشد. تنها `.env.example` (نمونهٔ بدون رمز) در فهرست مشابه دیده می‌شود.
- PR #4 پس از push باز است؛ `gh pr checks 4` اعلام کرد branch هیچ check گزارش‌شده‌ای ندارد. این را نتیجهٔ موفق CI محسوب نمی‌کنیم.

## وضعیت انتشار نهایی

- commit کد و مستندسازی به `arena/db057b54-pishkan` push شدند و آخرین بررسی، working tree تمیز و hash local/remote برابر را تأیید کرد.
- PR #4 همچنان باز است؛ GitHub هیچ check گزارش‌شده‌ای برای شاخه نشان نداد.
- در گزارش نهایی محدودیت PostgreSQL، Gateway mock و Windows واقعی صریح است؛ Sandbox/Firewall/Wi‑Fi واقعی ادعا نمی‌شود.

## اصلاحات نهایی و verification (2026-10-31)

### یافته‌ها و اصلاحات تأییدشده

- بدون `documents.view` پاسخ `GET /requests/:id` دیگر فهرست مدرک، رخدادهای مدرک یا file IDهای فیلدهای `file` فرم را برنمی‌گرداند. مسیرهای آرشیو/دانلود/بررسی نیز permission و مسئولیت پرونده را در API کنترل می‌کنند؛ بررسی نیازمند `documents.view` و `documents.approve` است.
- مدرک pending در صف رسیدگی قرار می‌گیرد؛ رد نیازمند دلیل است و `document_reviews` تاریخچهٔ reviewer/تصمیم/دلیل را نگه می‌دارد. حذف مدرک بررسی‌شده یا داخل زنجیرهٔ جایگزینی ممنوع است؛ یکتایی replacement در migration enforce می‌شود.
- تحویل نتیجهٔ کارکنان برای بازبینی مدیریت خصوصی می‌ماند؛ رد با دلیل، status/event و audit ثبت می‌شود. نسخهٔ جدید به برگ ردشده پیوند می‌خورد؛ تکمیل فقط مدارک فعالِ آخرین نسخه را می‌سنجد.
- درخواست، پرداخت نقدی/رایگان/آنلاین مستقل‌اند؛ نقدی به شناسهٔ درگاه نیاز ندارد و وصول نقدی درخواست را خودکار complete نمی‌کند. callback زرین‌پال فقط HTTPS عمومی را می‌پذیرد.
- بازبینی مسیر پذیرش پیشنهاد اختصاصی نشان داد فاکتور پیش‌صدور تا پس از پاسخ `createRequest` به درخواست پیوند می‌خورد؛ این پیوند به تراکنش ساخت درخواست منتقل شد، برای آن رویداد تاریخچه ثبت شد و پاسخ اولیه اکنون فاکتور را برمی‌گرداند. آزمون regression پیوند و وضعیت `cash_due` اضافه شد. ورودی اعتبار پیشنهاد (ساعت) در UI هم اکنون در API اعمال می‌شود.
- درخواست `documents.view`/scope دارد؛ manual assignment، auto-assignment، claim، status و deadline رویداد/audit دارند. لغو مسئولیت در وضعیت `assigned` پرونده را به `new` برمی‌گرداند تا از صف خارج نشود.
- URL callback دامنه‌های `example.com` و زیر‌دامنه‌ها، `.example`/`.onion`/`.arpa` و دیگر نام‌های محلی را رد می‌کند؛ IPv4 و IPv6 رزروشده، mapped، `2001::/23` و `3fff::/20` نیز رد می‌شوند.
- API error logger دیگر query کامل callback یا شیء خطای خام را نمی‌نویسد. تشخیص‌ها credential، URL اتصال، token، شماره/شناسه/نام و مسیر home را پالایش می‌کند؛ Manager هنگام نمایش logهای قدیمی نیز redaction می‌کند. مقدار username از پیام ایجاد حساب حذف شده است.
- LAN در Windows پیش‌فرض خاموش/loopback است؛ Manager قبل از bind wildcard، rule را بررسی/ایجاد می‌کند. Allow محدود به TCP/پورت همان نصب/Node/Private/LocalSubnet و Public/Domain صریحاً Block است. اگر شرط Firewall برقرار نباشد API loopback می‌ماند. `APP_URL` محلی Windows برای ساخت لینک مصرف نمی‌شود؛ SPA درخواست‌های relative و cookie host-only با `SameSite=Lax` به‌کار می‌برد.
- `formatDuration` helper مشترک `apps/web/src/lib/site.tsx` است؛ دقیقه/ساعت/روز دقیق هم در صفحات و هم در پیشنهاد/متن دستیار پشتیبانی می‌شوند. برآورد از deadline عملیاتی جداست.

### نتایج آخرین اجرا

| فرمان/آزمون | نتیجه |
|---|---|
| `npm run typecheck` | موفق؛ API و web. |
| `npm test` | موفق؛ API: 20 فایل، 135/135؛ web: 4 فایل، 27/27. شامل migration 017، cash/free، مدارک و جایگزینی، RBAC، audit assignment، مدت دقیق و callback mock. |
| `npm run build` | موفق؛ API TypeScript و Vite production build، 1986 ماژول، PWA precache 21 entry. |
| `npm run check:contrast` | موفق؛ جفت‌های رنگ تم روشن/تیره از آستانه گذشتند. |
| `npm run test:windows` | موفق: 36/36؛ پس از اصلاح CRLF در چهار launcher از آزمون اول. آزمون واقعی Firewall/Wi‑Fi صریحاً skip شد چون میزبان Linux است. |
| `node windows/lib/ps-lint.mjs` | موفق: 13/13 فایل و parser PowerShell. |
| `git diff --check` | موفق؛ بدون whitespace error، در diff و index. |
| `npm audit --omit=dev` | موفق؛ صفر آسیب‌پذیری در dependencyهای production. `npm ci` نیز 12 مورد low/moderate در dependencyهای توسعه نشان داد؛ پیشنهاد downgrade-major اعمال نشد. |
| جست‌وجوی APP_URL در کد | APP_URL محلی Windows فقط در env/config و endpoint اطلاعات سیستم است؛ رابط از URLهای relative استفاده می‌کند و لینک absolute محلی بر اساس آن ساخته نمی‌شود. |

در اجراهای میانی، selftest ابتدا نبود BOM در فایل تازهٔ PowerShell را یافت و یک assertion آزمایشی به پاسخ اشتباه تکیه داشت؛ BOM و fixture اصلاح شدند. یک آزمون پالایش لاگ نیز پس از افزودن پوشش نام کاربری با ترتیب placeholderها ناسازگار شد؛ پالایش و assertion اصلاح و در suite نهایی تأیید شد. نتایج بالا آخرین اجراها هستند.

### مواردی که در این محیط اجرا نشدند

- PostgreSQL واقعی و migration روی یک instance عملیاتی: اجرا نشده.
- Zarinpal Sandbox واقعی: اجرا نشده؛ test transport HTTP mock است و secret/callback واقعی استفاده نشده.
- Windows PowerShell/WinForms و Windows Defender Firewall واقعی، و اتصال موبایل روی Wi‑Fi: اجرا نشده؛ میزبان Linux است.

### تأیید نهایی انتشار

commit کد `6a559fe` و commit مستندسازی `246f790` به شاخهٔ فعلی push شدند. آخرین بررسی پس از انتشار: شاخهٔ local برابر remote، working tree clean، PR #4 باز؛ برای branch هیچ GitHub check گزارش نشده است. در Linux آزمون واقعی PostgreSQL، Zarinpal Sandbox، Windows Firewall/WinForms و Wi‑Fi اجرا نشده‌اند.

## صفحهٔ تعمیرات سمت سرور با کد عبور مدیر (2026-11-30)

- `apps/web/public/maintenance.html`: صفحهٔ «سیستم در حال به‌روزرسانی است؛ به‌زودی برمی‌گردیم» با تم پیشخوان پیشکان (پس‌زمینهٔ نیوی تیره، نشان چرخان SVG، دکمهٔ طلایی/آبی)، کاملاً استاتیک، بدون وابستگی به JS روی کلاینت برای نمایش؛ فرم کد در پایین صفحه کوکی `pishkan_maintenance_bypass` را می‌سازد و صفحه را reload می‌کند.
- `deploy/nginx/pishkan.conf`: بلوک `location = /maintenance.html` (داخلی، فقط از طریق `error_page`) اضافه شد؛ includeهای `pishkan-maintenance.conf` به `location /`, `/assets/`, `= /sw.js` و `= /manifest.webmanifest` افزوده شد. مسیرهای API، `/api/health` و ACME deliberately بدون gate ماندند؛ `error_page 503` داخل snippet (در محدودهٔ location) قرار گرفت تا 503های واقعی API به صفحه بازنویسی نشود.
- `scripts/pishkan maintenance [on [CODE]|off|status]`: روشن/خاموش/وضعیت. بدون CODE یک کد ۶ رقمی تصادفی ساخته و یک‌بار نمایش داده می‌شود؛ `nginx -t` قبل از reload و بازگردانی خودکار snippet قبلی در صورت خطا؛ هشدار روشن اگر wiring نسخهٔ جاری نصب نشده باشد؛ در زمان روشن‌بودن، بررسی‌های «صفحه بارگذاری می‌شود» به انتظارِ 503 پاسخ holding page تغییر می‌کنند (cmd_doctor و تأیید نهایی provision).
- **به‌روزرسانی ۱٫۰٫۱۲۲۱:** شمارش معکوس تعمیرات حالا قرارداد بازشدن گیت است: برای هر arm دستی/آپدیت timer جدا با deadline token زمان‌بندی می‌شود؛ re-arm، timer قدیمی را بی‌اثر می‌کند و `off` همهٔ timerهای معلق را no-op می‌کند. پس از موفقیت update، deadline به پایان آپدیت +۱۰ دقیقه بازتنظیم می‌شود؛ در شکست، deadline اولیه حفظ می‌شود. در صفر شدن شمارش، صفحهٔ نگهداری `/maintenance-mode` را هر ۲ ثانیه بررسی کرده و پس از بازشدن گیت reload می‌شود. این تغییر نیازمند نصب release جدید سرور است؛ آزمون واقعی روی nginx/root سرور هنوز انجام نشده است.
- **به‌روزرسانی ۱٫۰٫۱۲۲۲:** auto-off قبل از بازکردن، `pishkan doctor` را به‌عنوان preflight اجرا می‌کند؛ خطای مسدودکننده ⇒ تمدید ۶۰ دقیقه و اجرای دوباره در صفر بعدی. `doctor` نام‌های www/alias را هم بررسی می‌کند. notification gate مجوز مرورگر را از push subscription تفکیک می‌کند. app shell/panelها min-width:0 گرفته‌اند. سرویس ایمیل Roundcube + MariaDB و Nginx TLS webmail (`mail.<domain>`) به mail compose/CLI افزوده شده؛ فعلاً نیازمند provisioning واقعی DNS/گواهی/Docker روی VPS است.
- `scripts/pishkan-panel` دکمهٔ ۱۶ «Site Maintenance Mode» (زیرمنوی روشن/خاموش/وضعیت) افزوده شد؛ شماره‌گذاری منو به `[0-16]` به‌روز شد.
- `scripts/install.sh` و `pishkan provision`: snippet بی‌اثر فقط در صورت نبودن نصب می‌شود تا به‌روزرسانی، gateی که مدیر روشن کرده را خاموش نکند؛ صفحهٔ maintenance.html با build وب به `dist/` کپی می‌شود.
- تأیید محلی: syntax هر سه اسکریپت (`bash -n`)، رندر snippet روشن (کد نمونه 123456)، تست ۱۲ حالت regex کوکی، تراز آکولادهای config رندر‌شده، عدم وجود placeholder جامانده، well-formed بودن maintenance.html و `node --check` اسکریپت درون آن. اجرای واقعی nginx/provision روی سرور هنوز انجام نشده است.
