-- 089: rewrite do-it-yourself catalogue copy into register-a-request copy.
--
-- The owner's standing direction: every service page must move the customer to
-- "ثبت درخواست" on تک پیشخوان — dial the code if there is one, register here,
-- our specialists complete the portal questionnaire and follow it up (contacting
-- the customer when the organization requires it) — instead of walking the
-- customer through doing it themselves. kalabarg (500*1463# + hemayat.sfara.ir)
-- was the canonical example; the audit found the same pattern in nine more
-- blocks (VAT declaration, plate appointment, ikco registration, lottery winner,
-- sajjad cancel, sejam edit, arbaeen currency).
--
-- The seeds in catalog/seo/ and seed-new/ are fixed for fresh installs;
-- seedCatalog never rewrites a seeded row, so each exact old sentence is
-- replaced here only on the row it belongs to and only while that sentence
-- is still present — a manager's edited copy is left untouched (078 pattern).

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'راهنمای ثبت اعتراض و درخواست بازبینی حذف کالابرگ الکترونیکی در سامانه hemayat.sfara.ir با کد دستوری 500*1463#؛ مهلت ۲۵ تا ۳۰ آذر ۱۴۰۵ و اعلام نتایج تا ۱۵ دی.',
         'ثبت اعتراض و درخواست بازبینی حذف کالابرگ با کارشناسان تک پیشخوان؛ راهنمای کد دستوری 500*1463# و سامانه hemayat.sfara.ir، مهلت ۲۵ تا ۳۰ آذر ۱۴۰۵ و اعلام نتایج تا ۱۵ دی.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'kalabarg-removal-appeal'
   AND seo_json LIKE '%راهنمای ثبت اعتراض و درخواست بازبینی حذف کالابرگ الکترونیکی %';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'سرپرستان خانواری که اعتبار کالابرگ آن‌ها قطع شده یا جا مانده‌اند، از ۲۵ تا ۳۰ آذر ۱۴۰۵ فرصت دارند درخواست بازبینی وضعیت اقتصادی خانوار را در سامانه حمایت ثبت کنند. ثبت با کد دستوری 500*1463# و تکمیل پرسشنامه خوداظهاری در hemayat.sfara.ir انجام می‌شود و نتیجه حداکثر تا ۱۵ دی اعلام خواهد شد.',
         'سرپرستان خانواری که اعتبار کالابرگ آن‌ها قطع شده یا جا مانده‌اند، از ۲۵ تا ۳۰ آذر ۱۴۰۵ فرصت دارند درخواست بازبینی وضعیت اقتصادی خانوار را در سامانه حمایت ثبت کنند؛ برای این کار کد دستوری 500*1463# را با سیم‌کارت سرپرست خانوار بگیرید و ثبت پرسشنامه و درخواست را همین‌جا به کارشناسان تک پیشخوان بسپارید تا در hemayat.sfara.ir انجام و پیگیری شود. نتیجه حداکثر تا ۱۵ دی اعلام خواهد شد و در صورت نیاز کارشناسان با شما تماس می‌گیرند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'kalabarg-removal-appeal'
   AND seo_json LIKE '%سرپرستان خانواری که اعتبار کالابرگ آن‌ها قطع شده یا جا مانده%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'با سیم‌کارت به نام سرپرست خانوار کد 500*1463# را بگیرید، کد ملی را وارد کنید و با کد ۱۲ رقمی به hemayat.sfara.ir بروید؛ پرسشنامه خوداظهاری را تکمیل و درخواست بازبینی را ثبت نهایی کنید.',
         'ابتدا با سیم‌کارت سرپرست خانوار (همان سیم‌کارتی که کالابرگ خانوار برای آن صادر شده) کد دستوری 500*1463# را بگیرید تا کد ورود ۱۲ رقمی حمایت معیشتی برای شما صادر شود؛ سپس همین‌جا «ثبت درخواست» بزنید تا کارشناسان تک پیشخوان با همین کد ورود، پرسشنامه و درخواست بازبینی را برای شما ثبت و پیگیری کنند. در صورت نیاز، کارشناسان با شما تماس می‌گیرند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'kalabarg-removal-appeal'
   AND seo_json LIKE '%با سیم‌کارت به نام سرپرست خانوار کد 500*1463# را بگیرید، کد %';

UPDATE services
   SET description = REPLACE(description,
         'فرصت ۲۵ تا ۳۰ آذر ۱۴۰۵ برای ثبت درخواست بازبینی وضعیت اقتصادی خانوار در سامانه حمایت باز است. ثبت غیرحضوری و فقط با سیم‌کارت به نام سرپرست خانوار انجام می‌شود: کد دستوری *500*1463# کد ورود ۱۲ رقمی را صادر می‌کند و پس از تکمیل پرسشنامه خوداظهاری در hemayat.sfara.ir کد رهگیری دریافت می‌شود. نتایج بررسی حداکثر تا ۱۵ دی ۱۴۰۵ اعلام می‌شود؛ ثبت درخواست به معنای تأیید قطعی مشمولیت نیست.',
         'فرصت ۲۵ تا ۳۰ آذر ۱۴۰۵ برای اعتراض به حذف کالابرگ و ثبت درخواست بازبینی وضعیت اقتصادی خانوار در سامانه hemayat.sfara.ir باز است و نتایج حداکثر تا ۱۵ دی ۱۴۰۵ اعلام می‌شود. کد دستوری *500*1463# را با سیم‌کارت به نام سرپرست خانوار بگیرید، سپس همین‌جا «ثبت درخواست» بزنید تا کارشناسان تک پیشخوان پرسشنامه و درخواست بازبینی را برای شما ثبت و پیگیری کنند؛ در صورت نیاز کارشناسان تماس می‌گیرند. ثبت درخواست به معنای تأیید قطعی مشمولیت نیست.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'kalabarg-removal-appeal'
   AND description LIKE '%فرصت ۲۵ تا ۳۰ آذر ۱۴۰۵ برای ثبت درخواست بازبینی وضعیت اقتصاد%';

UPDATE services
   SET contact_notice = REPLACE(contact_notice,
         'ثبت نهایی درخواست فقط با سیم‌کارت به نام سرپرست خانوار انجام می‌شود.',
         'پیش‌نیاز: کد دستوری 500*1463# فقط با سیم‌کارت به نام سرپرست خانوار صادر می‌شود؛ ثبت و پیگیری بازبینی با کارشناسان تک پیشخوان است.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'kalabarg-removal-appeal'
   AND contact_notice LIKE '%ثبت نهایی درخواست فقط با سیم‌کارت به نام سرپرست خانوار انجام%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'تنظیم و ارسال اظهارنامه مالیات بر ارزش افزوده فصل پاییز ۱۴۰۵ (مهر تا آذر) تا ۱۵ دی‌ماه از طریق tax.gov.ir؛ محاسبه مابه‌التفاوت فروش و خرید و پرداخت هم‌زمان مالیات.',
         'تنظیم و ارسال اظهارنامه ارزش افزوده پاییز ۱۴۰۵ (مهر تا آذر) تا ۱۵ دی‌ماه با کارشناسان تک پیشخوان؛ محاسبه مابه‌التفاوت فروش و خرید و پرداخت یا استرداد از طریق tax.gov.ir.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'vat-seasonal-declaration'
   AND seo_json LIKE '%تنظیم و ارسال اظهارنامه مالیات بر ارزش افزوده فصل پاییز ۱۴۰۵%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'مودیان مالیات بر ارزش افزوده باید اظهارنامه فصل پاییز ۱۴۰۵ را حداکثر تا ۱۵ دی‌ماه در tax.gov.ir ارسال و مالیات را هم‌زمان پرداخت کنند. مابه‌التفاوت مالیات فروش و خرید مشمول محاسبه می‌شود و در صورت بیشتر بودن مالیات خرید، درخواست استرداد نیز ثبت می‌گردد.',
         'اظهارنامه فصل پاییز ۱۴۰۵ مالیات بر ارزش افزوده حداکثر تا ۱۵ دی‌ماه باید در tax.gov.ir ارسال شود. کارشناسان تک پیشخوان مابه‌التفاوت فروش و خرید را محاسبه، اظهارنامه را تنظیم و ارسال و مالیات را هم‌زمان پرداخت می‌کنند و در صورت بیشتر بودن مالیات خرید، درخواست استرداد را نیز ثبت می‌نمایند. همین‌جا «ثبت درخواست» بزنید تا کار اظهارنامه بدون دغدغهٔ مهلت انجام شود.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'vat-seasonal-declaration'
   AND seo_json LIKE '%مودیان مالیات بر ارزش افزوده باید اظهارنامه فصل پاییز ۱۴۰۵ ر%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'در سامانه سخا (sakha.epolice.ir) بخش خدمات پلیس راهور و نوبت‌دهی شماره‌گذاری، استان و شهر، نوع خدمت و نقش خریدار یا فروشنده انتخاب و هزینه نوبت پرداخت می‌شود.',
         'نوبت از سامانه سخا (sakha.epolice.ir) گرفته می‌شود؛ اما لازم نیست خودتان دنبال آن بروید — با ثبت درخواست همین‌جا، کارشناسان تک پیشخوان نوبت شماره‌گذاری (استان، شهر، نوع خدمت و نقش خریدار یا فروشنده) را رزرو می‌کنند و پرداخت هزینه را با هماهنگی شما انجام می‌دهند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'plate-replacement-appointment'
   AND seo_json LIKE '%در سامانه سخا (sakha.epolice.ir) بخش خدمات پلیس راهور و نوبت%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'ثبت‌نام و تکمیل وجه از طریق سامانه فروش اینترنتی ایران‌خودرو (esale.ikco.ir) و در زمان فعال بودن هر طرح انجام می‌شود.',
         'ثبت‌نام در سامانه فروش اینترنتی ایران‌خودرو (esale.ikco.ir) و در زمان فعال بودن هر طرح انجام می‌شود؛ کافی است همین‌جا درخواست ثبت کنید تا کارشناسان تک پیشخوان شرایط را بررسی و ثبت‌نام و تکمیل وجه را برای شما انجام دهند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'irankhodro-car-registration'
   AND seo_json LIKE '%ثبت‌نام و تکمیل وجه از طریق سامانه فروش اینترنتی ایران‌خودرو%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'در مهلت اعلامی از سوی خودروساز باید دعوت‌نامه را بررسی، وجه را تکمیل و قرارداد را منعقد کنید؛ کارشناس این مراحل را پیگیری می‌کند تا نوبت از دست نرود.',
         'کارشناس تک پیشخوان دعوت‌نامه را بررسی و تکمیل وجه و انعقاد قرارداد را در مهلت اعلامی خودروساز انجام می‌دهد تا نوبت از دست نرود؛ فقط کافی است درخواست خود را ثبت کنید.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'car-lottery-winner-completion'
   AND seo_json LIKE '%در مهلت اعلامی از سوی خودروساز باید دعوت‌نامه را بررسی، وجه %';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'از طریق سامانه سجاد و با یکی از روش‌های انجام تعهد خدمت (سابقه بیمه)، پرداخت نقدی یا نامه عدم کاریابی از سازمان مربوط.',
         'از طریق سامانه سجاد و با یکی از روش‌های انجام تعهد خدمت (سابقه بیمه)، پرداخت نقدی یا نامه عدم کاریابی از سازمان مربوط انجام می‌شود؛ همین‌جا «ثبت درخواست» بزنید تا کارشناسان تک پیشخوان ثبت و پیگیری مراحل را برای شما انجام دهند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'sajjad-tuition-exemption-cancel'
   AND seo_json LIKE '%از طریق سامانه سجاد و با یکی از روش‌های انجام تعهد خدمت (ساب%';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'شماره شبای حساب بانکی، نشانی محل سکونت و اطلاعات تماس مانند شماره موبایل و ایمیل؛ اصلاح این موارد از طریق سامانه سجام انجام می‌شود.',
         'شماره شبای حساب بانکی، نشانی محل سکونت و اطلاعات تماس مانند شماره موبایل و ایمیل قابل ویرایش است؛ این اصلاحات از طریق سامانه سجام انجام می‌شود و می‌توانید انجام آن را همین‌جا به کارشناسان تک پیشخوان بسپارید.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'sejam-edit'
   AND seo_json LIKE '%شماره شبای حساب بانکی، نشانی محل سکونت و اطلاعات تماس مانند %';

UPDATE services
   SET seo_json = REPLACE(seo_json,
         'در بازه اعلامی پیش از ایام اربعین از طریق سامانه بانک مرکزی و بانک‌های عامل؛ متقاضی باید گذرنامه معتبر داشته باشد.',
         'در بازه اعلامی پیش از ایام اربعین، ثبت‌نام ارز اربعین از طریق سامانه بانک مرکزی و بانک‌های عامل انجام می‌شود و متقاضی باید گذرنامه معتبر داشته باشد؛ کافی است همین‌جا درخواست ثبت کنید تا کارشناسان تک پیشخوان ثبت‌نام شما را انجام و نتیجه را پیگیری کنند.'
       ),
       updated_at = CAST(CURRENT_TIMESTAMP AS TEXT)
 WHERE slug = 'arbaeen-currency'
   AND seo_json LIKE '%در بازه اعلامی پیش از ایام اربعین از طریق سامانه بانک مرکزی %';
