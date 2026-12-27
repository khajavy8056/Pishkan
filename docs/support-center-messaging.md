# مرکز پشتیبانی و اتصال پیام‌رسان‌ها (Telegram / Bale / Rubika)

این نسخه، سیستم پیام موجود (`threads/messages`) را به مرکز پشتیبانی صف‌دار ارتقا می‌دهد (سیستم موازی جدید ساخته نشده است).

## قابلیت‌های فعال
- صف گفتگو: `new` (بدون مسئول)، `in_progress` (در حال پاسخ‌گویی)، `waiting_customer` (منتظر پاسخ مشتری)، `closed`.
- پذیرش اتمیک گفتگو (`POST /api/messages/threads/:id/claim`)؛ جلوگیری از پاسخ همکار دیگر روی گفت‌وگوی اختصاص‌یافته.
- ارجاع مدیر (`POST /api/messages/threads/:id/assign`).
- هویت واقعی کارمند در پیام‌ها: `sender_id` + snapshot نام/آواتار/سمت + زمان.
- گفت‌وگوی مهمان بدون ورود: `POST /api/public/chat/start` (+ token بازیابی نشست، ذخیره محلی سمت وب).
- اتصال حساب کارمند به پیام‌رسان با کد یک‌بارمصرف (`/start <code>` یا ارسال دستی کد) و قطع اتصال.
- وبهوک‌ها: `/api/webhooks/messenger/{telegram|bale|rubika}` (idempotent با `messenger_inbound_events`).
- ارسال اعلان به پیام‌رسان async + outbox retry (خرابی پیام‌رسان چت اصلی سایت را نمی‌شکند).

## تنظیمات (ادمین)
در Settings گروه «اتصال پیام‌رسان‌ها»:
- `messaging.telegram/bale/rubika_enabled`
- `messaging.*_bot_token` (secret)
- `messaging.*_bot_username`
- `messaging.*_webhook_secret` (تلگرام/بله: هدر secret-token؛ روبیکا: پارامتر `secret` در URL وب‌هوک چون قرارداد روبیکا ارسال هدر اختصاصی را تضمین نمی‌کند. از ثبت query در access-log عمومی خودداری کنید.)

چت مهمان: `support.guest_chat_*`.

## راه‌اندازی وبهوک (خلاصه)
- Telegram: `setWebhook` به `https://<API_DOMAIN>/api/webhooks/messenger/telegram` + secret_token.
- Bale: مشابه تلگرام روی `https://tapi.bale.ai` (API سازگار Bot API).
- Rubika: در Settings گروه «اتصال پیام‌رسان‌ها» ابتدا تنظیمات را ذخیره و سپس «بررسی و ثبت وب‌هوک» را بزنید؛ برنامه با `getMe` توکن را آزمایش و با `updateBotEndpoints` نوع `ReceiveUpdate` را روی `API_URL/api/webhooks/messenger/rubika` ثبت می‌کند. `API_URL` باید نشانی عمومی HTTPS همین API باشد. در اتصال کارمند، شروع ربات با کد عمیق‌پیوند (`StartedBot.start_id`) یا ارسال دستی کد هشت‌رقمی پشتیبانی می‌شود. اگر توکن در گذشته ذخیره شده ولی این آزمون انجام نشده است، وب‌هوک را از همین‌جا ثبت کنید.

## «اتصال» یعنی چه؟ (توکن ≠ ربات سالم)
دکمهٔ بررسی اتصال، سه واقعیت را جدا گزارش می‌کند و هرگز از `getMe` تنها «متصل» نمی‌سازد:

- **اعتبار توکن**: پاسخ `getMe` و نام کاربری ربات.
- **ثبت وب‌هوک**: برای Telegram و Bale اکنون `getWebhookInfo` خوانده می‌شود؛ اگر نشانی با `API_URL/api/webhooks/messenger/<provider>` یکی نبود، `setWebhook` (به‌همراه `secret_token` و `allowed_updates=[message, callback_query]`) فرستاده و دوباره `getWebhookInfo` خوانده می‌شود. نشانی قدیمی (سرور فرانسه) هم «ثبت‌نشده» شمرده می‌شود. برای Rubika همان `updateBotEndpoints` با تأیید `status = Done`.
- **تحویل پیام**: تعداد `pending_update_count` در صف و آخرین `last_error_message/last_error_date` (خطای تحویل، جدا از خطای توکن).

اگر `API_URL` عمومی HTTPS نباشد، بررسی با پیام صریح رد می‌شود؛ ربات بدون وب‌هوک چیزی دریافت نمی‌کند.
منطق خالص این خواندن در `apps/api/src/modules/messages/messengers/webhook-state.ts` است و با `tests/messenger-webhook-state.test.ts` (۶ تست: وب‌هوک نبود، نشانی سرور قبلی، اسلش انتهایی، صف و خطای تحویل، ثبت تازه، پاسخ بدشکل) پوشش دارد.

## تست‌های محلی انجام‌شده
- مهاجرت 068 روی SQLite تمیز: PASS.
- typecheck/build API و Web: PASS.
- `messenger-webhook-state.test.ts`: ۶ تست PASS (۱۴۰۴/۱۰/۰۶).
- تست یکپارچه منطق: atomic claim همزمان، جلوگیری از پاسخ اشتباه، هویت واقعی پاسخ بات، گفت‌وگوی مهمان (شروع/بازیابی/ادامه/انقضا)، قطع اتصال، dedupe وبهوک، اعتبارسنجی secret: PASS.

## محدودیت‌های واقعی (نیاز به تست زنده با توکن واقعی)
- ارسال/دریافت زنده شبکه‌ای Telegram/Bale/Rubika در این محیط sandbox تست نشد (دسترسی شبکه‌ای به دامنه‌های آن‌ها و توکن واقعی موجود نبود). کد مسیرها محلی تست شده است.
- Rubika: مستندات عمومی کمتر صریح است؛ دکمه/کیبورد inline ممکن است متفاوت باشد و fallback متنی فعال است. با توکن واقعی حتماً تست شود.
- کپچای بیرونی (Turnstile/hCaptcha) اضافه نشده؛ فعلاً rate-limit + نشست توکنی فعال است.
- روتینگ اعلان‌ها: مسئول گفتگو یا مدیران متصل (قانون دپارتمان‌محور ظریف‌تر می‌تواند در مرحله بعد اضافه شود).
