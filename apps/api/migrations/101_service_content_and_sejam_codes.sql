-- Service content upgrade: the thinnest descriptions in the catalogue, plus
-- the two-step confirmation the Sejam (bourse) registration actually needs.
-- Each update is guarded by the seeded text, so an edited row is never
-- overwritten.

UPDATE services SET summary = 'ثبت‌نام سجام و دریافت کد بورسی با دو تأیید', description = 'ثبت‌نام سجام، دروازهٔ ورود به بورس است: بدون آن کد بورسی صادر نمی‌شود و نمی‌توانید سهام بخرید یا در صندوق‌ها سرمایه‌گذاری کنید. در این خدمت احراز هویت شما انجام و اطلاعات بانکی و شمارهٔ همراه به نام خودتان ثبت می‌شود؛ سپس دو تأیید جداگانه لازم است: یک کد یک‌بارمصرف که سامانهٔ سجام به شمارهٔ همراه شما پیامک می‌کند، و یک کد دوم از سمت کارگزاری. هر دو کد جداگانه از شما گرفته و ثبت می‌شود، چون تا تأیید دوم نرسد، حساب بورسی فعال نمی‌شود. نتیجهٔ کار، کد بورسی و امکان ورود به سامانه‌های معاملاتی است؛ هر مرحله در پنل برای شما قابل پیگیری است و اگر احراز هویت رد شود، دلیل دقیق آن اعلام می‌شود.'
 WHERE slug = 'sejam-registration' AND description = 'ثبت‌نام سجام شامل احراز هویت، ثبت اطلاعات بانکی و دریافت کد بورسی است.';

UPDATE services SET summary = 'تمدید سالانهٔ کارت بیمهٔ ورزشی و تحویل نسخهٔ دیجیتال', description = 'تمدید کارت بیمهٔ ورزشی برای سال جدید، بدون مراجعهٔ حضوری. کارت بیمهٔ ورزشی برای فعالیت در باشگاه‌ها، مسابقات و استفاده از سالن‌های ورزشی لازم است و اعتبار آن سالانه است؛ اگر تمدید نشود، باشگاه می‌تواند از پذیرش شما خودداری کند. در این خدمت اطلاعات هویتی و رشتهٔ ورزشی ثبت می‌شود، حق بیمهٔ همان سال پرداخت و کارت جدید صادر می‌شود. نسخهٔ دیجیتال کارت در پنل شما قرار می‌گیرد و برای ارائه به باشگاه کافی است؛ نسخهٔ چاپی هم در صورت درخواست ارسال می‌شود.'
 WHERE slug = 'sports-insurance-renewal' AND description = 'کارت بیمه ورزشی شما برای سال جدید تمدید و نسخهٔ دیجیتال آن تحویل می‌شود.';

-- Sejam: two separate confirmation codes, one from the Sejam SMS and one
-- from the brokerage. Only applied while the row still has the plain flow.
UPDATE services SET workflow_steps = '[{"title": "ثبت درخواست", "description": "درخواست مشتری و مدارک اولیه دریافت می‌شود.", "kind": "action"}, {"title": "بررسی مدارک", "description": "کارشناس مدارک را بررسی و در صورت نقص اعلام می‌کند.", "role": "document_reviewer", "requiresDocument": true, "kind": "action"}, {"title": "کد تأیید اول — پیامک سجام", "description": "کد یک‌بارمصرفی که سامانهٔ سجام به شمارهٔ همراه ثبت‌شدهٔ شما پیامک می‌کند.", "role": "staff", "requiresVerificationCode": true, "kind": "waiting_customer"}, {"title": "کد تأیید دوم — کارگزاری", "description": "کد دومی که کارگزاری برای تأیید نهایی حساب بورسی صادر می‌کند؛ بدون آن، کد بورسی فعال نمی‌شود.", "role": "staff", "requiresVerificationCode": true, "kind": "waiting_customer"}, {"title": "ثبت در سامانه سازمان", "description": "درخواست در سامانه مربوطه ثبت و کد رهگیری دریافت می‌شود.", "role": "service_expert", "kind": "action"}, {"title": "تحویل نتیجه به مشتری", "description": "نتیجه نهایی اعلام و پرونده بسته می‌شود.", "kind": "delivery"}]'
 WHERE slug = 'sejam-registration'
   AND workflow_steps NOT LIKE '%requiresVerificationCode%';
