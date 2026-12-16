# پیشرفت تصاویر خدمت‌ها — کاتالوگ ۲۸۴ خدمتی / ۲۴ دسته‌ای

- آیکون خدمت: **۲۸۴ از ۲۸۴ ✅ تمام شد** (`services_media/icons/*.png`؛ ۹۱ آیکون تازهٔ Book3 + ۱۹۳ آیکون قبلی)
- بک‌دراپ (۲۷ گروه): **۲۷ از ۲۷ ✅ تمام شد** (`services_media/backdrops/<group>.png`، ۱۵۸۴×۶۷۲)
- هنر دستهٔ اپ اندروید (۲۴ دسته، `apps/mobile/assets/category_art/<slug>.webp`، ۶۴۰×۴۸۰): **۲۴ از ۲۴ ✅ تمام شد**

## روش تولید

- آیکون‌ها: برگهٔ ۴×۲ (۸ آیکون در هر تولید)، برش با مختصات ثابت. **توجه:** هر برگه همیشه ۴×۲ نیست؛
  `sheet12.png` یک برگهٔ ۳×۲ بود (۶ آیکون) و اگر با شبکهٔ ۴×۲ برش داده شود ۶ آیکون الکتریسیته
  نصفه و جابه‌جا می‌شوند. پیش از برش، تعداد خانه‌های برگه را از تصویر بشمارید
  (`sheet09.png` هم ۳×۲ با خانه‌های ۴۲۱px است).
- تک‌شیء سفالی روی دیسک آبی براق، پس‌زمینهٔ آبی پاستلی، بدون متن. پرامپت‌ها در `TEMPLATE.md`.
- بک‌دراپ: ۱۵۸۴×۶۷۲ (۱۶:۹) → `sync_service_media.py` خودش برای اپ و وب فشرده می‌سازد.
- هنر دسته: ۴:۳ (خروجی مدل ۱۰۲۴×۷۶۸ → برش/تغییر اندازه به ۶۴۰×۴۸۰ webp).
- ۱۵ تصویر آخر (۶ بک‌دراپ: labor-office، gas-services، setad-services، municipal-services،
  isaar-services، heritage-services و ۹ هنر دسته: همان‌ها + water-services، electricity-services،
  certificates) با `generate_image` تولید شدند (کلای سفالی هم‌سبک بقیه) و جای نسخهٔ موقت
  `tools/service-art/fallback_art.mjs` را گرفتند. آن اسکریپت هنوز برای مواقعی که تولید تصویر
  در دسترس نیست باقی است؛ اگر بعداً تصویر بهتری تولید شد، فایل را جای همین فایل بگذارید.
- پس از هر تصویر: `cp` به `services_media/backdrops/` یا `apps/mobile/assets/category_art/` و سپس
  `python3 tools/sync_service_media.py` و در پایان `python3 tools/sync_service_media.py --check`.

## بازبینی کیفیت و مفهوم (دور دوم)
- همهٔ ۲۸۴ آیکون، ۲۷ بک‌دراپ و ۲۴ تصویر دسته یک‌به‌یک بازبینی شدند.
- **۲۳ آیکون** که حاشیه‌شان تکه‌ای از آیکون همسایه یا نوار سفید بین‌خانه‌ای برگه را داشت پاک‌سازی شد (پرکردن نرم پس‌زمینه): `applied-science-registration`، `dilapidated-fabric-loan`، `gas-bill-records`، `gas-reading-settlement`، `heritage-license-amendment`، `heritage-license-renewal`، `kardani-technical-registration`، `marriage-loan-cancellation`، `masters-exam-registration`، `masters-major-selection`، `rural-land-allocation`، `wastewater-connection-registration`، `water-address-correction`، `water-connection-collection`، `water-leak-report`، `water-meter-reading`، `water-meter-replacement`، `water-meter-splitting`، `water-mobile-registration`؛ به‌همراه `konkur-major-selection` (نوار باریک سمت راست و خط سفید x≈310)، `army-officer-university`، `azad-konkur-major-selection` و `farhangian-major-selection` (خط سفید عمودی لبهٔ راست).
- **۲۱ آیکون** از نو با `generate_image` ساخته شد (برگه‌های ۴×۲ با کاشی‌های تکراری؛ فقط کاشی‌های لازم برش خورد و به ۳۸۴×۳۸۴ رسید):
  - برچیده‌شده با برش اشتباه (دو نیم‌آیکون): `housing-purchase-loan`، `water-bill-payment`، `water-debt-settlement`، `water-meter-test`، `water-records-inquiry`، `gas-payment-list`، `heritage-license-changes`
  - مفهوم نامرتبط/عمومی: `logo-natural` (نشان + شخص)، `logo-legal` (نشان + ساختمان)، `civil-pensioner-payslip` (فیش + ذره‌بین + ماشین‌حساب)، `smart-national-card-registration` (کارت ملی با چیپ)، `civil-pensioner-supplementary-insurance` (کارت بیمه + سپر)، `university-course-selection` (کتاب + کلاه + دانشگاه)، `sana-password-recovery` (مانیتور + قفل + کلید)، `arbaeen-currency` (گذرنامه + هلال + اسکناس)، `consult-education` (حباب گفت‌وگو + کتاب + کلاه)، `farhangian-konkur-registration` (کتاب باز + کلاه + مدرسه)، `exam-entry-card` (کارت ورود + مداد)، `gov-employment-exam` (کلیپ‌بورد + ساختمان دولتی)، `case-status-notification` (موبایل + زنگ)، `azad-associate-continuous` (لپ‌تاپ + کلاه + تیک)
- بک‌دراپ‌ها و تصویر دسته‌ها بدون مشکل مفهومی و به‌اندازهٔ کافی واضح بودند؛ بازتولید نشدند.
