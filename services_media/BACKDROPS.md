# بک‌دراپ‌های گروه‌های خدمات (۲۷ گروه)

هر گروه یک بک‌دراپ افقی ۱۵۸۴×۶۷۲ در `services_media/backdrops/<group>.png` دارد؛
`tools/sync_service_media.py` آن را برای اپ (`assets/service_art/large/<slug>.webp`)
و وب (`public/images/services/backdrops/<group>.webp`) فشرده و کپی می‌کند.

| گروه | وضعیت |
|---|---|
| banking-services, business-licenses, civil-pension, civil-registry, companies-institutions, consulting, counseling, exams-employment, housing-land, insurance-health, judicial-services, language-institute, pilgrimage, police-services, school-services, subsidy-welfare, tax-services, university-students, vehicle-services | ✅ |
| water-services, electricity-services | ✅ |
| labor-office, gas-services, setad-services, municipal-services, isaar-services, heritage-services | ✅ (ساخته‌شده با `tools/service-art/fallback_art.mjs` از آیکون‌های همان گروه) |
