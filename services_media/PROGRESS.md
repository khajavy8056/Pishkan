# پیشرفت تصاویر خدمت‌ها — کاتالوگ ۲۸۴ خدمتی / ۲۴ دسته‌ای

- آیکون خدمت: **۲۸۴ از ۲۸۴ ✅ تمام شد** (`services_media/icons/*.png`؛ ۹۱ آیکون تازهٔ Book3 + ۱۹۳ آیکون قبلی)
- بک‌دراپ (۲۷ گروه): **۲۱ از ۲۷ ✅** — ۶ گروه باقی‌مانده:
  `labor-office`، `gas-services`، `setad-services`، `municipal-services`، `isaar-services`، `heritage-services`
- هنر دستهٔ اپ اندروید (۲۴ دسته، `apps/mobile/assets/category_art/<slug>.webp`، ۶۴۰×۴۸۰): **۱۵ از ۲۴ ✅** — ۹ دستهٔ باقی‌مانده:
  `labor-office`، `water-services`، `gas-services`، `electricity-services`، `setad-services`،
  `municipal-services`، `isaar-services`، `heritage-services`، `certificates`

## روش تولید

- آیکون‌ها: برگهٔ ۴×۲ (۸ آیکون در هر تولید)، برش با `convert -crop 352x352+{(c-1)*352}+{(r-1)*384+16}`
  (اسکریپت `tools/crop_icon_sheet.py` روی برگه‌های ۱۴۰۸×۷۶۸ درست تشخیص نمی‌دهد — استفاده نشود).
- تک‌شیء سفالی روی دیسک آبی براق، پس‌زمینهٔ آبی پاستلی، بدون متن. پرامپت‌ها در `TEMPLATE.md`.
- بک‌دراپ: ۱۵۸۴×۶۷۲ (۱۶:۹) → `sync_service_media.py` خودش برای اپ و وب فشرده می‌سازد.
- هنر دسته: ۴:۳ (خروجی مدل ۱۰۲۴×۷۶۸ → برش/تغییر اندازه به ۶۴۰×۴۸۰ webp).
- **سقف تولید تصویر در هر نوبت ۱۰ عدد است** و به نوبت بعد منتقل نمی‌شود؛ نوبتی که تصویر لازم دارد باید بلافاصله با
  `generate_image` شروع شود. ۱۵ تصویر باقی‌مانده = ۲ نوبت دیگر.
- پس از تولید هر تصویر: `cp` به `services_media/backdrops/` یا `apps/mobile/assets/category_art/` و سپس
  `python3 tools/sync_service_media.py` و در پایان `python3 tools/sync_service_media.py --check`.
