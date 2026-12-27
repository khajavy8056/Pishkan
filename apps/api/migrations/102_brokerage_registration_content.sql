-- Brokerage registration: the service an operator added by hand carried no
-- description and no picture. Fill both, but only while it is still empty, so a
-- later edit in the panel is never overwritten.
UPDATE services SET
  summary = 'باز کردن حساب کارگزاری و دریافت کد بورسی با احراز هویت و دو کد تأیید',
  description = 'ثبت‌نام در کارگزاری، اولین قدم برای خرید و فروش سهام است: بدون حساب کارگزاری و کد بورسی نمی‌توانید در بورس معامله کنید. در این خدمت، احراز هویت شما انجام و اطلاعات هویتی، شمارهٔ همراه و شمارهٔ شبای به نام خودتان ثبت می‌شود؛ سپس کارگزاری برای تأیید نهایی دو کد جداگانه از شما می‌گیرد: یک کد یک‌بارمصرف که به شمارهٔ همراهتان پیامک می‌شود و یک کد دوم که خود کارگزاری صادر می‌کند. هر دو کد در پرونده ثبت می‌شود، چون تا تأیید دوم نرسد حساب فعال نمی‌شود. خروجی کار، نام کاربری و رمز ورود به سامانهٔ معاملاتی و کد بورسی شماست؛ همهٔ مراحل در پنل قابل پیگیری است و اگر احراز هویت به دلیل مغایرت اطلاعات رد شود، دقیقاً اعلام می‌کنیم کدام مورد باید اصلاح شود.',
  image = '/images/services/individual/kargozari-registration.webp'
 WHERE (slug IN ('brokerage-registration', 'kargozari-registration', 'brokerage-account')
        OR (title LIKE '%کارگزاری%' AND title LIKE '%ثبت%'))
   AND (description IS NULL OR description = '' OR LENGTH(description) < 120);

-- If the picture was already set to a category default, upgrade it to the real
-- artwork; a picture the operator uploaded is left alone.
UPDATE services SET image = '/images/services/individual/kargozari-registration.webp'
 WHERE (slug IN ('brokerage-registration', 'kargozari-registration', 'brokerage-account')
        OR (title LIKE '%کارگزاری%' AND title LIKE '%ثبت%'))
   AND (image IS NULL OR image = '' OR image LIKE '/images/services/subsidy%');
