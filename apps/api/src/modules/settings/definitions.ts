/**
 * Single source of truth for every admin-editable setting.
 *
 * The admin UI is rendered from this catalogue, so adding an option here is
 * enough to make it appear (with label, help text, validation and grouping) in
 * «تنظیمات سامانه» — no frontend change required.
 */

export type SettingType =
  | 'text' | 'textarea' | 'number' | 'boolean' | 'select'
  | 'color' | 'json' | 'password' | 'url' | 'email' | 'tel' | 'time' | 'cron';

export interface SettingDef {
  key: string;
  group: SettingGroupCode;
  type: SettingType;
  label: string;
  hint?: string;
  default: string | number | boolean;
  options?: { value: string; label: string }[];
  /** value is encrypted at rest and never returned to the browser in clear text */
  secret?: boolean;
  /** safe to expose without authentication (branding, contact info, feature flags) */
  public?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
  /** marks settings whose change requires extra confirmation in the UI */
  critical?: boolean;
  /** retained for code/data compatibility but omitted from the admin settings UI */
  hidden?: boolean;
  /** displayed for transparency but fixed by product policy, not admin-configurable */
  immutable?: boolean;
}

export type SettingGroupCode =
  | 'general' | 'contact' | 'legal' | 'landing' | 'domain' | 'auth' | 'captcha' | 'sms' | 'notifications' | 'email' | 'security' | 'services'
  | 'accounting' | 'payments' | 'wallet' | 'workforce' | 'payroll' | 'assistant' | 'files' | 'backup'
  | 'maintenance' | 'monitoring' | 'multibranch' | 'support' | 'messaging' | 'android_app' | 'tours'
  | 'guard' | 'seo' | 'broadcasts';

export const SETTING_GROUPS: {
  code: SettingGroupCode;
  title: string;
  description: string;
  icon: string;
  order: number;
}[] = [
  { code: 'general', title: 'تنظیمات عمومی سایت', description: 'نام برند، لوگو، شبکه‌های اجتماعی و تنظیمات عمومی سایت', icon: 'store', order: 1 },
  { code: 'contact', title: 'تماس با ما و اطلاعات دفتر', description: 'شماره تماس، نشانی و موقعیت نقشه، ساعات کاری و راه‌های پشتیبانی صفحه تماس', icon: 'map-pin', order: 1.1 },
  { code: 'legal', title: 'قوانین و حریم خصوصی', description: 'متن کامل شرایط استفاده و سیاست حریم خصوصی، با امکان استفاده از متن پایه یا جایگزینی با متن دفتر', icon: 'scroll-text', order: 1.2 },
  { code: 'landing', title: 'صفحهٔ فرود و هویت بصری', description: 'برند و لوگو، متن و تصویر صفحهٔ اصلی، بخش اپلیکیشن و پیوندهای فروشگاهی؛ APK مستقیم همیشه از نشانی ثابت همین سرور ارائه می‌شود. آمار نمایشی و HTML سفارشی نیز اینجا تنظیم می‌شود.', icon: 'sparkles', order: 2 },
  { code: 'domain', title: 'دامنه و نشانی‌ها', description: 'دامنه اصلی، زیردامنه API، HTTPS و اتصال Cloudflare', icon: 'globe', order: 3 },
  { code: 'auth', title: 'ورود و ثبت‌نام', description: 'روش ورود مشتریان و کارکنان، ثبت‌نام و سیاست رمز عبور', icon: 'key', order: 4 },
  { code: 'captcha', title: 'کپچا و اعتبارسنجی امنیتی ورود', description: 'کپچای تعاملی ورود کارکنان و مشتریان، حالت Basic/Premium، کلیدها و تست اتصال', icon: 'shield', order: 4.5 },
  { code: 'sms', title: 'پیامک', description: 'ارائه‌دهنده پیامک، خط، الگوها و آزمایش ارسال', icon: 'message', order: 5 },
  { code: 'notifications', title: 'اعلان‌ها', description: 'اعلان لحظه‌ای، Firebase، وضعیت ارسال و اعلان‌های پیامکی و ایمیلی', icon: 'bell', order: 6 },
  { code: 'email', title: 'ایمیل', description: 'اتصال سرویس ایمیل، صندوق‌ها و آزمایش ارسال', icon: 'mail', order: 7 },
  { code: 'security', title: 'امنیت', description: 'HTTPS، سیاست نشست‌ها، محدودیت تلاش ورود و نگهداری لاگ', icon: 'shield', order: 8 },
  { code: 'services', title: 'خدمات و گردش کار', description: 'ارجاع خودکار، مدارک، خدمات اختصاصی و وضعیت پذیرش', icon: 'layers', order: 9 },
  { code: 'accounting', title: 'حسابداری', description: 'مالیات، فاکتورها، شماره‌گذاری و سیاست بازپرداخت', icon: 'wallet', order: 10 },
  { code: 'payments', title: 'درگاه‌های پرداخت', description: 'فعال‌سازی و پیکربندی زرین‌پال و زیبال، ترتیب تلاش، انتخاب مشتری و بازگشت امن از پرداخت وب و اپ اندروید', icon: 'credit-card', order: 10.5 },
  { code: 'wallet', title: 'کیف پول مشتریان', description: 'سقف شارژ، محدودیت موجودی و سیاست بازگشت وجه به کیف پول', icon: 'wallet', order: 11 },
  { code: 'workforce', title: 'کارکنان و شیفت‌ها', description: 'قوانین شیفت، حضور و غیاب و ظرفیت کاری', icon: 'calendar', order: 12 },
  { code: 'payroll', title: 'درآمد و تسویه کارکنان', description: 'مبنای محاسبه سهم درصدی، دوره تسویه، حداقل برداشت و اجازه ثبت درخواست برداشت', icon: 'wallet', order: 13 },
  { code: 'assistant', title: 'دستیار هوشمند', description: 'رفتار دستیار، منابع پاسخ‌گویی و مدل زبانی', icon: 'sparkles', order: 14 },
  { code: 'files', title: 'فایل‌ها و مدارک', description: 'محدودیت حجم و نوع فایل و نگهداری مدارک', icon: 'folder', order: 15 },
  { code: 'backup', title: 'پشتیبان‌گیری', description: 'زمان‌بندی، مقصد ذخیره و نگهداری نسخه‌های پشتیبان', icon: 'database', order: 16 },
  { code: 'maintenance', title: 'نگهداری و گزارش‌ها', description: 'لاگ‌ها، وضعیت سلامت، حالت تعمیر و گزارش‌های خودکار', icon: 'activity', order: 17 },
  { code: 'monitoring', title: 'مانیتورینگ و لاگ', description: 'نمونه‌برداری شاخص‌ها، آستانه هشدارها و نگهداری لاگ فنی', icon: 'activity', order: 18 },
  { code: 'multibranch', title: 'چنددفتره', description: 'آماده‌سازی برای مدیریت چند دفتر مستقل (آزمایشی)', icon: 'building', order: 19 },
  { code: 'support', title: 'پشتیبانی و تیکت‌ها', description: 'فعال‌سازی میز پشتیبانی مشتریان و متن راهنمای آن', icon: 'life-buoy', order: 20 },
  { code: 'messaging', title: 'اتصال پیام‌رسان‌ها', description: 'اتصال ربات تلگرام، بله و روبیکا برای پاسخ‌گویی کارکنان از پیام‌رسان', icon: 'message', order: 20.5 },
  { code: 'android_app', title: 'اپ اندروید مشتریان', description: 'نسخه‌بندی و سیاست به‌روزرسانی اپ و روشن/خاموش بودن بنرها — مدیریت کامل بنرها در بخش «اپ اندروید» پنل مدیر کل است', icon: 'smartphone', order: 21 },
  { code: 'tours', title: 'راهنمای تصویری سامانه', description: 'گام‌به‌گام آموزش پنل مشتری و کارکنان، و راهنمای‌های کوتاهِ موقعیتی که پس از تکرار یک اشتباه نشان داده می‌شوند', icon: 'compass', order: 22 },
  { code: 'guard', title: 'گارد تک پیشخوان', description: 'تشخیص حمله، مسدودسازی موقت IP، اسکن یکپارچگی فایل‌ها و آپلودها، بررسی آسیب‌پذیری وابستگی‌ها و پیامک هشدار امنیتی', icon: 'shield', order: 23 },
  { code: 'broadcasts', title: 'اطلاعیه‌ها همگانی', description: 'اطلاعیه سایت و اپ، اطلاعیه‌های داشبورد و پیامک گروهی', icon: 'bell', order: 25 },
  { code: 'seo', title: 'سئو، اینماد و گوگل', description: 'عنوان و توضیحات متا، تصویر اشتراک‌گذاری، Canonical، اینماد، Search Console، Analytics و Tag Manager', icon: 'globe', order: 24 },
];

const bool = (v: boolean) => v;


// SMS fallback is selected by stable notification event, not severity. New
// selections are opt-in because each escalation can incur a cost.
export const SMS_FALLBACK_EVENTS = [
  { code: 'request_created', title: 'ثبت درخواست' },
  { code: 'request_status', title: 'تغییر وضعیت پرونده' },
  { code: 'request_stage', title: 'تغییر مرحله پرونده' },
  { code: 'request_assigned', title: 'ارجاع پرونده' },
  { code: 'request', title: 'اعلان پرونده کارکنان' },
  { code: 'document_approved', title: 'تأیید مدارک' },
  { code: 'document_rejected', title: 'رد یا اصلاح مدرک' },
  { code: 'document_submitted', title: 'دریافت مدرک مشتری' },
  { code: 'invoice_created', title: 'صدور فاکتور و هزینه سازمانی' },
  { code: 'payment_status', title: 'وضعیت پرداخت' },
  { code: 'ticket_message', title: 'پاسخ تیکت' },
  { code: 'message', title: 'پیام گفتگو' },
] as const;

export const SETTINGS: SettingDef[] = [
  /* ------------------------------- general -------------------------------- */
  { key: 'site.name', group: 'general', type: 'text', label: 'نام سامانه', hint: 'در هدر، عنوان صفحه‌ها و پیامک‌ها استفاده می‌شود.', default: 'تک پیشخوان', public: true },
  { key: 'site.short_name', group: 'general', type: 'text', label: 'نام کوتاه', default: 'تک پیشخوان', public: true },
  { key: 'site.tagline', group: 'general', type: 'text', label: 'شعار / زیرعنوان', default: 'سریع • مطمئن • آسان', public: true },
  { key: 'site.description', group: 'general', type: 'textarea', label: 'توضیحات سایت', hint: 'در فوتر و توضیحات متا استفاده می‌شود.', default: 'سامانه جامع ارائه خدمات دفتر پیشخوان دولت', public: true },
  { key: 'site.logo_file_id', group: 'general', type: 'text', label: 'شناسه فایل لوگو', hint: 'از بخش فایل‌ها آپلود کنید؛ خالی یعنی لوگوی پیش‌فرض.', default: '', public: true },
  { key: 'site.welcome_message', group: 'general', type: 'textarea', label: 'پیام خوشامدگویی پنل مشتری', default: 'به سامانه خدمات پیشخوان خوش آمدید. درخواست خود را انتخاب کنید و مراحل را آنلاین دنبال کنید.', public: true },
  { key: 'site.footer_text', group: 'general', type: 'text', label: 'متن فوتر', default: 'تمام حقوق محفوظ است.', public: true },
  { key: 'brand.primary_color', group: 'general', type: 'color', label: 'رنگ اصلی برند', default: '#1d4ed8', public: true },
  { key: 'brand.navy_color', group: 'general', type: 'color', label: 'رنگ سرمه‌ای برند', default: '#0b1f3a', public: true },
  { key: 'office.name', group: 'contact', type: 'text', label: 'نام نمایشی دفتر', default: 'تک پیشخوان', public: true },
  { key: 'office.legal_name', group: 'contact', type: 'text', label: 'نام ثبتی بهره‌بردار', hint: 'نام حقوقی شخص یا مجموعهٔ مسئول را فقط در صورت داشتن اطلاعات قطعی وارد کنید؛ خالی یعنی نمایش نام دفتر.', default: '', public: true },
  { key: 'office.registration_number', group: 'contact', type: 'text', label: 'شناسه یا شمارهٔ ثبت بهره‌بردار', hint: 'اختیاری؛ فقط شمارهٔ رسمیِ قابل انتشار را وارد کنید.', default: '', public: true },
  { key: 'office.license_number', group: 'contact', type: 'text', label: 'شمارهٔ مجوز دفتر', hint: 'اختیاری؛ فقط شمارهٔ مجوز تأییدشده و معتبر را وارد کنید.', default: '', public: true },
  { key: 'office.license_issuer', group: 'contact', type: 'text', label: 'مرجع صادرکنندهٔ مجوز دفتر', hint: 'اختیاری؛ نام مرجع را فقط در صورت تأیید رسمی وارد کنید.', default: '', public: true },
  { key: 'office.phone', group: 'general', type: 'tel', label: 'تلفن دفتر قدیمی', hint: 'برای سازگاری نگه داشته شده؛ شمارهٔ صفحه تماس را از فیلد «شماره تماس صفحه تماس» تنظیم کنید.', default: '', public: true, hidden: true },
  { key: 'office.mobile', group: 'general', type: 'tel', label: 'موبایل دفتر قدیمی', default: '', public: true, hidden: true },
  { key: 'office.email', group: 'contact', type: 'email', label: 'ایمیل پاسخ‌گویی دفتر', default: '', public: true },
  { key: 'office.address', group: 'general', type: 'textarea', label: 'نشانی دفتر قدیمی', hint: 'برای سازگاری نگه داشته شده؛ نشانی عمومی را از بخش «تماس با ما» تنظیم کنید.', default: '', public: true, hidden: true },
  { key: 'office.province', group: 'general', type: 'text', label: 'استان قدیمی', default: 'خوزستان', public: true, hidden: true },
  { key: 'office.city', group: 'general', type: 'text', label: 'شهر قدیمی', default: 'اندیمشک', public: true, hidden: true },
  { key: 'office.postal_code', group: 'contact', type: 'text', label: 'کد پستی (اختیاری)', default: '', public: true },
  { key: 'office.working_hours', group: 'contact', type: 'text', label: 'ساعات کاری و پاسخ‌گویی', hint: 'اختیاری؛ فقط ساعات تأییدشدهٔ دفتر را وارد کنید.', default: '', public: true },
  { key: 'contact.phone', group: 'contact', type: 'tel', label: 'شمارهٔ تماس صفحهٔ تماس با ما', hint: 'شمارهٔ اعلام‌شده برای این صفحه؛ قالب tel: به‌صورت استاندارد پاک‌سازی می‌شود.', default: '+98 56 9101 0250', public: true },
  { key: 'contact.address', group: 'contact', type: 'textarea', label: 'نشانی دفتر در صفحهٔ تماس', hint: 'نشانی درج‌شده در کارت ویزیت دیجیتال.', default: 'باهنر غربی، پلاک ۵۶', public: true },
  { key: 'contact.city', group: 'contact', type: 'text', label: 'شهر (اختیاری)', default: '', public: true },
  { key: 'contact.province', group: 'contact', type: 'text', label: 'استان (اختیاری)', default: '', public: true },
  { key: 'contact.page_title', group: 'contact', type: 'text', label: 'عنوان صفحه تماس با ما', default: 'تماس با ما', public: true },
  { key: 'contact.intro', group: 'contact', type: 'textarea', label: 'متن معرفی صفحه تماس', hint: 'متن کوتاهی که بالای راه‌های تماس نمایش داده می‌شود.', default: 'برای پرسش، راهنمایی یا پیگیری درخواست‌ها می‌توانید از گفت‌وگوی آنلاین و تیکت پشتیبانی استفاده کنید. اگر تماس تلفنی برایتان مناسب‌تر است، با دفتر تماس بگیرید.', public: true },
  { key: 'contact.support_note', group: 'contact', type: 'textarea', label: 'راهنمای تیکت و گفت‌وگوی آنلاین', hint: 'برای توضیح شیوه تماس و پیگیری پرونده در صفحه تماس نمایش داده می‌شود.', default: 'برای پیگیری یک درخواست ثبت‌شده، کد پیگیری را در تیکت بنویسید. در گفت‌وگوی عمومی، کد ورود، رمز یا تصویر کامل مدارک را ارسال نکنید.', public: true },
  { key: 'contact.map_enabled', group: 'contact', type: 'boolean', label: 'نمایش نقشه در صفحه تماس', default: bool(true), public: true },
  { key: 'contact.map_title', group: 'contact', type: 'text', label: 'عنوان بخش نقشه', default: 'موقعیت دفتر و مسیریابی', public: true },
  { key: 'contact.map_latitude', group: 'contact', type: 'number', label: 'عرض جغرافیایی دفتر', hint: 'مختصات از کارت ویزیت دیجیتال درج شده است.', default: 32.862765, min: -90, max: 90, public: true },
  { key: 'contact.map_longitude', group: 'contact', type: 'number', label: 'طول جغرافیایی دفتر', hint: 'مختصات از کارت ویزیت دیجیتال درج شده است.', default: 59.219895, min: -180, max: 180, public: true },
  { key: 'contact.map_zoom', group: 'contact', type: 'number', label: 'بزرگ‌نمایی نقشه', default: 16, min: 10, max: 19, public: true },
  { key: 'site.terms', group: 'legal', type: 'textarea', label: 'متن کامل شرایط استفاده (اختیاری)', hint: 'اگر خالی باشد متن پایهٔ سامانه نمایش داده می‌شود؛ اگر وارد شود، این متن جایگزین کامل شرایط پایه خواهد شد.', default: '' },
  { key: 'site.privacy', group: 'legal', type: 'textarea', label: 'متن کامل سیاست حریم خصوصی (اختیاری)', hint: 'اگر خالی باشد متن پایهٔ سامانه نمایش داده می‌شود؛ اگر وارد شود، این متن جایگزین کامل سیاست پایه خواهد شد.', default: '' },
  { key: 'legal.last_updated', group: 'legal', type: 'text', label: 'تاریخ آخرین بازنگری قوانین', hint: 'پس از ویرایش متن شرایط یا حریم خصوصی، این تاریخ را هم به‌روزرسانی کنید.', default: '۲۸ آذر ۱۴۰۵' },
  { key: 'site.social_links', group: 'general', type: 'json', label: 'شبکه‌های اجتماعی', hint: 'آرایه JSON از {title,url}', default: '[]', public: true },
  { key: 'site.support_notice', group: 'broadcasts', type: 'textarea', label: 'اطلاعیه بالای سایت', hint: 'اگر مقدار داشته باشد به‌صورت نوار اطلاعیه نمایش داده می‌شود.', default: '', public: true },
  { key: 'promo.new_year_card_enabled', group: 'broadcasts', type: 'boolean', label: 'کارت تبریک سال نو در گوشهٔ سایت', hint: 'کارت کوچک «سال نو مبارک» با کد تخفیف. فقط تا وقتی کد تخفیف انتخاب‌شده در بخش «کدهای تخفیف» فعال و در بازهٔ زمانی خودش باشد نمایش داده می‌شود؛ با خاموش کردن این گزینه فوراً حذف می‌شود.', default: bool(true), public: true },
  { key: 'promo.new_year_code', group: 'broadcasts', type: 'text', label: 'کد تخفیف کارت تبریک سال نو', hint: 'کدی که روی کارت نوشته می‌شود. این کد باید در «کدهای تخفیف» وجود داشته باشد؛ اگر نباشد یا منقضی شود، کارت خودش پنهان می‌ماند.', default: 'TAK2027', public: true },
  { key: 'broadcast.site_color', group: 'broadcasts', type: 'color', label: 'رنگ پس‌زمینه اطلاعیه سایت', default: '#155e75', public: true },
  { key: 'broadcast.site_link', group: 'broadcasts', type: 'text', label: 'مسیر اطلاعیه سایت', hint: 'مسیر داخلی سایت، مانند /services؛ خالی یعنی بدون پیوند.', default: '', public: true },
  { key: 'broadcast.site_button', group: 'broadcasts', type: 'text', label: 'متن دکمه اختیاری اطلاعیه سایت', hint: 'در صورت خالی بودن، متن اطلاعیه خود پیوند است.', default: '', public: true },
  { key: 'broadcast.app_color', group: 'broadcasts', type: 'color', label: 'رنگ پس‌زمینه اطلاعیه اپ', default: '#12418a', public: true },
  { key: 'broadcast.app_link', group: 'broadcasts', type: 'select', label: 'مقصد اطلاعیه اپ', hint: 'فقط صفحه‌های پشتیبانی‌شده در اپ.', default: '', public: true, options: [
    {value: '', label: 'بدون مقصد'}, {value: '/app/services', label: 'خدمات'}, {value: '/app/requests', label: 'درخواست‌های من'}, {value: '/app/documents', label: 'مدارک'}, {value: '/app/wallet', label: 'کیف پول'}, {value: '/app/payments', label: 'پرداخت‌ها'}, {value: '/app/support', label: 'پشتیبانی'}, {value: '/app/notifications', label: 'اعلان‌ها'}, {value: '/app/profile', label: 'پروفایل'},
  ] },
  { key: 'broadcast.app_button', group: 'broadcasts', type: 'text', label: 'متن دکمه اختیاری اطلاعیه اپ', hint: 'در صورت خالی بودن و تعیین مقصد، خود کارت قابل لمس است.', default: '', public: true },
  { key: 'site.calendar', group: 'general', type: 'select', label: 'تقویم نمایش تاریخ', options: [{ value: 'jalali', label: 'شمسی' }, { value: 'gregorian', label: 'میلادی' }], default: 'jalali', public: true },
  { key: 'site.currency_label', group: 'general', type: 'text', label: 'واحد پول نمایشی', default: 'ریال', public: true },


  /* -------------------------------- landing -------------------------------- */
  { key: 'site.name_en', group: 'landing', type: 'text', label: 'نام لاتین برند', hint: 'زیر نام فارسی برند در کنار لوگو نمایش داده می‌شود (مثل takpishkhan). خالی یعنی نمایش داده نشود.', default: 'takpishkhan', public: true },
  { key: 'site.logo_url', group: 'landing', type: 'text', label: 'نشانی تصویر لوگو', hint: 'نشانی کامل تصویر لوگو (http/https) یا مسیر داخلی مثل /images/logo.png. اگر خالی باشد، از «شناسهٔ فایل لوگو» در تنظیمات عمومی استفاده می‌شود؛ و اگر آن هم خالی باشد نشان پیش‌فرض برند نمایش داده می‌شود.', default: '', public: true },
  { key: 'landing.hero_badge', group: 'landing', type: 'text', label: 'برچسب بالای عنوان اصلی', default: 'سامانهٔ هوشمند خدمات دولتی', public: true },
  { key: 'landing.hero_title', group: 'landing', type: 'text', label: 'عنوان بزرگ صفحهٔ اصلی', hint: 'خالی یعنی همان «نام سامانه» از تنظیمات عمومی. به این ترتیب با تغییر نام سامانه، عنوان صفحهٔ اصلی هم خودکار عوض می‌شود.', default: 'خدمات اداری را آنلاین، ساده و مطمئن انجام دهید', public: true },
  { key: 'landing.hero_subtitle', group: 'landing', type: 'text', label: 'زیرعنوان صفحهٔ اصلی', default: 'همراه شما در انجام امور اداری و خدمات دولتی', public: true },
  { key: 'landing.hero_text', group: 'landing', type: 'textarea', label: 'متن معرفی زیر عنوان', default: 'به‌سادگی درخواست خود را ثبت کنید و در کوتاه‌ترین زمان از خدمات دولتی بهره‌مند شوید؛ همهٔ مراحل، از ثبت تا تحویل، شفاف و قابل پیگیری است.', public: true },
  { key: 'landing.hero_slides', group: 'landing', type: 'json', label: 'اسلایدهای تصویر اصلی', hint: 'مدیریت اسلایدها از ویرایشگر اسلایدر صفحهٔ اصلی.', default: 'null', public: true },
  { key: 'landing.hero_slide_interval', group: 'landing', type: 'number', label: 'زمان تعویض اسلاید (ثانیه)', hint: 'بین ۴ تا ۳۰ ثانیه؛ در حالت کاهش حرکت، پخش خودکار فقط با انتخاب پخش توسط کاربر شروع می‌شود.', default: 7, min: 4, max: 30, public: true },
  { key: 'landing.hero_image_url', group: 'landing', type: 'text', label: 'تصویر اصلی (هیرو)', hint: 'نشانی کامل تصویر یا مسیر داخلی. خالی یعنی تصویر پیش‌فرض سامانه.', default: '', public: true },
  { key: 'landing.panel_hero_url', group: 'landing', type: 'text', label: 'تصویر بنر داشبورد مشتری', hint: 'بنر بالای داشبورد مشتری. خالی یعنی تصویر اصلی (هیرو) و اگر آن هم خالی باشد، بنر پیش‌فرض سامانه.', default: '', public: true },
  { key: 'landing.primary_cta_label', group: 'landing', type: 'text', label: 'متن دکمهٔ اصلی', default: 'ثبت درخواست خدمت', public: true },
  { key: 'landing.primary_cta_link', group: 'landing', type: 'text', label: 'پیوند دکمهٔ اصلی', hint: 'مسیر داخلی مثل /app/services یا نشانی کامل. مسیرهای داخل پنل برای مهمان ابتدا به صفحهٔ ورود می‌روند و پس از ورود همان‌جا ادامه می‌یابند.', default: '/app/services', public: true },
  { key: 'landing.secondary_cta_label', group: 'landing', type: 'text', label: 'متن دکمهٔ دوم', default: 'پیگیری درخواست', public: true },
  { key: 'landing.secondary_cta_link', group: 'landing', type: 'text', label: 'پیوند دکمهٔ دوم', hint: 'مسیر داخلی مثل /app/requests یا نشانی کامل. خالی یعنی دکمهٔ دوم نمایش داده نشود.', default: '/app/requests', public: true },
  { key: 'landing.features_title', group: 'landing', type: 'text', label: 'عنوان بخش «چرا ما؟»', hint: 'خالی یعنی: چرا «نام سامانه»؟', default: '', public: true },
  { key: 'landing.features', group: 'landing', type: 'json', label: 'ویژگی‌های بخش «چرا ما؟»', hint: 'آرایهٔ JSON از {icon,title,text}؛ آیکون‌ها از مجموعهٔ Lucide (مثل zap, shield-check, headset, heart-handshake, cpu, badge-check).', default: '[{"icon":"zap","title":"سرعت بالا","text":"ثبت و پیگیری درخواست در چند دقیقه، بدون مراجعهٔ غیرضروری."},{"icon":"shield-check","title":"امنیت پیشرفته","text":"مدارک و اطلاعات شما رمزنگاری‌شده و فقط در دسترس کارشناس مسئول است."},{"icon":"headset","title":"پشتیبانی قوی","text":"گفت‌وگوی زنده با دفتر و پاسخ‌گویی کارشناسان در ساعات کاری."},{"icon":"heart-handshake","title":"رضایت مشتریان","text":"شفافیت کامل هزینه و مراحل، از ثبت تا تحویل نهایی."},{"icon":"cpu","title":"مدیریت هوشمند","text":"ارجاع خودکار پرونده به کارشناس مناسب و یادآوری‌های به‌موقع."},{"icon":"badge-check","title":"رعایت استانداردها","text":"فرایندها مطابق ضوابط دفاتر پیشخوان دولت و قابل حسابرسی."}]', public: true },
  { key: 'landing.faq', group: 'landing', type: 'json', label: 'پرسش‌های متداول صفحهٔ اصلی', hint: 'آرایهٔ JSON از {q,a}. خالی بماند، بخش پرسش‌ها نمایش داده نمی‌شود.', default: "[{\"q\": \"چطور درخواست ثبت کنم؟\", \"a\": \"از دکمهٔ «ثبت درخواست خدمت» شروع کنید: خدمت را انتخاب کنید، فرم را پر کنید و مدارک را همان‌جا بارگذاری کنید. در پایان کد پیگیری می‌گیرید.\"}, {\"q\": \"وضعیت پرونده‌ام را از کجا ببینم؟\", \"a\": \"پس از ورود به حساب، فهرست درخواست‌ها مرحلهٔ فعلی هر پرونده، نام کارشناس و تاریخ‌های بعدی را نشان می‌دهد؛ همین اطلاعات را هم با اعلان و پیامک اطلاع می‌دهیم.\"}, {\"q\": \"چه مدارکی لازم است؟\", \"a\": \"هر خدمت در صفحهٔ خودش فهرست دقیق مدارک را می‌نویسد. اگر مدرکی کم باشد، وضعیت پرونده با ذکر همان مورد «در انتظار مدرک» می‌شود.\"}, {\"q\": \"هزینهٔ خدمت را کجا پرداخت کنم؟\", \"a\": \"هزینه پیش از شروع کار به‌صورت شفاف نشان داده می‌شود و می‌توانید آنلاین از کیف پول پرداخت کنید یا برای هماهنگی با دفتر تماس بگیرید.\"}, {\"q\": \"اگر اطلاعاتم اشتباه ثبت شده باشد؟\", \"a\": \"تا زمانی که پرونده در مرحلهٔ بررسی است، از صفحهٔ درخواست می‌توانید پیام بدهید یا اصلاح بخواهید؛ تغییرات با ثبت در سابقه انجام می‌شود.\"}]", public: true },
  { key: 'landing.show_stats', group: 'landing', type: 'boolean', label: 'نمایش نوار آمار در صفحهٔ اصلی', hint: 'تعداد خدمات و پرونده‌های تکمیل‌شده از دادهٔ واقعی سامانه خوانده می‌شود.', default: bool(true), public: true },
  { key: 'landing.timed_services_enabled', group: 'landing', type: 'boolean', label: 'نمایش بخش «فرصت‌های دارای مهلت مشخص» در صفحهٔ اصلی وب و اپ', hint: 'با خاموش‌کردن، این بخش هم در وب و هم در اپ اندروید پنهان می‌شود. تغییر از سرور اعمال می‌شود و نیازی به انتشار یا نصب دوبارهٔ اپ نیست.', default: bool(true), public: true },
  { key: 'landing.stat_customers', group: 'landing', type: 'text', label: 'عدد نمایشی «کاربران/مشتریان»', hint: 'خالی یعنی شمارش واقعی مشتریان ثبت‌نام‌شده. می‌توانید متن دلخواه مثل «+۵۰٬۰۰۰» بنویسید.', default: '', public: true },
  { key: 'landing.stat_customers_label', group: 'landing', type: 'text', label: 'برچسب آمار مشتریان', default: 'مشتری همراه', public: true },
  { key: 'landing.show_app_section', group: 'landing', type: 'boolean', label: 'نمایش بخش اپلیکیشن موبایل', default: bool(true), public: true },
  { key: 'landing.app_title', group: 'landing', type: 'text', label: 'عنوان بخش اپلیکیشن', hint: 'خالی یعنی: اپلیکیشن اندروید «نام سامانه».', default: '', public: true },
  { key: 'landing.app_text', group: 'landing', type: 'textarea', label: 'متن بخش اپلیکیشن', default: 'خدمات دولتی را همیشه و همه‌جا در دسترس داشته باشید؛ ثبت و پیگیری درخواست‌ها، مشاهدهٔ اعلان‌ها و مدیریت کیف پول از روی گوشی.', public: true },
  { key: 'landing.app_android_url', group: 'landing', type: 'text', label: 'نشانی ثابت دانلود مستقیم APK', hint: 'فایل APK فقط از سرور همین سامانه ارائه می‌شود. پس از هر انتشار، فایل روی سرور جایگزین می‌شود و این نشانی تغییر نمی‌کند.', default: '/downloads/pishkan-android-latest.apk', public: true, immutable: true },
  { key: 'landing.app_button_label', group: 'landing', type: 'text', label: 'متن دکمهٔ دانلود مستقیم', hint: 'مثلاً «دانلود مستقیم فایل».', default: 'دانلود مستقیم', public: true },
  { key: 'landing.app_bazaar_url', group: 'landing', type: 'url', label: 'پیوند کافه‌بازار', hint: 'نشانی صفحهٔ اپ در کافه‌بازار، مثل https://cafebazaar.ir/app/ir.example.app — خالی یعنی «به‌زودی».', default: '', public: true },
  { key: 'landing.app_myket_url', group: 'landing', type: 'url', label: 'پیوند مایکت', hint: 'نشانی صفحهٔ اپ در مایکت، مثل https://myket.ir/app/ir.example.app — خالی یعنی «به‌زودی».', default: '', public: true },
  { key: 'landing.app_coming_soon', group: 'landing', type: 'boolean', label: 'نمایش «به‌زودی» روی فروشگاه‌های بدون پیوند', hint: 'اگر خاموش باشد، دکمهٔ فروشگاهی که پیوند ندارد اصلاً نمایش داده نمی‌شود.', default: bool(true), public: true },
  { key: 'landing.mascot_url', group: 'landing', type: 'text', label: 'تصویر ربات پشتیبانی (ماسکات)', hint: 'در منوی پنل مشتری نمایش داده می‌شود. خالی یعنی تصویر پیش‌فرض سامانه.', default: '', public: true },
  { key: 'landing.announcements', group: 'broadcasts', type: 'json', label: 'اطلاعیه‌های داشبورد مشتری', hint: 'آرایهٔ JSON از {title, date, link}؛ در کارت «آخرین اطلاعیه‌ها»ی داشبورد مشتری نمایش داده می‌شود. اگر خالی باشد، اعلان‌های خود مشتری نشان داده می‌شوند.', default: '[]', public: true },
  { key: 'landing.custom_html', group: 'landing', type: 'textarea', label: 'HTML سفارشی صفحهٔ اصلی', hint: 'کد HTML خام که پیش از فوتر در صفحهٔ اصلی درج می‌شود (بنر، ویدیو، فرم خارجی و…). فقط اگر به کد آن مطمئن هستید استفاده کنید؛ اسکریپت‌ها نیز اجرا می‌شوند.', default: '', public: true },

  /* -------------------------------- domain -------------------------------- */
  { key: 'domain.primary', group: 'domain', type: 'text', label: 'دامنه اصلی', hint: 'بدون https و بدون اسلش پایانی. مثال: pishkhan.example.ir', default: '', public: true },
  { key: 'domain.api', group: 'domain', type: 'text', label: 'زیردامنه API', hint: 'اگر خالی باشد از مسیر /api روی همان دامنه استفاده می‌شود.', default: '', public: true },
  { key: 'domain.public_url', group: 'domain', type: 'url', label: 'نشانی عمومی سامانه', hint: 'برای ساخت لینک‌های مطلق (پیامک، ایمیل، اعلان) استفاده می‌شود.', default: '' },
  { key: 'domain.proxy_provider', group: 'domain', type: 'select', label: 'لایه Proxy / CDN', options: [{ value: 'none', label: 'بدون Proxy' }, { value: 'cloudflare', label: 'Cloudflare' }], default: 'cloudflare' },
  { key: 'domain.ssl_mode', group: 'domain', type: 'select', label: 'حالت SSL', hint: 'حالت Full (strict) توصیه می‌شود؛ هرگز Flexible را برای فرم‌های ورود انتخاب نکنید.', options: [{ value: 'full_strict', label: 'Full (strict) — توصیه‌شده' }, { value: 'full', label: 'Full' }, { value: 'flexible', label: 'Flexible (ناامن)' }], default: 'full_strict' },
  { key: 'domain.cloudflare_zone_id', group: 'domain', type: 'text', label: 'Cloudflare Zone ID', default: '' },
  { key: 'domain.cloudflare_api_token', group: 'domain', type: 'password', secret: true, label: 'Cloudflare API Token', hint: 'توکن با دسترسی Zone.DNS Edit. رمزنگاری‌شده ذخیره می‌شود.', default: '' },
  { key: 'domain.dns_target_ip', group: 'domain', type: 'text', label: 'IP سرور برای رکورد DNS', default: '', public: true },

  /* --------------------------------- auth --------------------------------- */
  { key: 'auth.customer_otp_enabled', group: 'auth', type: 'boolean', label: 'ورود مشتری با رمز یک‌بارمصرف', hint: 'ورود و ثبت‌نام مشتریان فقط با شماره موبایل و کد شش‌رقمی انجام می‌شود؛ این سیاست ثابت است.', default: bool(true), public: true, immutable: true },
  { key: 'auth.customer_password_enabled', group: 'auth', type: 'boolean', label: 'ورود مشتری با رمز عبور', hint: 'برای مشتریان غیرفعال و غیرقابل فعال‌سازی است؛ فقط ورود کارکنان و مدیران از رمز استفاده می‌کند.', default: bool(false), public: true, immutable: true },
  { key: 'auth.customer_combined_required', group: 'auth', type: 'boolean', label: 'ورود ترکیبی مشتری با رمز و پیامک (قدیمی)', hint: 'روش ورود ترکیبی برای مشتریان غیرفعال است؛ مشتریان فقط با کد شش‌رقمی موبایل وارد می‌شوند.', default: bool(false), immutable: true },
  { key: 'auth.customer_registration_open', group: 'auth', type: 'boolean', label: 'امکان ثبت‌نام عمومی مشتری', default: bool(true), public: true },
  { key: 'auth.customer_require_approval', group: 'auth', type: 'boolean', label: 'نیاز به تأیید حساب توسط دفتر', default: bool(false) },
  { key: 'auth.customer_require_mobile_verification', group: 'auth', type: 'boolean', label: 'الزام تأیید شماره موبایل برای حساب‌های رمز عبوری', default: bool(false) },
  { key: 'auth.staff_mfa_required', group: 'auth', type: 'boolean', label: 'الزام ورود دومرحله‌ای برای کارکنان', hint: 'برای نقش‌های مالی و مدیریتی توصیه می‌شود.', default: bool(false) },
  { key: 'auth.staff_sms_mfa_enabled', group: 'auth', type: 'boolean', label: 'اجازه انتخاب تأیید دومرحله‌ای پیامکی', hint: 'پیش‌فرض خاموش است؛ شماره باید تأیید شده و سرویس پیامک آماده باشد. برای این روش ورود با رمز عبور لازم است.', default: bool(false) },
  { key: 'auth.staff_otp_enabled', group: 'auth', type: 'boolean', label: 'ورود پیامکی کارکنان', hint: 'فقط پس از تأیید واقعی پیامک فعال کنید.', default: bool(false), public: true },
  { key: 'auth.staff_password_login', group: 'auth', type: 'boolean', critical: true, label: 'اجازه ورود کارکنان با رمز عبور', hint: 'غیرفعال‌کردن آن فقط با پیامک فعال و شماره موبایل ثبت‌شده مدیر مجاز است تا قفل‌شدن مدیر کل رخ ندهد.', default: bool(true) },
  { key: 'auth.password_min_length', group: 'auth', type: 'number', label: 'حداقل طول رمز عبور', default: 10, min: 8, max: 128 },
  { key: 'auth.password_require_mixed', group: 'auth', type: 'boolean', label: 'الزام ترکیب حرف و رقم در رمز عبور', default: bool(true) },
  { key: 'auth.max_login_attempts', group: 'auth', type: 'number', label: 'حداکثر تلاش ناموفق ورود', default: 5, min: 3, max: 20 },
  { key: 'auth.lockout_minutes', group: 'auth', type: 'number', label: 'مدت قفل حساب (دقیقه)', default: 15, min: 1, max: 1440 },
  { key: 'auth.session_ttl_hours', group: 'auth', type: 'number', label: 'مدت اعتبار نشست مشتریان (ساعت)', hint: 'پیش‌فرض ۱۶۸ ساعت (یک هفته)؛ برای دو هفته ۳۳۶ را وارد کنید. کاهش مدت، نشست‌های قبلی را نیز محدود می‌کند.', default: 168, min: 1, max: 8760 },
  { key: 'auth.staff_session_ttl_hours', group: 'auth', type: 'number', label: 'مدت اعتبار نشست کارکنان و مدیران (ساعت)', hint: 'حداکثر ۲۴ ساعت؛ پس از پایان مهلت ورود مجدد لازم است. کاهش مدت برای نشست‌های قبلی نیز اعمال می‌شود.', default: 24, min: 1, max: 24 },
  { key: 'auth.otp_ttl_seconds', group: 'auth', type: 'number', label: 'اعتبار کد یک‌بارمصرف (ثانیه)', default: 120, min: 60, max: 600 },
  { key: 'auth.otp_max_attempts', group: 'auth', type: 'number', label: 'حداکثر تلاش برای هر کد', default: 5, min: 2, max: 10 },
  { key: 'auth.otp_resend_seconds', group: 'auth', type: 'number', label: 'زمان انتظار ارسال مجدد (ثانیه)', default: 60, min: 30, max: 600 },
  { key: 'auth.otp_daily_limit', group: 'auth', type: 'number', label: 'حداکثر ارسال کد در روز برای هر شماره', default: 10, min: 3, max: 50 },
  { key: 'auth.allow_customer_password_reset', group: 'auth', type: 'boolean', label: 'بازیابی رمز مشتری با پیامک', hint: 'رمز عبور برای مشتریان استفاده نمی‌شود؛ بازیابی رمز مشتری غیرفعال است.', default: bool(false), immutable: true },

  /* -------------------------------- captcha -------------------------------- */
  { key: 'captcha.provider', group: 'captcha', type: 'select', label: 'ارائه‌دهنده کپچا', hint: 'Basic: پازل کشیدنی داخلی (رایگان، بدون وابستگی خارجی). Premium: سرویس تجاری خارجی. کپچای کارکنان همیشه فعال است.', options: [
    { value: 'basic_slider', label: 'Basic — پازل کشیدنی داخلی (رایگان)' },
    { value: 'arcaptcha', label: 'Premium — Arcaptcha (تجاری)' },
  ], default: 'basic_slider' },
  { key: 'captcha.customer_mode', group: 'captcha', type: 'select', label: 'سیاست کپچا برای مشتریان', hint: 'حالت پیشنهادی «فقط هنگام ریسک» است: در ورود عادی کپچا نمایش داده نمی‌شود و فقط در رفتار مشکوک فعال می‌شود.', options: [
    { value: 'risk', label: 'فقط هنگام رفتار مشکوک (پیشنهادی)' },
    { value: 'always', label: 'همیشه برای ورود مشتری' },
  ], default: 'risk' },
  { key: 'captcha.risk_fail_threshold', group: 'captcha', type: 'number', label: 'آستانه تلاش ناموفق برای فعال‌شدن کپچای مشتری', hint: 'تعداد تلاش ناموفق اخیر (شناسه/IP) در ۳۰ دقیقه که پس از آن کپچا برای ورود مشتری فعال می‌شود. مقدار کمتر حساس‌تر است.', default: 3, min: 2, max: 20 },
  { key: 'captcha.risk_velocity_threshold', group: 'captcha', type: 'number', label: 'آستانه نرخ تلاش برای فعال‌شدن کپچای مشتری', hint: 'تعداد تلاش ناموفق ورود از یک IP در ۱۰ دقیقه که نشانه رفتار غیرعادی محسوب می‌شود. مقدار کمتر حساس‌تر است.', default: 40, min: 10, max: 300 },
  { key: 'captcha.arcaptcha_site_key', group: 'captcha', type: 'text', label: 'Arcaptcha Site Key', hint: 'کلید سایت از داشبورد Arcaptcha. این مقدار عمومی است اما فقط در تنظیمات مدیریت نگهداری می‌شود.', default: '' },
  { key: 'captcha.arcaptcha_secret_key', group: 'captcha', type: 'password', secret: true, label: 'Arcaptcha Secret Key', hint: 'کلید محرمانه Arcaptcha. فقط در سرور ذخیره می‌شود و هرگز به مرورگر/لاگ ارسال نمی‌شود.', default: '' },

  /* ---------------------------------- sms --------------------------------- */
  { key: 'sms.enabled', group: 'sms', type: 'boolean', label: 'ارسال پیامک فعال باشد', default: bool(true) },
  { key: 'sms.push_enabled', group: 'notifications', type: 'boolean', label: 'اعلان لحظه‌ای (Push) روی گوشی/مرورگر کارکنان', hint: 'وقتی پروندهٔ تازه وارد صف آزاد می‌شود، کارشناسان واجد شرایط روی دستگاهشان اعلان می‌گیرند؛ هر کارمند از صفحهٔ صف آزاد آن را برای دستگاه خودش فعال می‌کند.', default: bool(true) },
  { key: 'sms.provider', group: 'sms', type: 'select', label: 'ارائه‌دهنده پیامک', options: [{ value: 'payam_resan', label: 'پیام‌رسان' }, { value: 'melipayamak', label: 'ملی پیامک (Melipayamak)' }, { value: 'console', label: 'شبیه‌ساز محیط توسعه' }], default: 'payam_resan' },
  { key: 'sms.payam_resan_api_key', group: 'sms', type: 'password', secret: true, label: 'کلید API پیام‌رسان', hint: 'فقط در سرور و به شکل رمزگذاری‌شده نگهداری می‌شود.', default: '' },
  { key: 'sms.payam_resan_sender', group: 'sms', type: 'text', label: 'خط ارسال پیام‌رسان', hint: 'برای اعلان متنی؛ در صورت خالی بودن، اگر حساب فقط یک خط داشته باشد خودکار انتخاب می‌شود.', default: '' },
  { key: 'sms.payam_resan_voice_fallback', group: 'sms', type: 'boolean', label: 'تماس صوتی جایگزین کد تأیید', hint: 'فقط پس از رد قطعی درخواست پیامک؛ خطاهای شبکه وضعیت نامشخص دارند و تکرار خودکار نمی‌شوند.', default: bool(true) },
  { key: 'sms.auth_mode', group: 'sms', type: 'select', label: 'روش احراز هویت', hint: '«نام کاربری و رمز» یا «کلید API» برای وب‌سرویس rest.payamak-panel.com؛ «کنسول» برای کنسول جدید ملی پیامک که توکن در نشانی درخواست می‌آید.', options: [{ value: 'credentials', label: 'نام کاربری و رمز عبور' }, { value: 'apikey', label: 'کلید API' }, { value: 'console', label: 'کنسول ملی پیامک (توکن API)' }], default: 'credentials' },
  { key: 'sms.username', group: 'sms', type: 'password', secret:true, label: 'نام کاربری ملی پیامک', default: '' },
  { key: 'sms.password', group: 'sms', type: 'password', secret: true, label: 'رمز عبور ملی پیامک', default: '' },
  { key: 'sms.api_key', group: 'sms', type: 'password', secret: true, label: 'کلید API ملی پیامک', default: '' },
  { key: 'sms.sender_line', group: 'sms', type: 'text', label: 'شماره خط ارسال', hint: 'برای ارسال با الگو لازم نیست؛ برای ارسال ساده الزامی است.', default: '' },
  { key: 'sms.base_url', group: 'sms', type: 'url', label: 'نشانی سرویس', hint: 'مقدار پیش‌فرض طبق مستندات رسمی؛ فقط در صورت تغییر سرویس ویرایش کنید.', default: 'https://rest.payamak-panel.com/api' },
  { key: 'sms.otp_template_id', group: 'sms', type: 'text', label: 'شناسه الگوی تأییدشده کد ورود', hint: 'الگو باید در پنل ملی پیامک تأیید شده باشد.', default: '' },
  { key: 'sms.otp_template_body', group: 'sms', type: 'text', label: 'متن الگوی کد ورود', hint: 'نام پارامتر کد را با همین متن مشخص کنید. مثال: کد ورود شما {0} است', default: 'کد ورود شما {0} است' },
  { key: 'sms.otp_param_name', group: 'sms', type: 'text', label: 'نام پارامتر کد در الگو', hint: 'مطابق الگوی ثبت‌شده در ملی پیامک.', default: '0' },
  { key: 'sms.notify_template_id', group: 'sms', type: 'text', label: 'شناسه الگوی پیامک عمومی', hint: 'برای هشدارهای امنیتی/عملیاتی گارد (۳ متغیر: نام سامانه، شدت، متن) و پیامک پشتیبان اعلان‌ها وقتی الگوی جدا ندارند. رویدادهای مشتریان و کارکنان در «الگوهای پیامک رویدادها» جداگانه تنظیم می‌شوند.', default: '' },
  { key: 'sms.urgent_recipients', group: 'sms', type: 'json', label: 'گیرندگان پیامک درخواست فوری', hint: 'انتخاب کارکنان در کارت الگوی درخواست فوری انجام می‌شود؛ مدیران فعال نیز دریافت می‌کنند.', default: '[]' },
  { key: 'sms.notify_enabled', group: 'notifications', type: 'boolean', label: 'ارسال پیامک اعلان رویدادها', default: bool(true) },
  { key: 'sms.daily_limit', group: 'sms', type: 'number', label: 'سقف ارسال روزانه سامانه', hint: 'برای جلوگیری از مصرف ناخواسته اعتبار.', default: 500, min: 1, max: 100000 },
  { key: 'sms.log_body', group: 'sms', type: 'boolean', label: 'ثبت متن پیامک در لاگ داخلی', hint: 'برای حریم خصوصی مشتریان بهتر است خاموش باشد.', default: bool(false) },
  { key: 'sms.test_recipient', group: 'sms', type: 'tel', label: 'شماره مقصد پیامک آزمایشی', default: '' },

  /* ------------------------- اعلان لحظه‌ای موبایل (FCM) ------------------------- */
  // The credentials live here rather than in .env so an operator can switch
  // them from the admin panel without restarting on the Windows install, where
  // editing an env file is the hardest step in the whole product.
  { key: 'push.fcm_enabled', group: 'notifications', type: 'boolean', label: 'ارسال اعلان لحظه‌ای به گوشی مشتریان (Firebase)', hint: 'وقتی خاموش باشد، اپ همچنان با بررسی دوره‌ای اعلان می‌گیرد ولی وقتی بسته یا در حالت خواب باشد ممکن است دیر برسد. برای «اعلان وقتی برنامه بسته است» این گزینه باید روشن و کلید حساب سرویس وارد شده باشد.', default: bool(false) },
  { key: 'push.fcm_service_account', group: 'notifications', type: 'textarea', secret: true, label: 'کلید حساب سرویس Firebase (فایل JSON)', hint: 'محتوای کامل فایل JSON حساب سرویس را اینجا بچسبانید. رمزنگاری‌شده ذخیره می‌شود و هرگز به گوشی یا مرورگر فرستاده نمی‌شود. در Firebase Console ← Project settings ← Service accounts ← Generate new private key. برای احراز هویت باید در پروژه‌ای باشد که اپ اندروید در آن ثبت شده است.', default: '' },
  { key: 'push.fcm_endpoint', group: 'notifications', type: 'url', label: 'نشانی سرویس ارسال (فقط برای آزمایش)', hint: 'خالی بگذارید تا از سرویس رسمی گوگل استفاده شود. فقط برای آزمون با سرور تقلبی یا واسط داخلی.', default: '' },
  { key: 'push.apns_enabled', group: 'notifications', type: 'boolean', label: 'ارسال اعلان لحظه‌ای به آیفون (APNs)', hint: 'مستقیم از اپل، بدون واسطهٔ Firebase. به کلید .p8 و شناسه‌های تیم/کلید و Bundle ID نیاز دارد.', default: bool(false) },
  { key: 'push.apns_team_id', group: 'notifications', type: 'text', label: 'شناسهٔ تیم اپل (Team ID)', hint: 'در Apple Developer ← Membership.', default: '' },
  { key: 'push.apns_key_id', group: 'notifications', type: 'text', label: 'شناسهٔ کلید APNs (Key ID)', hint: 'در Apple Developer ← Keys، کلیدی با قابلیت Apple Push Notifications.', default: '' },
  { key: 'push.apns_key_p8', group: 'notifications', type: 'textarea', secret: true, label: 'کلید احراز هویت APNs (فایل .p8)', hint: 'محتوای کامل فایل .p8 شامل خطوط BEGIN/END. رمزنگاری‌شده ذخیره می‌شود و هرگز به کلاینت نمی‌رود. اپل اجازهٔ دانلود مجدد این فایل را نمی‌دهد؛ نسخهٔ پشتیبان نگه دارید.', default: '' },
  { key: 'push.apns_bundle_id', group: 'notifications', type: 'text', label: 'Bundle ID اپ آیفون', hint: 'همان شناسه‌ای که در Xcode ثبت شده است؛ APNs موضوع (topic) اعلان را از آن می‌سازد.', default: '' },
  { key: 'push.apns_environment', group: 'notifications', type: 'select', label: 'محیط APNs', options: [{ value: 'production', label: 'production' }, { value: 'sandbox', label: 'sandbox' }], default: 'production' },

  /* --------------------------- Pushy (pushy.me) --------------------------- */
  // The transport for phones inside a network where Google is unreachable. The
  // app asks for a Pushy token only when Firebase gave it none, so one phone is
  // never on both networks at once.
  { key: 'push.pushy_enabled', group: 'notifications', type: 'boolean', label: 'ارسال از مسیر Pushy (گوشی‌هایی که به گوگل دسترسی ندارند)', hint: 'وقتی روشن باشد، گوشی‌هایی که توکن Firebase نمی‌گیرند از شبکهٔ Pushy اعلان لحظه‌ای می‌گیرند. کلید محرمانه هم لازم است. بدون این گزینه، همان گوشی‌ها اعلان را با تأخیر از داخل برنامه می‌گیرند.', default: bool(false) },
  { key: 'push.pushy_secret_key', group: 'notifications', type: 'password', secret: true, label: 'Secret API Key پوشی', hint: 'در pushy.me ← داشبورد اپ ← API Authentication. رمزنگاری‌شده ذخیره می‌شود و هرگز به گوشی، مرورگر، لاگ یا پاسخ API نمی‌رود. اگر این کلید جایی منتشر شده باشد، در داشبورد پوشی کلید تازه بسازید.', default: '' },
  { key: 'push.pushy_app_id', group: 'notifications', type: 'text', label: 'App ID پوشی', hint: 'شناسهٔ عمومی اپ در پوشی؛ در اپ اندروید/آیفون و وب برای گرفتن توکن استفاده می‌شود. مقدار محرمانه نیست.', default: '6b3532627ca47b382f255b81', public: true },
  { key: 'push.pushy_endpoint', group: 'notifications', type: 'url', label: 'نشانی API پوشی (فقط برای آزمایش)', hint: 'خالی بگذارید تا از https://api.pushy.me استفاده شود. فقط برای آزمون با سرور تقلبی.', default: '' },

  /* --------------------- چندمسیره بودن ارسال (resilience) --------------------- */
  // One channel is never enough here: FCM is geo-restricted for some devices,
  // vendor ROMs kill background work, and a LAN-only office has no outbound
  // internet at all. Each switch below is one independent path from the server to
  // the same person; the device decides which one it answers on, and the first
  // answer is the only one that shows (see notification_acks).
  { key: 'push.live_enabled', group: 'notifications', type: 'boolean', label: 'اتصال زنده به سرور (جایگزین داخلی فایربیس)', hint: 'اپ و پنل‌ها یک اتصال باز به همین سرور نگه می‌دارند و اعلان را بلافاصله از آن می‌گیرند — بدون گوگل، بدون فیلترشکن و بدون سرویس سوم. وقتی اعلان «کارشناسان آنلاین» در اپ روشن باشد (پیش‌فرض)، حتی با بسته‌بودن برنامه هم همین اتصال باز می‌ماند؛ اگر آن اعلان سواب شود یا فایربیس سالم باشد، فایربیس و بررسی دوره‌ای (~۳ دقیقه) کفِ اطمینان‌اند.', default: bool(true), public: true },
  { key: 'push.retry_enabled', group: 'notifications', type: 'boolean', label: 'تلاش دوباره تا رسیدن اعلان', hint: 'اگر هیچ دستگاهی رسیدن اعلان را تأیید نکرد، سرور چند بار دیگر (با فاصلهٔ فزاینده) تلاش می‌کند. وقتی دستگاهی تأیید بفرستد، تلاش‌های بقیهٔ مسیرها متوقف می‌شود تا اعلان تکراری ساخته نشود.', default: bool(true) },
  { key: 'push.sms_fallback_enabled', group: 'notifications', type: 'boolean', label: 'پیامک پشتیبان وقتی اعلان نرسید', hint: 'برای اعلان‌های مهم و فوری؛ تنها وقتی پیامک می‌رود که هیچ‌یک از مسیرهای اعلان تا مهلت تعیین‌شده تأیید نگرفته باشند. هزینهٔ پیامک را در نظر بگیرید.', default: bool(false) },
  { key: 'push.sms_fallback_after_min', group: 'notifications', type: 'number', label: 'مهلت پیامک پشتیبان (دقیقه)', hint: 'چند دقیقه پس از ارسال اعلان، اگر تأییدی به دست سرور نرسیده بود، پیامک می‌رود.', default: 45, min: 5, max: 720 },
  { key: 'push.sms_fallback_template_id', group: 'notifications', type: 'text', label: 'کد الگوی پیامک پشتیبان', hint: 'برای ملی‌پیامک الگوی تأییدشدهٔ تک‌متغیره لازم است و متن اعلان در متغیر قرار می‌گیرد؛ از الگوی ورود استفاده نکنید. پیامک پشتیبان عمومی در پیام‌رسان فعلاً غیرفعال است.', default: '' },
  // Legacy key retained for existing installations; event switches supersede it.
  { key: 'push.sms_fallback_kinds', group: 'notifications', type: 'text', label: 'فیلتر شدت قدیمی (بدون اثر)', hint: 'به جای این گزینه، رویدادهای پیامک پشتیبان را انتخاب کنید.', default: 'error,warning' },
  ...SMS_FALLBACK_EVENTS.map(({ code, title }): SettingDef => ({ key: `push.sms_fallback_event_${code}`, group: 'notifications', type: 'boolean', label: title, hint: 'فقط اگر رسید اعلان تا پایان مهلت ثبت نشود.', default: false })),
  { key: 'push.relay_enabled', group: 'notifications', type: 'boolean', label: 'ارسال هم‌زمان به درگاه اعلان دیگری (وب‌هوک)', hint: 'برای دفتری که سرویس اعلان ایرانی (پوشه، نجوا، چشمک) یا سرور نوتیفیکیشن خودش را خریده است: هر اعلان، یک‌بار، با یک POST به نشانی زیر هم به آن سرویس داده می‌شود تا آن سرویس به همان دستگاه برساند. SDK سمت گوشی را همان سرویس می‌دهد؛ سمت ما آماده است.', default: bool(false) },
  { key: 'push.relay_url', group: 'notifications', type: 'url', label: 'نشانی وب‌هوک سرویس اعلان', hint: 'مثال https://push.office.example/pishkan — سرور شما باید {"title","body","link","userIds"} را بپذیرد. توضیح کامل در docs/PUSH-NOTIFICATIONS-FA.md', default: '' },
  { key: 'push.relay_key', group: 'notifications', type: 'textarea', secret: true, label: 'کلید وب‌هوک (Bearer)', hint: 'اگر سرویس اعلان شما کلید می‌خواهد. رمزنگاری‌شده ذخیره می‌شود و به هیچ کلاینتی فرستاده نمی‌شود.', default: '' },

  /* --------------------------------- email --------------------------------
   * WIRED: `modules/email/provider.ts` sends through SMTP (nodemailer) and every
   * attempt lands in `email_logs`. The channel is registered in
   * `modules/notifications/delivery.ts` (`CHANNELS`) and reported by
   * `/api/notifications/status` as `emailEnabled`. With no host configured the
   * provider is the honest `console` development transport.
   *
   * `tests/notification-egress.test.ts` still enforces the two-way rule: a key
   * read by code must not carry an «unwired» marker, and an unread key must.
   */
  { key: 'email.enabled', group: 'email', type: 'boolean', label: 'ارسال ایمیل فعال باشد', hint: 'کلید اصلی همهٔ ایمیل‌های سامانه (بازیابی رمز، تأیید ایمیل، اعلان‌ها). بدون هاست SMTP، ارسال در حالت شبیه‌ساز توسعه انجام می‌شود.', default: bool(false) },
  { key: 'email.host', group: 'email', type: 'text', label: 'هاست SMTP', hint: 'مثلاً mail.example.ir یا smtp.gmail.com. خالی = شبیه‌ساز توسعه (بدون ارسال واقعی).', default: '' },
  { key: 'email.port', group: 'email', type: 'number', label: 'پورت SMTP', hint: 'معمولاً 587 (STARTTLS) یا 465 (TLS مستقیم).', default: 587, min: 1, max: 65535 },
  { key: 'email.secure', group: 'email', type: 'boolean', label: 'اتصال امن مستقیم (TLS/465)', hint: 'برای پورت 465 روشن و برای 587 خاموش بگذارید؛ در 587 ارتقا به TLS خودکار انجام می‌شود.', default: bool(false) },
  { key: 'email.user', group: 'email', type: 'text', label: 'نام کاربری SMTP', hint: 'معمولاً همان نشانی ایمیل فرستنده.', default: '' },
  { key: 'email.password', group: 'email', type: 'password', secret: true, label: 'رمز عبور SMTP', hint: 'برای Gmail باید «App Password» باشد، نه رمز اصلی حساب.', default: '' },
  { key: 'email.from_name', group: 'email', type: 'text', label: 'نام فرستنده', default: 'دفتر پیشخوان' },
  { key: 'email.from_address', group: 'email', type: 'email', label: 'ایمیل فرستنده', hint: 'مثلاً no-reply@example.ir — باید اجازهٔ ارسال از آن را داشته باشید.', default: '' },
  { key: 'email.password_reset_enabled', group: 'email', type: 'boolean', label: 'بازیابی رمز کارکنان با لینک ایمیل', hint: 'برای کارکنان و مدیران؛ لینک یک‌بارمصرف ۳۰ دقیقه‌ای. مشتریان فقط با کد موبایل وارد می‌شوند.', default: bool(true) },
  { key: 'email.verification_enabled', group: 'email', type: 'boolean', label: 'تأیید ایمیل با کد/لینک', hint: 'کاربر از پروفایل خود درخواست تأیید می‌دهد.', default: bool(true) },
  { key: 'email.staff_welcome', group: 'email', type: 'boolean', label: 'ایمیل خوش‌آمد به کارمند تازه', hint: 'هنگام ساخت حساب کارمند دارای ایمیل، لینک تعیین رمز شخصی ارسال می‌شود.', default: bool(true) },
  { key: 'email.notify_new_request', group: 'notifications', type: 'boolean', label: 'ایمیل هنگام ثبت درخواست جدید', default: bool(true) },
  { key: 'email.notify_status_change', group: 'notifications', type: 'boolean', label: 'ایمیل هنگام تغییر وضعیت پرونده', default: bool(true) },
  { key: 'email.notify_payment', group: 'notifications', type: 'boolean', label: 'ایمیل هنگام پرداخت', default: bool(true) },
  { key: 'email.notify_tickets', group: 'notifications', type: 'boolean', label: 'ایمیل رویدادهای تیکت پشتیبانی', hint: 'ثبت تیکت و پاسخ تازه؛ هر کاربر می‌تواند دریافت را برای خودش خاموش کند.', default: bool(true) },
  { key: 'email.notify_security', group: 'notifications', type: 'boolean', label: 'ایمیل هشدارهای امنیتی و پایش', hint: 'هشدارهای گارد و پایش برای مدیران.', default: bool(true) },
  { key: 'email.daily_limit', group: 'email', type: 'number', label: 'سقف ارسال ایمیل روزانه', hint: 'برای جلوگیری از ارسال ناخواستهٔ انبوه.', default: 500, min: 1, max: 100000 },
  /* Organizational mail server (docker-mailserver) — provisioned on the VPS in
   * the install phase by `pishkan-mail`. The domain is the suffix for every
   * mailbox the admin creates (admin@<domain>). See docs/EMAIL-ORGANIZATIONAL-FA.md. */
  { key: 'mail.domain', group: 'email', type: 'text', label: 'دامنهٔ ایمیل سازمانی', hint: 'پسوند صندوق‌های سازمانی، مثلاً office.ir. باید رکوردهای MX/SPF/DKIM آن در DNS تنظیم شده باشد.', default: '' },
  { key: 'mail.hostname', group: 'email', type: 'text', label: 'نام میزبان ایمیل', hint: 'زیردامنهٔ سرور ایمیل، پیش‌فرض mail (یعنی mail.office.ir).', default: 'mail' },
  { key: 'email.log_body', group: 'email', type: 'boolean', label: 'ثبت متن ایمیل در لاگ داخلی', hint: 'برای حریم خصوصی بهتر است خاموش باشد؛ لینک‌های یک‌بارمصرف داخل متن هستند.', default: bool(false) },
  { key: 'email.test_recipient', group: 'email', type: 'email', label: 'ایمیل مقصد آزمایشی', hint: 'دکمهٔ «ارسال ایمیل آزمایشی» به این نشانی می‌فرستد.', default: '' },

  /* -------------------------------- security ------------------------------- */
  { key: 'security.force_https', group: 'security', type: 'boolean', label: 'اجبار HTTPS', hint: 'درخواست‌های HTTP به HTTPS هدایت می‌شوند.', default: bool(true) },
  { key: 'security.hsts', group: 'security', type: 'boolean', label: 'فعال‌سازی HSTS', default: bool(true) },
  { key: 'security.trust_proxy', group: 'security', type: 'boolean', label: 'اعتماد به هدرهای Proxy', hint: 'در پشت Nginx/Cloudflare باید فعال باشد.', default: bool(true) },
  { key: 'security.bind_session_to_ip', group: 'security', type: 'boolean', label: 'اتصال نشست به IP', hint: 'امنیت بیشتر، اما برای کاربران موبایل با IP متغیر آزاردهنده است.', default: bool(false) },
  { key: 'security.max_sessions_per_user', group: 'security', type: 'number', label: 'حداکثر نشست همزمان هر کاربر', hint: 'وقتی تعداد نشست‌های فعال از این عدد عبور کند، قدیمی‌ترین نشست‌ها بسته می‌شوند.', default: 10, min: 1, max: 50 },
  { key: 'security.audit_retention_days', group: 'security', type: 'number', label: 'نگهداری تاریخچه عملیات (روز)', default: 365, min: 30, max: 3650 },
  { key: 'security.admin_ip_allowlist', group: 'security', type: 'text', label: 'محدودسازی IP پنل مدیر', hint: 'IPها با کاما جدا شوند؛ خالی یعنی بدون محدودیت.', default: '' },
  { key: 'security.require_mfa_finance', group: 'security', type: 'boolean', label: 'الزام ورود دومرحله‌ای برای نقش‌های مالی', default: bool(false) },
  { key: 'security.password_expiry_days', group: 'security', type: 'number', label: 'انقضای رمز عبور کارکنان (روز)', hint: 'صفر یعنی بدون انقضا.', default: 0, min: 0, max: 365 },
  { key: 'security.content_security_policy', group: 'security', type: 'textarea', label: 'سیاست CSP', hint: 'خالی یعنی مقدار پیش‌فرض امن سامانه.', default: '' },

  /* -------------------------------- services ------------------------------- */
  { key: 'services.accepting_requests', group: 'services', type: 'boolean', label: 'پذیرش درخواست به‌صورت سراسری', hint: 'خاموش کردن این گزینه فقط نمایش کاتالوگ را حفظ می‌کند.', default: bool(true), public: true },
  { key: 'services.auto_assign', group: 'services', type: 'boolean', label: 'ارجاع خودکار فوری به کارشناس', hint: 'خاموش (پیش‌فرض): پرونده وارد «صف آزاد» می‌شود تا کارشناس واجد شرایط خودش آن را بپذیرد؛ اگر تا موعد واگذاری اجباری پذیرفته نشد سیستم آن را خودکار ارجاع می‌دهد. روشن: همان لحظهٔ ثبت به بهترین کارشناس ارجاع می‌شود.', default: bool(false) },
  { key: 'services.auto_assign_strategy', group: 'services', type: 'select', label: 'سازوکار ارجاع', options: [{ value: 'round_robin', label: 'نوبتی بین کارشناسان واجد شرایط' }, { value: 'least_loaded', label: 'کمترین بار کاری' }, { value: 'fixed', label: 'کارشناس ثابت هر خدمت' }, { value: 'queue', label: 'صف انتظار برای مدیر' }], default: 'least_loaded' },
  { key: 'services.max_active_cases_per_staff', group: 'services', type: 'number', label: 'حداکثر پرونده فعال هر کارشناس', default: 20, min: 1, max: 500 },
  { key: 'services.require_document_approval', group: 'services', type: 'boolean', label: 'الزام تأیید مدارک پیش از پیشروی پرونده', default: bool(true) },
  { key: 'services.allow_custom_services', group: 'services', type: 'boolean', label: 'اجازه ایجاد خدمت اختصاصی توسط کارکنان مجاز', default: bool(true) },
  { key: 'services.custom_offer_expiry_hours', group: 'services', type: 'number', label: 'اعتبار پیشنهاد خدمت اختصاصی (ساعت)', default: 72, min: 1, max: 720 },
  { key: 'services.request_number_prefix', group: 'services', type: 'text', label: 'پیشوند شماره پیگیری', default: 'PK' },
  { key: 'services.notify_customer_status', group: 'notifications', type: 'boolean', label: 'اطلاع‌رسانی تغییر وضعیت به مشتری', default: bool(true) },
  { key: 'services.auto_close_completed_days', group: 'services', type: 'number', label: 'بستن خودکار پرونده تکمیل‌شده پس از (روز)', hint: 'صفر یعنی غیرفعال.', default: 0, min: 0, max: 90 },
  { key: 'services.default_payment_methods', group: 'services', type: 'json', label: 'روش‌های پرداخت پیش‌فرض خدمات', hint: 'آرایه JSON از online, cash, pos, transfer', default: '["online","cash","pos"]' },
  { key: 'services.default_estimated_days', group: 'services', type: 'number', label: 'زمان تخمینی پیش‌فرض (روز کاری)', default: 3, min: 1, max: 90 },
  { key: 'services.show_prices_publicly', group: 'services', type: 'boolean', label: 'نمایش هزینه‌ها در کاتالوگ عمومی', default: bool(true), public: true },
  { key: 'services.catalog_notice', group: 'services', type: 'textarea', label: 'یادداشت بالای کاتالوگ خدمات', hint: 'توضیح کوتاه بالای فهرست خدمات؛ اطلاعات هر خدمت قطعی و نهایی است.', default: 'فهرست خدمات را ببینید، شرایط و مدارک هر خدمت را بررسی کنید و درخواست خود را آنلاین ثبت کنید.', public: true },

  /* ------------------------------- accounting ------------------------------ */
  { key: 'accounting.online_payment_enabled', group: 'payments', type: 'boolean', label: 'پرداخت آنلاین (تنظیم قدیمی)', hint: 'برای سازگاری داده‌های نصب قبلی نگه داشته شده؛ مدیریت پرداخت از گروه «درگاه‌های پرداخت» انجام می‌شود.', default: bool(false), hidden: true },
  { key: 'accounting.cash_payment_enabled', group: 'accounting', type: 'boolean', label: 'ثبت پرداخت حضوری (منسوخ — حذف شد)', hint: 'از نسخه ۱٫۳ روش‌های نقدی/کارت‌خوان/حواله از گردش پرداخت مشتری حذف شده‌اند و این کلید دیگر اثری ندارد. داده‌های تاریخی حفظ می‌شوند.', default: bool(false) },
  { key: 'accounting.gateway', group: 'payments', type: 'select', label: 'درگاه قدیمی', options: [{ value: 'none', label: 'بدون درگاه' }, { value: 'sandbox', label: 'شبیه‌ساز' }, { value: 'zarinpal', label: 'زرین‌پال' }], default: 'none', hidden: true },
  { key: 'accounting.gateway_merchant_id', group: 'payments', type: 'password', secret: true, label: 'شناسه پذیرنده قدیمی', default: '', hidden: true },
  { key: 'accounting.gateway_api_key', group: 'payments', type: 'password', secret: true, label: 'کلید API قدیمی (استفاده نمی‌شود)', default: '', hidden: true },
  { key: 'accounting.gateway_sandbox', group: 'payments', type: 'boolean', label: 'حالت آزمایشی قدیمی', default: bool(true), hidden: true },
  { key: 'accounting.gateway_callback_url', group: 'payments', type: 'url', label: 'Callback قدیمی', default: '', hidden: true },
  { key: 'accounting.gateway_timeout_seconds', group: 'payments', type: 'number', label: 'Timeout قدیمی', default: 15, min: 5, max: 60, hidden: true },
  { key: 'accounting.gateway_health_check', group: 'payments', type: 'boolean', label: 'بررسی وضعیت درگاه قدیمی', default: bool(true), hidden: true },
  { key: 'payments.enabled', group: 'payments', type: 'boolean', label: 'فعال‌بودن پرداخت آنلاین', hint: 'با خاموش‌کردن، پرداخت درگاهی در وب و اپ متوقف می‌شود؛ پرداخت کیف پول تابع تنظیم مستقل آن است.', default: bool(false), critical: true },
  { key: 'payments.selection_mode', group: 'payments', type: 'select', label: 'انتخاب درگاه توسط مشتری', hint: 'در حالت خودکار، سامانه به‌ترتیب اولویت درگاه‌ها را امتحان می‌کند و فقط در خطای قطعی شروع به درگاه بعدی می‌رود؛ خطای مبهم شبکه باعث fallback نمی‌شود تا پرداخت تکراری ساخته نشود.', options: [{ value: 'automatic', label: 'انتخاب خودکار و تلاش جایگزین امن' }, { value: 'customer_choice', label: 'انتخاب توسط مشتری (وقتی چند درگاه آماده است)' }], default: 'automatic' },
  { key: 'payments.provider_order', group: 'payments', type: 'json', label: 'ترتیب اولویت درگاه‌ها', hint: 'آرایه JSON از کدها؛ نمونه: ["zarinpal","zibal"]. برای حالت خودکار، اولویت تلاش را تعیین می‌کند.', default: '["zarinpal","zibal","sandbox"]' },
  { key: 'payments.callback_base_url', group: 'payments', type: 'url', label: 'نشانی عمومی Callback درگاه‌ها', hint: 'نشانی HTTPS عمومی همین API که درگاه‌ها به آن بازمی‌گردند؛ اگر خالی باشد API_URL و سپس تنظیم قدیمی ZARINPAL_CALLBACK_BASE_URL استفاده می‌شود.', default: '', critical: true },
  { key: 'payments.timeout_seconds', group: 'payments', type: 'number', label: 'مهلت پاسخ درگاه (ثانیه)', default: 15, min: 5, max: 60 },
  { key: 'payments.zarinpal.enabled', group: 'payments', type: 'boolean', label: 'فعال‌سازی زرین‌پال', default: bool(false) },
  { key: 'payments.zarinpal.merchant_id', group: 'payments', type: 'password', secret: true, label: 'زرین‌پال — شناسه پذیرنده (Merchant ID)', hint: 'شناسه پذیرنده زرین‌پال؛ رمزنگاری‌شده ذخیره می‌شود.', default: '' },
  { key: 'payments.zarinpal.sandbox', group: 'payments', type: 'boolean', label: 'زرین‌پال — حالت آزمایشی', hint: 'در حالت روشن به محیط آزمایشی زرین‌پال وصل می‌شود.', default: bool(true) },
  { key: 'payments.zibal.enabled', group: 'payments', type: 'boolean', label: 'فعال‌سازی زیبال', default: bool(false) },
  { key: 'payments.zibal.merchant', group: 'payments', type: 'password', secret: true, label: 'زیبال — شناسه پذیرنده (Merchant)', hint: 'برای آزمون می‌توانید از merchant برابر zibal طبق مستند رسمی استفاده کنید؛ برای دریافت وجه واقعی شناسه پذیرنده خود را وارد کنید.', default: '' },
  { key: 'payments.internal_sandbox.enabled', group: 'payments', type: 'boolean', label: 'فعال‌سازی شبیه‌ساز داخلی', hint: 'فقط در محیط غیرعملیاتی در دسترس است؛ در production همیشه مسدود می‌ماند.', default: bool(false) },
  { key: 'payments.legacy_migrated', group: 'payments', type: 'boolean', label: 'وضعیت انتقال تنظیمات قدیمی', default: bool(false), hidden: true },
  { key: 'accounting.tax_percent', group: 'accounting', type: 'number', label: 'درصد مالیات بر ارزش افزوده', default: 0, min: 0, max: 50 },
  { key: 'accounting.office_share_percent', group: 'accounting', type: 'number', label: 'سهم دفتر از مبلغ خدمت (درصد)', hint: 'برای گزارش سود عملیاتی؛ مابقی سهم سازمان متولی در نظر گرفته می‌شود.', default: 100, min: 0, max: 100 },
  { key: 'accounting.invoice_prefix', group: 'accounting', type: 'text', label: 'پیشوند شماره فاکتور', default: 'INV' },
  { key: 'accounting.allow_refund', group: 'accounting', type: 'boolean', label: 'امکان بازپرداخت', default: bool(true) },
  { key: 'accounting.refund_window_days', group: 'accounting', type: 'number', label: 'مهلت بازپرداخت (روز)', default: 7, min: 0, max: 90 },
  { key: 'accounting.revenue_recognition', group: 'accounting', type: 'select', label: 'مبنای شناسایی درآمد', options: [{ value: 'on_payment', label: 'هنگام پرداخت (نقدی)' }, { value: 'on_invoice', label: 'هنگام صدور فاکتور (تعهدی)' }], default: 'on_payment' },
  { key: 'accounting.fiscal_year_start_month', group: 'accounting', type: 'number', label: 'ماه شروع سال مالی (شمسی)', default: 1, min: 1, max: 12 },
  { key: 'accounting.min_online_payment', group: 'accounting', type: 'number', label: 'حداقل مبلغ پرداخت آنلاین (ریال)', default: 10000, min: 0, max: 100000000 },

  /* -------------------------------- workforce ------------------------------ */
  { key: 'workforce.week_starts_on', group: 'workforce', type: 'number', label: 'روز شروع هفته (۰=شنبه)', default: 0, min: 0, max: 6 },
  { key: 'workforce.late_grace_minutes', group: 'workforce', type: 'number', label: 'مهلت تأخیر مجاز (دقیقه)', default: 10, min: 0, max: 120 },
  { key: 'workforce.attendance_required', group: 'workforce', type: 'boolean', label: 'ثبت حضور و غیاب الزامی است', default: bool(true) },
  { key: 'workforce.allow_self_checkin', group: 'workforce', type: 'boolean', label: 'ثبت ورود و خروج توسط خود کارمند', default: bool(true) },
  { key: 'workforce.shift_swap_requires_approval', group: 'workforce', type: 'boolean', label: 'تأیید مدیر برای تغییر شیفت', default: bool(true) },
  { key: 'workforce.max_weekly_hours', group: 'workforce', type: 'number', label: 'حداکثر ساعات کاری هفتگی', default: 44, min: 1, max: 100 },
  { key: 'workforce.default_shift_capacity', group: 'workforce', type: 'number', label: 'ظرفیت پیش‌فرض هر شیفت', default: 10, min: 1, max: 200 },
  { key: 'workforce.force_assign_enabled', group: 'workforce', type: 'boolean', label: 'واگذاری اجباری پرونده‌های پذیرفته‌نشده', hint: 'اگر تا بخشی از زمان برآوردشده کسی پرونده را از صف برندارد، سیستم آن را خودکار به یک کارمند آزاد واگذار می‌کند.', default: bool(true) },
  { key: 'workforce.force_assign_ratio', group: 'workforce', type: 'number', label: 'نسبت زمان برای واگذاری اجباری (درصد)', hint: 'مثلاً ۶۶ یعنی وقتی دو سوم زمان برآوردی خدمت سپری شد. مقدار در لحظه ثبت درخواست قطعی می‌شود.', default: 66, min: 10, max: 100 },
  { key: 'workforce.waiting_case_weight', group: 'workforce', type: 'number', label: 'وزن ظرفیت پروندهٔ منتظر مشتری/سازمان (درصد)', hint: 'در محاسبهٔ «بار کاری» کارشناس، پرونده‌ای که منتظر مشتری یا پاسخ سازمان است این درصد از یک پروندهٔ فعال حساب می‌شود؛ مسئولیت پیگیری‌اش باقی می‌ماند اما کل ظرفیت را نمی‌گیرد.', default: 25, min: 0, max: 100 },
  { key: 'workforce.online_window_minutes', group: 'workforce', type: 'number', label: 'پنجرهٔ «آنلاین بودن» برای واگذاری خودکار (دقیقه)', hint: 'در واگذاری اجباری/خودکار، کارمندی که بیش از این مدت در سامانه فعالیت نداشته کنار گذاشته می‌شود تا پرونده به فرد غایب نرسد. صفر یعنی غیرفعال. پذیرش دستی از صف آزاد همیشه ممکن است.', default: 120, min: 0, max: 1440 },
  { key: 'workforce.followup_reminder_enabled', group: 'workforce', type: 'boolean', label: 'یادآوری خودکار پیگیری پرونده‌های منتظر', hint: 'وقتی پرونده‌ای مدت زیادی منتظر مشتری یا سازمان می‌ماند، سیستم روزانه به کارشناس مسئول (و در صورت انتظار از مشتری، به خود مشتری) یادآوری می‌کند.', default: bool(true) },
  { key: 'workforce.followup_after_hours', group: 'workforce', type: 'number', label: 'آستانهٔ یادآوری پیگیری (ساعت بدون تغییر)', default: 24, min: 1, max: 720 },
  { key: 'workforce.auto_assign_on_shift', group: 'workforce', type: 'boolean', label: 'فقط کارشناسان حاضر در شیفت ارجاع بگیرند', hint: 'برای دفتر تازه‌راه‌اندازی‌شده خاموش است؛ پس از تعریف شیفت‌ها و حضور کارکنان می‌توانید آن را فعال کنید.', default: bool(false) },

  /* --------------------------------- tours --------------------------------- */
  { key: 'tours.enabled', group: 'tours', type: 'boolean', label: 'راهنمای تصویری فعال', hint: 'با خاموش‌کردن آن، نه راهنمای گام‌به‌گام شروع می‌شود و نه راهنمای موقعیتی؛ داده‌های «چه کسی تا کجا دیده» پاک نمی‌شود.', default: bool(true), public: true },
  { key: 'tours.auto_start', group: 'tours', type: 'boolean', label: 'اجرای خودکار راهنما در نخستین ورود', hint: 'روشن: برای کسی که هنوز راهنما را ندیده، یک‌بار خودش باز می‌شود. خاموش: راهنما فقط با دکمهٔ «راهنما» باز می‌شود و هیچ‌کس میان کارش قطع نمی‌شود.', default: bool(true) },
  { key: 'tours.dismiss_retry_days', group: 'tours', type: 'number', label: 'فاصله تا پیشنهاد دوباره پس از «رد کردن» (روز)', hint: 'اگر کاربری راهنما را رد کرد، پس از این مدت و فقط اگر دوباره سر همان صفحه بود، یک بار دیگر پیشنهاد می‌شود. صفر یعنی هرگز.', default: 30, min: 0, max: 365 },
  { key: 'tours.hints_enabled', group: 'tours', type: 'boolean', label: 'راهنمای‌های موقعیتی (پس از تکرار اشتباه) فعال', hint: 'این‌ها راهنمای کوتاه و یک‌خطی‌اند که فقط وقتی نشان داده می‌شوند کاربر چند بار پشت سر هم همان کار نادرست را انجام داده باشد؛ جایگزین بازشدن دوبارهٔ کل راهنما نمی‌شوند.', default: bool(true) },
  { key: 'tours.hint_repeat_after', group: 'tours', type: 'number', label: 'تکرار یک کار تا نمایش راهنمای موقعیتی', hint: 'مثلاً ۲ یعنی بار دوم که کاربر همان اشتباه را انجام داد راهنمای کوتاه می‌آید. عدد بالاتر مداخله‌گر کمتر.', default: 2, min: 1, max: 10 },
  { key: 'tours.hint_max_per_day', group: 'tours', type: 'number', label: 'سقف راهنمای موقعیتی برای هر کاربر در روز', hint: 'پس از این تعداد، تا فردا هیچ راهنمای کوتاه تازه‌ای نشان داده نمی‌شود.', default: 3, min: 0, max: 20 },
  { key: 'tours.copy_override', group: 'tours', type: 'json', label: 'متن‌های جایگزین راهنما', hint: 'برای تغییر یک جمله بدون انتشار نسخهٔ جدید. نمونه: {"tours":{"customer-request":{"documents":{"body":"…"}}},"hints":{"document-from-profile":{"title":"…"}}}. کلیدهای ناشناخته نادیده گرفته می‌شوند.', default: '{}' },

  /* -------------------------------- assistant ------------------------------ */
  { key: 'assistant.enabled', group: 'assistant', type: 'boolean', label: 'دستیار هوشمند فعال', default: bool(true), public: true },
  { key: 'assistant.name', group: 'assistant', type: 'text', label: 'نام دستیار', default: 'دستیار هوشمند پیشخوان', public: true },
  { key: 'assistant.welcome', group: 'assistant', type: 'textarea', label: 'پیام شروع گفت‌وگو', default: 'سلام! چه خدمتی نیاز دارید؟ من می‌توانم خدمت مناسب را پیدا کنم و شما را به ثبت درخواست هدایت کنم.', public: true },
  { key: 'assistant.catalog_only', group: 'assistant', type: 'boolean', label: 'پاسخ فقط بر پایه کاتالوگ تأییدشده', hint: 'اگر اطلاعات کافی نباشد، دستیار باید اعلام کند و کارشناس را پیشنهاد دهد.', default: bool(true) },
  { key: 'assistant.max_suggestions', group: 'assistant', type: 'number', label: 'حداکثر پیشنهاد خدمت در هر پاسخ', default: 3, min: 1, max: 8 },
  { key: 'assistant.llm_provider', group: 'assistant', type: 'select', label: 'موتور پاسخ‌گویی', hint: 'برای استفاده از مدل رایگان یا خودمیزبان، نشانی و کلید API همان سرویس را در فیلدهای بعدی وارد کنید؛ رایگان‌بودن و سهمیه تابع ارائه‌دهنده است.', options: [{ value: 'builtin', label: 'موتور داخلی جست‌وجوی معنایی (بدون سرویس خارجی)' }, { value: 'openai', label: 'سرویس مدل زبانی سازگار با OpenAI (شامل endpointهای رایگان/خودمیزبان)' }], default: 'builtin' },
  { key: 'assistant.llm_base_url', group: 'assistant', type: 'url', label: 'نشانی سرویس مدل سازگار با OpenAI', hint: 'در صورت استفاده از endpoint رایگان، نشانی API و نام مدل را از ارائه‌دهندهٔ موردنظر بگیرید. این سامانه هیچ مدل پولی را بدون کلید شما فراخوانی نمی‌کند.', default: 'https://api.openai.com/v1' },
  { key: 'assistant.llm_api_key', group: 'assistant', type: 'password', secret: true, label: 'کلید API مدل', default: '' },
  { key: 'assistant.llm_model', group: 'assistant', type: 'text', label: 'نام مدل', default: 'gpt-4o-mini' },
  { key: 'assistant.web_search_enabled', group: 'assistant', type: 'boolean', label: 'پژوهش اینترنتی در منابع رسمی', hint: 'اختیاری؛ فقط دامنه‌های رسمی منتخب ایران جست‌وجو می‌شوند و منابع همراه پاسخ نمایش داده می‌شوند. برای فعال‌سازی، کلید API جست‌وجوی Tavily را ثبت کنید. طرح رایگان، در صورت ارائه، محدودیت و شرایط خود را دارد.', default: bool(false) },
  { key: 'assistant.web_search_api_key', group: 'assistant', type: 'password', secret: true, label: 'کلید API پژوهش اینترنتی', hint: 'این کلید رمزگذاری‌شده نگه‌داری می‌شود و هرگز به مرورگر یا متن پاسخ ارسال نمی‌شود.', default: '' },
  { key: 'assistant.disclaimer', group: 'assistant', type: 'textarea', label: 'سلب مسئولیت', default: 'پاسخ‌های دستیار راهنمای اولیه است و جایگزین نظر کارشناس رسمی نیست.', public: true },
  { key: 'assistant.account_access', group: 'assistant', type: 'boolean', label: 'دسترسی دستیار به حساب مشتری', hint: 'وقتی روشن باشد، دستیارِ یک مشتری لاگین‌شده فقط وضعیت پرونده‌ها، فاکتورها، کیف پول، پروفایل و تیکت‌های خودِ او را می‌بیند. اطلاعات هیچ مشتری دیگری هرگز در دسترس نیست.', default: bool(true) },
  { key: 'assistant.request_submission', group: 'assistant', type: 'boolean', label: 'ثبت درخواست از طریق دستیار (با تأیید صریح)', hint: 'دستیار می‌تواند فرم خدمت را گام‌به‌گام پر کند و پیش‌نمایش نشان دهد؛ درخواست واقعی فقط پس از تأیید صریح مشتری و از مسیر اعتبارسنجی اصلی ثبت می‌شود.', default: bool(true) },
  { key: 'assistant.profile_autofill', group: 'assistant', type: 'boolean', label: 'پیشنهاد اطلاعات پروفایل در فرم دستیار', hint: 'فقط با رضایت مشتری، مقادیر پروفایل او (نام، کد ملی، شبا و…) به‌عنوان پیشنهاد در فرم پر می‌شود. مشتری می‌تواند آن‌ها را ویرایش یا رد کند.', default: bool(true) },
  { key: 'assistant.max_tool_steps', group: 'assistant', type: 'number', label: 'حداکثر گام‌های ابزار مدل زبانی', hint: 'در حالت استفاده از مدل خارجی، بیشینهٔ فراخوانی ابزار در هر پاسخ. عدد بالاتر دقیق‌تر و کندتر است.', default: 5, min: 1, max: 8 },
  { key: 'assistant.show_quick_actions', group: 'assistant', type: 'boolean', label: 'نمایش دکمه‌های اقدام سریع در گفت‌وگو', default: bool(true), public: true },

  /* ---------------------------------- files -------------------------------- */
  { key: 'files.max_size_mb', group: 'files', type: 'number', label: 'حداکثر حجم هر فایل (مگابایت)', default: 10, min: 1, max: 100 },
  { key: 'files.allowed_types', group: 'files', type: 'json', label: 'پسوندهای مجاز', default: '["jpg","jpeg","png","webp","pdf"]' },
  { key: 'files.retention_days', group: 'files', type: 'number', label: 'نگهداری فایل مدارک (روز)', hint: 'صفر یعنی نگهداری دائمی.', default: 0, min: 0, max: 3650 },
  { key: 'files.image_max_width', group: 'files', type: 'number', label: 'حداکثر عرض تصویر (منسوخ — بدون اثر)', hint: 'این کلید در نسخه‌های قبلی هرگز اعمال نمی‌شد. برای محدودکردن ابعاد از «حداکثر بُعد نسخه نمایشی» استفاده کنید.', default: 1600, min: 400, max: 6000 },
  { key: 'files.process_images', group: 'files', type: 'boolean', label: 'پردازش خودکار تصاویر و تولید WebP', hint: 'خاموش‌کردن آن فقط نسخه اصلی را نگه می‌دارد و کیفیت را تغییر نمی‌دهد.', default: bool(true) },
  { key: 'files.image_quality_mode', group: 'files', type: 'select', label: 'سیاست کیفیت تصویر', hint: '«کیفیت‌محور» هرگز اسکن مدارک را با فشرده‌سازی افت‌دار ذخیره نمی‌کند.', options: [{ value: 'quality_first', label: 'کیفیت‌محور (پیشنهادی)' }, { value: 'lossless_only', label: 'فقط Lossless' }, { value: 'balanced', label: 'متعادل (اجازه Lossy با دروازه کیفیت)' }], default: 'quality_first' },
  { key: 'files.image_target_savings_percent', group: 'files', type: 'number', label: 'هدف کاهش حجم تصویر (درصد)', hint: 'اگر با حفظ کیفیت محقق نشود، کیفیت فدای عدد نمی‌شود.', default: 70, min: 1, max: 95 },
  { key: 'files.image_min_savings_percent', group: 'files', type: 'number', label: 'کمترین کاهش حجم برای جایگزینی (درصد)', hint: 'کمتر از این مقدار، فایل اصلی بدون بازکدگذاری حفظ می‌شود.', default: 8, min: 1, max: 50 },
  { key: 'files.image_lossy_quality', group: 'files', type: 'number', label: 'کیفیت شروع فشرده‌سازی Lossy (فقط تصاویر غیرسندی)', default: 95, min: 70, max: 100 },
  { key: 'files.image_max_pixels', group: 'files', type: 'number', label: 'حداکثر پیکسل قابل پردازش', hint: 'محافظ مصرف حافظه؛ تصویر بزرگ‌تر رد می‌شود.', default: 50000000, min: 1000000, max: 200000000 },
  { key: 'files.image_max_dimension', group: 'files', type: 'number', label: 'حداکثر بُعد نسخه نمایشی (پیکسل)', hint: 'صفر یعنی ابعاد اصلی حفظ شود (پیشنهادی برای مدارک).', default: 0, min: 0, max: 8000 },
  { key: 'files.preview_max_width', group: 'files', type: 'number', label: 'عرض پیش‌نمایش تصویر (پیکسل)', hint: 'صفر یعنی پیش‌نمایش ساخته نشود.', default: 640, min: 0, max: 2000 },
  { key: 'files.keep_original_archive', group: 'files', type: 'boolean', label: 'نگهداری نسخه اصلی مدارک', hint: 'نسخه اصلی برای بازیابی و بازبینی انسانی لازم است.', default: bool(true) },
  { key: 'files.original_retention_days', group: 'files', type: 'number', label: 'نگهداری نسخه اصلی پس از بهینه‌سازی (روز)', hint: 'صفر یعنی نگهداری دائمی. حذف فقط با اجرای دستی و تأیید انجام می‌شود.', default: 0, min: 0, max: 3650 },
  { key: 'files.require_reuse_confirmation', group: 'files', type: 'boolean', label: 'الزام تأیید مشتری برای استفاده دوباره از مدرک', default: bool(true) },
  { key: 'files.document_default_validity_days', group: 'files', type: 'number', label: 'اعتبار پیش‌فرض مدارک بدون تاریخ انقضا (روز)', default: 365, min: 1, max: 3650 },

  /* --------------------------------- wallet -------------------------------- */
  { key: 'wallet.enabled', group: 'wallet', type: 'boolean', label: 'کیف پول مشتریان فعال', hint: 'با خاموش‌شدن آن، شارژ و پرداخت از کیف پول در دسترس نیست (موجودی و سابقه حفظ می‌شود).', default: bool(true), public: true },
  { key: 'wallet.min_topup', group: 'wallet', type: 'number', label: 'حداقل مبلغ شارژ (ریال)', default: 10000, min: 1000, max: 10000000 },
  { key: 'wallet.max_topup', group: 'wallet', type: 'number', label: 'حداکثر مبلغ شارژ در هر تراکنش (ریال)', default: 50000000, min: 10000, max: 500000000 },
  { key: 'wallet.max_balance', group: 'wallet', type: 'number', label: 'حداکثر موجودی مجاز کیف پول (ریال)', hint: 'از انباشت مبلغ غیرعادی جلوگیری می‌کند.', default: 200000000, min: 100000, max: 2000000000 },
  { key: 'wallet.allow_wallet_payment', group: 'wallet', type: 'boolean', label: 'امکان پرداخت هزینه خدمات از کیف پول', default: bool(true), public: true },
  { key: 'wallet.refund_to_wallet', group: 'wallet', type: 'boolean', label: 'بازگشت وجه پرداخت‌های کیف پولی به کیف پول', hint: 'اگر خاموش باشد، بازپرداخت تراکنش کیف پولی مسدود می‌شود تا دوبار اعتبار ایجاد نشود.', default: bool(true) },
  { key: 'wallet.admin_credit_requires_reason', group: 'wallet', type: 'boolean', label: 'الزام ثبت دلیل برای شارژ مدیریتی', default: bool(true) },
  { key: 'wallet.admin_credit_max', group: 'wallet', type: 'number', label: 'حداکثر شارژ مدیریتی در هر عملیات (ریال)', default: 100000000, min: 10000, max: 2000000000 },

  /* -------------------------------- payroll -------------------------------- */
  { key: 'payroll.commission_basis', group: 'payroll', type: 'select', label: 'مبنای محاسبه سهم کارکنان درصدی', hint: '«درآمد دفتر (بدون مالیات)» یعنی مالیات که فقط وصول می‌شود از مبنا کنار می‌رود. تغییر این تنظیم فقط روی سهم‌های جدید اثر دارد.', options: [{ value: 'net_of_tax', label: 'درآمد دفتر بدون مالیات (پیشنهادی)' }, { value: 'gross', label: 'کل مبلغ فاکتور' }], default: 'net_of_tax' },
  { key: 'payroll.settlement_period', group: 'payroll', type: 'select', label: 'دوره تسویه پیش‌فرض درآمد', hint: 'درآمد هر خدمت در پایان دوره‌ای که به آن تعلق دارد قابل برداشت می‌شود. برای هر کارمند می‌توان در قرارداد مقدار دیگری تعیین کرد.', options: [{ value: 'daily', label: 'روزانه' }, { value: 'weekly', label: 'هفتگی' }, { value: 'monthly', label: 'ماهانه' }, { value: 'custom', label: 'دوره اختصاصی' }], default: 'weekly' },
  { key: 'payroll.settlement_days', group: 'payroll', type: 'number', label: 'طول دوره اختصاصی (روز)', hint: 'فقط وقتی دوره «اختصاصی» انتخاب شده باشد استفاده می‌شود.', default: 7, min: 1, max: 365 },
  { key: 'payroll.min_withdrawal', group: 'payroll', type: 'number', label: 'حداقل مبلغ درخواست برداشت (ریال)', hint: 'کارمند نمی‌تواند کمتر از این مبلغ درخواست برداشت ثبت کند.', default: 500000, min: 0, max: 100000000000 },
  { key: 'payroll.withdrawal_enabled', group: 'payroll', type: 'boolean', label: 'امکان ثبت درخواست برداشت', hint: 'با خاموش‌شدن آن، درآمد کارکنان درصدی ثبت و نمایش داده می‌شود اما درخواست برداشت پذیرفته نمی‌شود.', default: bool(true) },
  { key: 'payroll.withdrawal_requires_approval', group: 'payroll', type: 'boolean', label: 'تأیید مدیر برای پرداخت برداشت', hint: 'حسابداری بررسی و تأیید می‌کند؛ پرداخت فقط با مجوز تسویه ثبت می‌شود. این کلید برای اطلاع‌رسانی به مدیر است.', default: bool(true) },
  { key: 'payroll.salary_period', group: 'payroll', type: 'select', label: 'دوره پرداخت حقوق ثابت', options: [{ value: 'monthly', label: 'ماهانه' }], default: 'monthly' },

  /* ------------------------------- monitoring ------------------------------ */
  { key: 'monitoring.enabled', group: 'monitoring', type: 'boolean', label: 'جمع‌آوری شاخص‌های مانیتورینگ', hint: 'نمونه‌برداری دوره‌ای CPU، حافظه، دیسک، تأخیر دیتابیس و ترافیک API.', default: bool(true) },
  { key: 'monitoring.sample_interval_seconds', group: 'monitoring', type: 'number', label: 'فاصله نمونه‌برداری (ثانیه)', default: 30, min: 10, max: 600 },
  { key: 'monitoring.retain_metrics_days', group: 'monitoring', type: 'number', label: 'نگهداری شاخص‌ها (روز)', default: 30, min: 1, max: 365 },
  { key: 'monitoring.log_level', group: 'monitoring', type: 'select', label: 'کمترین سطح لاگ ذخیره‌شده', options: [{ value: 'TRACE', label: 'TRACE' }, { value: 'DEBUG', label: 'DEBUG' }, { value: 'INFO', label: 'INFO' }, { value: 'NOTICE', label: 'NOTICE' }, { value: 'WARNING', label: 'WARNING' }, { value: 'ERROR', label: 'ERROR' }, { value: 'CRITICAL', label: 'CRITICAL' }, { value: 'ALERT', label: 'ALERT' }, { value: 'EMERGENCY', label: 'EMERGENCY' }, { value: 'SECURITY', label: 'SECURITY' }], default: 'INFO' },
  { key: 'monitoring.log_retention_days', group: 'monitoring', type: 'number', label: 'نگهداری لاگ ساختاریافته (روز)', hint: 'سیاست نگهداری سامانه: ۷ روز. داده‌های قدیمی‌تر به‌صورت خودکار پاک می‌شوند.', default: 7, min: 7, max: 7 },
  { key: 'monitoring.alert_error_rate_percent', group: 'monitoring', type: 'number', label: 'آستانه نرخ خطای سرور API (5xx) (درصد)', hint: 'فقط پاسخ‌های 5xx هشدار بحرانی می‌سازند؛ خطاهای 4xx (اپ قدیمی/دسترسی نامعتبر/اسکنر) به‌صورت هشدار جداگانه (api.client_errors) ثبت می‌شوند و اعلان/پیامک بحرانی نمی‌فرستند.', default: 5, min: 1, max: 100 },
  { key: 'monitoring.alert_latency_ms', group: 'monitoring', type: 'number', label: 'آستانه زمان پاسخ API (میلی‌ثانیه)', default: 2000, min: 200, max: 60000 },
  { key: 'monitoring.alert_disk_percent', group: 'monitoring', type: 'number', label: 'آستانه مصرف دیسک (درصد)', default: 85, min: 50, max: 99 },
  { key: 'monitoring.alert_memory_percent', group: 'monitoring', type: 'number', label: 'آستانه مصرف حافظه Node (درصد)', default: 85, min: 50, max: 99 },
  { key: 'monitoring.alert_payment_failures', group: 'monitoring', type: 'number', label: 'تعداد پرداخت ناموفق برای هشدار (در ۱۵ دقیقه)', default: 3, min: 1, max: 100 },
  { key: 'monitoring.alert_failed_logins', group: 'monitoring', type: 'number', label: 'تعداد ورود ناموفق برای هشدار امنیتی (در ۵ دقیقه)', default: 5, min: 1, max: 100 },
  { key: 'monitoring.notify_critical', group: 'monitoring', type: 'boolean', label: 'اعلان داخلی برای هشدارهای بحرانی', hint: 'از زیرساخت اعلان موجود برای مدیران دارای مجوز استفاده می‌کند.', default: bool(true) },

  /* --------------------------------- backup -------------------------------- */
  { key: 'backup.enabled', group: 'backup', type: 'boolean', label: 'پشتیبان‌گیری خودکار فعال', default: bool(true) },
  { key: 'backup.schedule_cron', group: 'backup', type: 'cron', label: 'زمان‌بندی پشتیبان‌گیری', hint: 'قالب cron؛ مثال: 0 2 * * * برای هر روز ساعت ۲ بامداد.', default: '0 2 * * *' },
  { key: 'backup.db_enabled', group: 'backup', type: 'boolean', label: 'پشتیبان‌گیری سریع دیتابیس (ساعتی) فعال', hint: 'فقط از دیتابیس نسخه می‌گیرد (بدون فایل‌های مدارک) و در صورت فعال بودن مقصد خارجی، آن را ارسال می‌کند.', default: bool(false) },
  { key: 'backup.db_schedule_cron', group: 'backup', type: 'cron', label: 'زمان‌بندی پشتیبان سریع دیتابیس', hint: 'قالب cron؛ مثال: 0 * * * * برای هر ساعت.', default: '0 * * * *' },
  { key: 'backup.retention_days', group: 'backup', type: 'number', label: 'تنظیم قدیمی نگهداری محلی (روز)', hint: 'پاک‌سازی محلی جدید بر اساس تعداد نسخه‌ها انجام می‌شود، نه این مقدار.', default: 30, min: 1, max: 365 },
  { key: 'backup.retention_min_count', group: 'backup', type: 'number', label: 'تعداد نسخهٔ کامل محلی نگه‌داشته‌شده', hint: 'فقط نسخه‌های کامل جدید و ثبت‌شدهٔ API به‌صورت خودکار مدیریت می‌شوند؛ فایل ناشناس، نسخهٔ ایمنی و CLI دست‌نخورده می‌مانند.', default: 3, min: 1, max: 50 },
  { key: 'backup.destination', group: 'backup', type: 'select', label: 'مقصد قدیمی (غیرفعال)', hint: 'این تنظیم انتقال S3 یا rclone انجام نمی‌دهد. از تنظیمات مقصد خارجی استفاده کنید.', options: [{ value: 'local', label: 'پوشه محلی سرور' }, { value: 'remote', label: 'قدیمی؛ بدون انتقال' }], default: 'local' },
  { key: 'backup.remote_config', group: 'backup', type: 'password', secret: true, label: 'تنظیمات قدیمی مقصد (غیرفعال)', hint: 'این تنظیم به هیچ انتقالی متصل نیست.', default: '' },
  { key: 'backup.include_uploads', group: 'backup', type: 'boolean', label: 'شامل فایل‌های مدارک', default: bool(true) },
  { key: 'backup.include_code', group: 'backup', type: 'boolean', label: 'آرشیو محدود کد API در بکاپ کامل', hint: 'فقط فایل‌های مجاز کد API ذخیره می‌شوند؛ این آرشیو نسخهٔ کامل پروژه نیست.', default: bool(true) },
  { key: 'backup.verify_after_backup', group: 'backup', type: 'boolean', label: 'تنظیم قدیمی بررسی پشتیبان', hint: 'بررسی ساختار و بازخوانی همواره الزامی است و مقدار این تنظیم قدیمی نادیده گرفته می‌شود؛ این بررسی جایگزین بازیابی آزمایشی نیست.', default: bool(true) },
  { key: 'backup.require_restore_confirmation', group: 'backup', type: 'boolean', label: 'الزام تأیید متنی برای بازیابی', default: bool(true) },
  { key: 'support.enabled', group: 'support', type: 'boolean', label: 'میز پشتیبانی (تیکت) فعال', hint: 'با خاموش‌کردن، مشتری نمی‌تواند تیکت جدید باز کند؛ تیکت‌های قبلی همچنان دیده می‌شوند.', default: bool(true) },

  { key: 'support.guest_chat_enabled', group: 'support', type: 'boolean', label: 'فعال بودن چت آنلاین مهمان (بدون ورود)', hint: 'مشتری از صفحه عمومی سایت بدون ثبت‌نام می‌تواند گفتگو را شروع کند.', default: bool(true), public: true },
  { key: 'support.guest_chat_title', group: 'support', type: 'text', label: 'عنوان ویجت چت سایت', default: 'پشتیبانی آنلاین تک پیشخوان', public: true },
  { key: 'support.guest_chat_welcome', group: 'support', type: 'textarea', label: 'پیام خوشامد ویجت چت', default: 'سلام! سوال یا درخواست خود را بنویسید؛ همکاران ما پاسخ می‌دهند.', public: true },

  /* ----------------------------- messaging bots ---------------------------- */
  { key: 'messaging.telegram_enabled', group: 'messaging', type: 'boolean', label: 'فعال بودن ربات تلگرام', default: bool(false) },
  { key: 'messaging.telegram_bot_token', group: 'messaging', type: 'password', secret: true, label: 'توکن ربات تلگرام', hint: 'از BotFather دریافت می‌شود. به صورت رمزنگاری‌شده ذخیره می‌شود.', default: '' },
  { key: 'messaging.telegram_bot_username', group: 'messaging', type: 'text', label: 'نام کاربری ربات تلگرام (بدون @)', default: '' },
  { key: 'messaging.telegram_webhook_secret', group: 'messaging', type: 'password', secret: true, label: 'رمز وب‌هوک تلگرام', hint: 'برای اعتبارسنجی درخواست‌های وب‌هوک. یک مقدار تصادفی طولانی قرار دهید.', default: '' },

  { key: 'messaging.bale_enabled', group: 'messaging', type: 'boolean', label: 'فعال بودن ربات بله', default: bool(false) },
  { key: 'messaging.bale_bot_token', group: 'messaging', type: 'password', secret: true, label: 'توکن ربات بله', hint: 'از BotFather بله دریافت می‌شود. رمزنگاری‌شده ذخیره می‌شود.', default: '' },
  { key: 'messaging.bale_bot_username', group: 'messaging', type: 'text', label: 'نام کاربری ربات بله (بدون @)', default: '' },
  { key: 'messaging.bale_webhook_secret', group: 'messaging', type: 'password', secret: true, label: 'رمز وب‌هوک بله', hint: 'در صورت تنظیم، برای اعتبارسنجی درخواست وب‌هوک استفاده می‌شود.', default: '' },

  { key: 'messaging.rubika_enabled', group: 'messaging', type: 'boolean', label: 'فعال بودن ربات روبیکا', default: bool(false) },
  { key: 'messaging.rubika_bot_token', group: 'messaging', type: 'password', secret: true, label: 'توکن ربات روبیکا', hint: 'از BotFather روبیکا دریافت می‌شود. رمزنگاری‌شده ذخیره می‌شود.', default: '' },
  { key: 'messaging.rubika_bot_username', group: 'messaging', type: 'text', label: 'نام کاربری ربات روبیکا', default: '' },
  { key: 'messaging.rubika_webhook_secret', group: 'messaging', type: 'password', secret: true, label: 'رمز وب‌هوک روبیکا', hint: 'در صورت تنظیم، مقدار هدر X-Webhook-Secret بررسی می‌شود.', default: '' },
  { key: 'support.intro', group: 'support', type: 'textarea', label: 'متن راهنمای بالای صفحهٔ پشتیبانی مشتری', hint: 'مثلاً ساعات پاسخ‌گویی و زمان تقریبی پاسخ.', default: 'معمولاً در ساعات کاری حداکثر تا چند ساعت پاسخ می‌دهیم. برای پیگیری یک پروندهٔ مشخص، شماره پیگیری آن را در متن پیام بنویسید یا از فهرست انتخاب کنید.', public: true },

  /* ------------------------------ maintenance ------------------------------ */
  { key: 'maintenance.mode', group: 'maintenance', type: 'boolean', label: 'حالت تعمیرات', hint: 'پنل مشتری غیرفعال و پیام نگهداری نمایش داده می‌شود؛ ورود مدیر باز می‌ماند.', default: bool(false), public: true },
  { key: 'maintenance.message', group: 'maintenance', type: 'textarea', label: 'پیام حالت تعمیرات', default: 'سامانه موقتاً در حال به‌روزرسانی است. لطفاً چند دقیقه دیگر مراجعه کنید.', public: true },
  { key: 'maintenance.log_level', group: 'maintenance', type: 'select', label: 'سطح لاگ', options: [{ value: 'debug', label: 'debug' }, { value: 'info', label: 'info' }, { value: 'warn', label: 'warn' }, { value: 'error', label: 'error' }], default: 'info' },
  { key: 'maintenance.log_retention_days', group: 'maintenance', type: 'number', label: 'نگهداری لاگ فنی (روز)', hint: 'برای هماهنگی با سیاست نگهداری سامانه، مقدار ثابت ۷ روز توصیه می‌شود.', default: 7, min: 7, max: 7 },
  { key: 'maintenance.support_phone', group: 'maintenance', type: 'tel', label: 'تلفن پشتیبانی', default: '', public: true },
  { key: 'maintenance.demo_mode', group: 'maintenance', type: 'boolean', label: 'حالت نمایشی', hint: 'داده‌های نمونه نمایش داده می‌شود؛ در محیط عملیاتی خاموش باشد.', default: bool(false) },

  /* ------------------------------ multibranch ------------------------------ */
  { key: 'multibranch.enabled', group: 'multibranch', type: 'boolean', label: 'فعال‌سازی ساختار چنددفتره', hint: 'رزرو برای توسعه آینده؛ در نسخه فعلی جداسازی داده بین دفاتر پیاده‌سازی نشده است. برای هر دفتر نصب و پایگاه داده مستقل استفاده کنید.', default: bool(false) },
  { key: 'multibranch.default_branch_name', group: 'multibranch', type: 'text', label: 'نام دفتر پیش‌فرض', default: 'دفتر مرکزی' },
  { key: 'multibranch.allow_cross_branch_reports', group: 'multibranch', type: 'boolean', label: 'گزارش تلفیقی بین دفاتر', default: bool(false) },

  /* --------------------------- Android customer app --------------------------- */
  { key: 'app.latest_version', group: 'android_app', type: 'text', label: 'آخرین نسخه منتشرشده اپ', hint: 'نسخهٔ منتشرشدهٔ اپ؛ انتشار اندروید مقدار پیش‌فرض را به‌روزرسانی می‌کند. اپ قدیمی‌تر پیام دریافت نسخهٔ جدید می‌گیرد.', default: '1.0.1274', public: true },
  { key: 'app.min_version', group: 'android_app', type: 'text', label: 'حداقل نسخه مجاز', hint: 'نسخه‌های قدیمی‌تر از این نمی‌توانند ادامه دهند و باید به‌روزرسانی شوند. پایین نگه داشتنش یعنی هیچ کاربری به‌خاطر نسخه از اپ بیرون نمی‌ماند.', default: '1.0.0', public: true },
  { key: 'app.force_update', group: 'android_app', type: 'boolean', label: 'به‌روزرسانی اجباری', hint: 'وقتی روشن است، کاربر قدیمی بدون به‌روزرسانی نمی‌تواند وارد اپ شود.', default: bool(false), public: true },
  { key: 'app.banners_enabled', group: 'android_app', type: 'boolean', label: 'نمایش بنرها در اپ', hint: 'وقتی خاموش باشد، ریل بنرها در صفحهٔ اصلی اپ پنهان می‌شود؛ بنرها پاک نمی‌شوند.', default: bool(true), public: true },
  { key: 'app.announcement', group: 'broadcasts', type: 'textarea', label: 'اطلاعیه سراسری داخل اپ', hint: 'وقتی پر باشد، بالای صفحه اصلی اپ به همه مشتری‌ها نشان داده می‌شود.', default: '', public: true },
  { key: 'app.welcome_title', group: 'android_app', type: 'text', label: 'عنوان خوشامد اپ', hint: 'خالی یعنی نام سامانه.', default: '', public: true },

  /* ------------------------- Takh Pishkhan Guard ------------------------- */
  { key: 'guard.enabled', group: 'guard', type: 'boolean', label: 'فعال بودن گارد', hint: 'خاموش کردن، تشخیص و واکنش خودکار را متوقف می‌کند؛ رویدادهای قبلی باقی می‌مانند.', default: bool(true) },
  { key: 'guard.auto_block_enabled', group: 'guard', type: 'boolean', label: 'مسدودسازی خودکار IP مهاجم', hint: 'فقط موقت و برگشت‌پذیر؛ IPهای مورد اعتماد و loopback هرگز مسدود نمی‌شوند.', default: bool(true) },
  { key: 'guard.block_minutes', group: 'guard', type: 'number', label: 'مدت مسدودسازی (دقیقه)', default: 30, min: 1, max: 1440 },
  { key: 'guard.window_seconds', group: 'guard', type: 'number', label: 'پنجرهٔ شمارش رویداد (ثانیه)', hint: 'آستانه‌ها در این بازه شمرده می‌شوند.', default: 300, min: 30, max: 3600 },
  { key: 'guard.auth_fail_threshold', group: 'guard', type: 'number', label: 'آستانهٔ ورود ناموفق از یک IP', default: 10, min: 3, max: 200 },
  { key: 'guard.forbidden_threshold', group: 'guard', type: 'number', label: 'آستانهٔ دسترسی غیرمجاز (403) از یک IP', default: 20, min: 5, max: 500 },
  { key: 'guard.notfound_threshold', group: 'guard', type: 'number', label: 'آستانهٔ مسیرهای ناموجود (404) — پویشگر', default: 40, min: 10, max: 1000 },
  { key: 'guard.rate_abuse_threshold', group: 'guard', type: 'number', label: 'آستانهٔ ردشدن با محدودیت نرخ (429)', default: 10, min: 3, max: 200 },
  { key: 'guard.upload_reject_threshold', group: 'guard', type: 'number', label: 'آستانهٔ آپلود ردشده از یک IP', default: 8, min: 2, max: 100 },
  { key: 'guard.trusted_ips', group: 'guard', type: 'text', label: 'IPهای مورد اعتماد', hint: 'جداشده با ویرگول؛ این IPها هرگز خودکار مسدود نمی‌شوند (loopback همیشه مورد اعتماد است).', default: '' },
  { key: 'guard.block_private_ips', group: 'guard', type: 'boolean', label: 'اجازهٔ مسدودسازی IPهای شبکهٔ داخلی', hint: 'خاموش (پیشنهادی): کاربران Wi‑Fi دفتر هرگز مسدود نمی‌شوند.', default: bool(false) },
  { key: 'guard.never_block_staff', group: 'guard', type: 'boolean', label: 'کارکنان/مدیران احرازشده از مسدودسازی IP مستثنا هستند', hint: 'روشن (پیشنهادی): مدیر اصلی حتی از IP مهاجم هم بیرون نمی‌افتد.', default: bool(true) },
  { key: 'guard.integrity_auto_scan', group: 'guard', type: 'boolean', label: 'اسکن خودکار یکپارچگی فایل‌های برنامه', default: bool(true) },
  { key: 'guard.integrity_interval_hours', group: 'guard', type: 'number', label: 'فاصلهٔ اسکن یکپارچگی (ساعت)', default: 24, min: 1, max: 168 },
  { key: 'guard.uploads_scan_enabled', group: 'guard', type: 'boolean', label: 'اسکن خودکار پوشهٔ آپلودها', default: bool(true) },
  { key: 'guard.quarantine_enabled', group: 'guard', type: 'boolean', label: 'قرنطینهٔ خودکار فایل اجراییِ ثبت‌نشده', hint: 'فقط فایل‌هایی که در سامانه ثبت نشده‌اند و امضای اجرایی/اسکریپت دارند جابه‌جا می‌شوند؛ حذفی وجود ندارد و بازگردانی ممکن است.', default: bool(true) },
  { key: 'guard.deps_check_enabled', group: 'guard', type: 'boolean', label: 'بررسی خودکار آسیب‌پذیری وابستگی‌ها', hint: 'از npm audit استفاده می‌کند؛ سرور باید به registry.npmjs.org دسترسی داشته باشد. به‌روزرسانی خودکار انجام نمی‌شود.', default: bool(true) },
  { key: 'guard.deps_check_interval_hours', group: 'guard', type: 'number', label: 'فاصلهٔ بررسی وابستگی‌ها (ساعت)', default: 24, min: 1, max: 168 },
  { key: 'guard.event_retention_days', group: 'guard', type: 'number', label: 'نگهداری رویدادهای امنیتی (روز)', default: 90, min: 7, max: 730 },
  { key: 'guard.sms_enabled', group: 'guard', type: 'boolean', label: 'پیامک هشدار امنیتی', hint: 'از همان سرویس پیامک سامانه استفاده می‌کند؛ sms.enabled و الگوی اعلان باید فعال باشند.', default: bool(false) },
  { key: 'guard.email_enabled', group: 'guard', type: 'boolean', label: 'ایمیل هشدار امنیتی به مدیران', hint: 'به همهٔ مدیران فعال دارای ایمیل ارسال می‌شود؛ همان سیاست شدت/رویداد و سقف ساعتی پیامک، و ترجیحات ایمیل هر مدیر. email.enabled و email.notify_security باید روشن باشند.', default: bool(false) },
  { key: 'guard.sms_mobile', group: 'guard', type: 'tel', label: 'شمارهٔ مدیر برای هشدار امنیتی', default: '' },
  { key: 'guard.sms_min_severity', group: 'guard', type: 'select', label: 'حداقل شدت برای پیامک', options: [{ value: 'warning', label: 'هشدار و بحرانی' }, { value: 'critical', label: 'فقط بحرانی' }], default: 'critical' },
  { key: 'guard.sms_max_per_hour', group: 'guard', type: 'number', label: 'سقف پیامک امنیتی در ساعت', default: 5, min: 1, max: 30 },
  { key: 'guard.sms_template_id', group: 'guard', type: 'text', label: 'شناسهٔ الگوی پیامک گارد', hint: 'خالی یعنی همان الگوی اعلان عمومی (sms.notify_template_id). الگو باید در ملی پیامک تأیید شده باشد.', default: '' },
  { key: 'guard.sms_events', group: 'guard', type: 'json', label: 'رویدادهای مشمول پیامک', hint: 'آرایه JSON از kind رویدادها؛ خالی [] یعنی همهٔ رویدادهای با شدت کافی.', default: '[]' },

  /* --------------------------- SEO / Enamad / Google --------------------------- */
  { key: 'seo.meta_title', group: 'seo', type: 'text', label: 'عنوان اصلی سایت (SEO)', hint: 'خالی یعنی «نام سامانه — شعار». در تگ title و og:title صفحهٔ اصلی استفاده می‌شود. (۳۰ تا ۶۰ نویسه)', default: 'تک پیشخوان | خدمات اداری و دولتی آنلاین، پیگیری پرونده', public: true },
  { key: 'seo.meta_description', group: 'seo', type: 'textarea', label: 'توضیحات متا', hint: 'خلاصهٔ ۱۵۰–۱۶ کاراکتری برای گوگل و پیش‌نمایش شبکه‌های اجتماعی.', default: 'خدمات دفتر پیشخوان دولت به‌صورت آنلاین: ثبت درخواست خدمات اداری و دولتی، بارگذاری مدارک، پیگیری شفاف پرونده و پرداخت آنلاین؛ سریع، ساده و مطمئن.', public: true },
  { key: 'seo.meta_keywords', group: 'seo', type: 'text', label: 'کلمات کلیدی متا', hint: 'جداشده با ویرگول؛ امروز اثر رتبه‌ای ندارد ولی برای برخی موتورهای داخلی مفید است.', default: 'خدمات آنلاین، دفتر پیشخوان دولت، خدمات دولتی، ثبت درخواست، پیگیری پرونده، پرداخت آنلاین، خدمات اداری', public: true },
  { key: 'seo.og_image_url', group: 'seo', type: 'text', label: 'تصویر پیش‌نمایش شبکه‌های اجتماعی', hint: 'نشانی کامل https یا مسیر داخلی؛ پیشنهاد ۱۲۰۰×۶۳۰.', default: '/images/og-cover.jpg', public: true },
  { key: 'seo.twitter_card', group: 'seo', type: 'select', label: 'نوع کارت توییتر (X)', hint: 'شکل پیش‌نمایش پیوند در توییتر/ایکس؛ تصویر بزرگ برای تصویر ۱۲۰۰×۶۳۰ مناسب‌تر است.', default: 'summary_large_image', public: true, options: [
    { value: 'summary_large_image', label: 'تصویر بزرگ (پیشنهادی)' },
    { value: 'summary', label: 'خلاصه' },
  ] },
  { key: 'seo.canonical_base', group: 'seo', type: 'url', label: 'نشانی Canonical سایت', hint: 'مثل https://office.example.ir — بدون اسلش انتهایی؛ خالی یعنی APP_URL سرور.', default: '', public: true },
  { key: 'seo.robots_extra', group: 'seo', type: 'textarea', label: 'خطوط اضافهٔ robots.txt', hint: 'به انتهای robots.txt اضافه می‌شود؛ مسیرهای خصوصی همیشه Disallow هستند.', default: '' },
  { key: 'seo.google_site_verification', group: 'seo', type: 'text', label: 'کد تأیید Google Search Console', hint: 'محتوای متای google-site-verification (فقط توکن، نه کل تگ).', default: '', public: true },
  { key: 'seo.bing_site_verification', group: 'seo', type: 'text', label: 'کد تأیید Bing Webmaster', default: '', public: true },
  { key: 'seo.ga_measurement_id', group: 'seo', type: 'text', label: 'شناسهٔ Google Analytics 4', hint: 'قالب G-XXXXXXXXXX؛ فقط در صفحه‌های عمومی بارگذاری می‌شود، نه پنل‌ها.', default: '', public: true },
  { key: 'seo.gtm_container_id', group: 'seo', type: 'text', label: 'شناسهٔ Google Tag Manager', hint: 'قالب GTM-XXXXXXX؛ اگر هر دو پر باشند، فقط GTM بارگذاری می‌شود تا شمارش دوباره نشود. پیش‌فرض این دفتر GTM-PFDDXVGR است (مهاجرت 093 مقدار قبلی را برمی‌گرداند).', default: 'GTM-PFDDXVGR', public: true },
  { key: 'seo.org_json_ld', group: 'seo', type: 'json', label: 'دادهٔ ساختاریافتهٔ سازمان (JSON-LD)', hint: 'اختیاری؛ JSON معتبر Schema.org نوع Organization. خالی یعنی تولید خودکار از نام/نشانی دفتر.', default: '', public: true },
  { key: 'site.enamad_enabled', group: 'seo', type: 'boolean', label: 'نمایش اینماد در فوتر', default: bool(false), public: true },
  { key: 'site.enamad_code', group: 'seo', type: 'textarea', label: 'کد رسمی اینماد', hint: 'کد دریافتی از trustseal.enamad.ir را کامل اینجا بچسبانید. فقط پیوند/تصویر/iframe روی دامنهٔ enamad.ir پذیرفته می‌شود؛ هر اسکریپت یا دامنهٔ دیگر رد می‌شود.', default: '', public: true },

  /* ------------------------------ External backup ------------------------------ */
  { key: 'backup.external_enabled', group: 'backup', type: 'boolean', label: 'ذخیرهٔ نسخهٔ پشتیبان خارج از سرور', hint: 'فقط نسخه‌های جدید API خودکار منتقل می‌شوند؛ بکاپ CLI و نسخه‌های قبلی منتقل نمی‌شوند.', default: bool(false) },
  { key: 'backup.external_encrypted_only', group: 'backup', type: 'boolean', label: 'فقط انتقال خارجی رمزگذاری‌شده', hint: 'فقط بستهٔ کامل رمزگذاری‌شده ارسال می‌شود. مدیر سرور باید فایل عبارت مستقل PISHKAN_API_BACKUP_RECOVERY_FILE را امن تنظیم کند؛ در خطا انتقال plaintext انجام نمی‌شود. بکاپ محلی همچنان plaintext است.', default: bool(false), critical: true },
  { key: 'backup.external_target', group: 'backup', type: 'select', label: 'مقصد تکی و مقصد پیش‌فرض آزمون', hint: 'وقتی حالت چند مقصد خاموش است، انتقال به همین مقصد انجام می‌شود.', options: [{ value: 'sftp', label: 'SFTP (SSH)' }, { value: 'ftp', label: 'FTP / FTPS' }, { value: 'gdrive', label: 'Google Drive' }], default: 'sftp' },
  { key: 'backup.external_multi_enabled', group: 'backup', type: 'boolean', label: 'ارسال به چند مقصد مستقل', hint: 'با فعال‌شدن، به‌جای مقصد تکی از گزینه‌های زیر استفاده می‌شود. دست‌کم یک مقصد را انتخاب کنید.', default: bool(false) },
  { key: 'backup.external_sftp_enabled', group: 'backup', type: 'boolean', label: 'ارسال به SFTP در حالت چند مقصد', default: bool(false) },
  { key: 'backup.external_ftp_enabled', group: 'backup', type: 'boolean', label: 'ارسال به FTPS در حالت چند مقصد', default: bool(false) },
  { key: 'backup.external_gdrive_enabled', group: 'backup', type: 'boolean', label: 'ارسال به Google Drive در حالت چند مقصد', default: bool(false) },
  { key: 'backup.external_path', group: 'backup', type: 'text', label: 'پوشهٔ مقصد (SFTP/FTP)', hint: 'مسیر نسبی یا مطلق روی سرور مقصد؛ ساخته می‌شود اگر نبود.', default: 'pishkan-backups' },
  { key: 'backup.external_prune_enabled', group: 'backup', type: 'boolean', label: 'حذف خودکار نسخه‌های قدیمی مقصد خارجی', hint: 'پیش‌فرض خاموش؛ فقط پس از انتقال کامل و بازخوانی همهٔ مقصدها و بر اساس تعداد و سن زیر. نسخه‌های قدیمی بدون سابقهٔ قابل تأیید حذف نمی‌شوند. بکاپ محلی حذف نمی‌شود.', default: bool(false), critical: true },
  { key: 'backup.external_retention', group: 'backup', type: 'number', label: 'حداقل تعداد بکاپ کامل در مقصدهای خارجی', hint: 'آخرین نسخه‌های کامل مستقل از سن حفظ می‌شوند؛ هر نسخه باید روی همهٔ مقصدهای فعلی تأیید شده باشد.', default: 14, min: 1, max: 120 },
  { key: 'backup.external_retention_days', group: 'backup', type: 'number', label: 'حداقل سن حذف نسخه خارجی (روز)', hint: 'فقط نسخه‌ای که هم قدیمی‌تر از این سن و هم خارج از حداقل تعداد باشد، ممکن است حذف شود.', default: 30, min: 1, max: 3650 },
  { key: 'backup.sftp_host', group: 'backup', type: 'text', label: 'میزبان SFTP', default: '' },
  { key: 'backup.sftp_host_fingerprint', group: 'backup', type: 'text', label: 'اثر انگشت کلید میزبان SFTP (SHA256)', hint: 'در تولید الزامی است. مقدار SHA256 را از مدیر مقصد از مسیر مستقل و مورد اعتماد بگیرید؛ با تغییر کلید مقصد باید دوباره تأیید شود.', default: '' },
  { key: 'backup.sftp_port', group: 'backup', type: 'number', label: 'پورت SFTP', default: 22, min: 1, max: 65535 },
  { key: 'backup.sftp_username', group: 'backup', type: 'text', label: 'نام کاربری SFTP', default: '' },
  { key: 'backup.sftp_password', group: 'backup', type: 'password', label: 'رمز SFTP', default: '', secret: true },
  { key: 'backup.sftp_private_key', group: 'backup', type: 'textarea', label: 'کلید خصوصی SSH (اختیاری)', hint: 'PEM کامل؛ جایگزین رمز می‌شود. -----BEGIN ... -----', default: '', secret: true },
  { key: 'backup.sftp_passphrase', group: 'backup', type: 'password', label: 'عبارت عبور کلید خصوصی', default: '', secret: true },
  { key: 'backup.ftp_host', group: 'backup', type: 'text', label: 'میزبان FTP', default: '' },
  { key: 'backup.ftp_port', group: 'backup', type: 'number', label: 'پورت FTP', default: 21, min: 1, max: 65535 },
  { key: 'backup.ftp_username', group: 'backup', type: 'text', label: 'نام کاربری FTP', default: '' },
  { key: 'backup.ftp_password', group: 'backup', type: 'password', label: 'رمز FTP', default: '', secret: true },
  { key: 'backup.ftp_secure', group: 'backup', type: 'boolean', label: 'FTP روی TLS (FTPS)', hint: 'در محیط تولید، انتقال بدون TLS برای محافظت از رمز و پشتیبان مجاز نیست.', default: bool(true) },
  { key: 'backup.gdrive_client_id', group: 'backup', type: 'text', label: 'Google OAuth Client ID', default: '' },
  { key: 'backup.gdrive_client_secret', group: 'backup', type: 'password', label: 'Google OAuth Client Secret', default: '', secret: true },
  { key: 'backup.gdrive_refresh_token', group: 'backup', type: 'password', label: 'Google OAuth Refresh Token', hint: 'با دسترسی drive.file؛ راهنمای دریافت در docs/BACKUP-EXTERNAL-FA.md.', default: '', secret: true },
  { key: 'backup.gdrive_folder_id', group: 'backup', type: 'text', label: 'شناسهٔ پوشهٔ Google Drive', hint: 'خالی یعنی ریشهٔ My Drive؛ پوشه باید با همان حساب ساخته شده باشد.', default: '' },

  /* ------------------------------ Monitoring extras ------------------------------ */
  { key: 'monitoring.alert_ssl_days', group: 'monitoring', type: 'number', label: 'هشدار انقضای گواهی SSL (روز مانده)', default: 14, min: 1, max: 90 },
  { key: 'monitoring.alert_backup_age_hours', group: 'monitoring', type: 'number', label: 'هشدار کهنگی آخرین بکاپ موفق (ساعت)', default: 36, min: 1, max: 336 },
  { key: 'monitoring.ssl_check_host', group: 'monitoring', type: 'text', label: 'میزبان بررسی گواهی SSL', hint: 'خالی یعنی دامنهٔ APP_URL؛ فقط وقتی پورت ۴۴ سرور مقصد باز باشد نتیجه قطعی است.', default: '' },
];

export const SETTINGS_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

export function settingDef(key: string): SettingDef | undefined {
  return SETTINGS_BY_KEY.get(key);
}

export function defaultValues(): Record<string, string | number | boolean> {
  return Object.fromEntries(SETTINGS.map((s) => [s.key, s.default]));
}

export function publicKeys(): string[] {
  return SETTINGS.filter((s) => s.public).map((s) => s.key);
}
