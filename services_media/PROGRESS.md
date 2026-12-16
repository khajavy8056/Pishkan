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
