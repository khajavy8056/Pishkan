import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft, BookOpen, CheckCircle2, ChevronLeft, Clock3, FileCheck2, FileText,
  Headphones, LockKeyhole, Mail, MapPin, Phone, Printer, ShieldCheck, Sparkles,
} from 'lucide-react';
import { PublicLayout } from '../../components/public-layout';
import { api } from '../../lib/api';
import { useBrand } from '../../lib/brand';
import { useSeo } from '../../lib/seo';
import { telephoneHref, useSite } from '../../lib/site';

const DEFAULT_LAST_UPDATED = '۲۸ آذر ۱۴۰۵';

type LegalSettings = {
  terms?: string;
  privacy?: string;
  officeName?: string;
  supportPhone?: string;
  lastUpdated?: string;
};

type PolicySectionCopy = {
  id: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
  note?: string;
};

const termsSections = (brandName: string): PolicySectionCopy[] => [
  {
    id: 'terms-scope', title: '۱. دامنه و پذیرش شرایط',
    paragraphs: [
      `این سند شرایط استفاده از وب‌سایت، اپلیکیشن اندروید، حساب مشتری، کاتالوگ خدمات، ثبت و پیگیری درخواست، بارگذاری مدارک، پرداخت و کانال‌های پشتیبانی ${brandName} را توضیح می‌دهد. بخش‌هایی از این شرایط که به کارتان مربوط است با بازدید، ساخت حساب، ثبت درخواست یا استفاده از خدمت اجرا می‌شود.`,
      'پیش از ثبت هر خدمت، توضیحات همان خدمت، مدارک لازم، هزینه‌ها، مهلت‌ها و محدودیت‌های آن را جداگانه بخوانید. شرایط اختصاصی صفحهٔ خدمت و فاکتور، در کنار این سند و قوانین لازم‌الاجرا، جزئیات همان درخواست را مشخص می‌کنند. اگر با شرایط مرتبط موافق نیستید، درخواست را ثبت یا پرداخت را تکمیل نکنید.',
    ],
  },
  {
    id: 'terms-role', title: '۲. نقش سامانه و حدود خدمات',
    paragraphs: [
      `${brandName} بستر ثبت، سامان‌دهی و پیگیری خدماتی است که در صفحهٔ هر خدمت معرفی می‌شوند. این سامانه به‌خودی‌خود مرجع دولتی، بانک، بیمه‌گر، دادگاه یا صادرکنندهٔ مجوز و سند رسمی نیست؛ مگر آنکه در یک خدمت مشخص، نقش دیگری صریحاً اعلام شده باشد.`,
      'رسیدگی یا تصمیم نهایی دربارهٔ درخواست‌هایی که به سازمان، بانک، بیمه‌گر یا سامانهٔ رسمی دیگری وابسته‌اند با همان مرجع است. ثبت درخواست یا پرداخت هزینه، تضمین‌کنندهٔ پذیرش، صدور نتیجه، زمان مشخص یا تأیید از سوی مرجع بیرونی نیست. زمان‌های اعلام‌شده، تا وقتی صریحاً تعهد دیگری داده نشده، برآورد هستند و ممکن است با نقص مدرک، صف رسیدگی، تعطیلی یا اختلال سامانهٔ بیرونی تغییر کنند.',
      'مقاله‌ها، پاسخ دستیار هوشمند و راهنماهای عمومی برای آگاهی اولیه‌اند؛ جایگزین مقررات روزِ مرجع رسمی یا مشاورهٔ تخصصی حقوقی، مالی، پزشکی و اداری نیستند. برای تصمیم مهم، منبع رسمی و شرایط روز همان خدمت را بررسی کنید.',
    ],
  },
  {
    id: 'terms-account', title: '۳. حساب کاربری و مسئولیت دسترسی',
    paragraphs: [
      'ورود مشتریان با شمارهٔ موبایل و کد یک‌بارمصرف انجام می‌شود. شمارهٔ فعال و در دسترس خود را وارد کنید، کد تأیید را محرمانه نگه دارید و آن را در اختیار هیچ‌کس—از جمله فردی که خود را پشتیبان معرفی می‌کند—قرار ندهید. کارکنان و مدیران از درگاه جداگانه و روش‌های ورود مخصوص خود استفاده می‌کنند.',
      'اطلاعات پروفایل و فرم خدمت باید درست، کامل و به‌روز باشد. اگر دسترسی به شمارهٔ موبایل یا حساب خود را از دست دادید، یا فعالیتی را نمی‌شناسید، از راه‌های پشتیبانی اعلام‌شده اطلاع دهید. فعالیت‌هایی که با نشست معتبر حساب شما انجام شده‌اند ممکن است تا زمان بررسی به حساب شما منتسب شوند.',
      'اگر به نمایندگی از شخص دیگری اقدام می‌کنید، اختیار و رضایت لازم را داشته باشید. برای ثبت اطلاعات افراد زیر سن قانونی، ولی یا قیم قانونی باید مجوز و رضایت‌های لازم را فراهم کند.',
    ],
  },
  {
    id: 'terms-conduct', title: '۴. استفادهٔ مجاز و رفتارهای ممنوع',
    paragraphs: ['استفاده از سامانه باید قانونی، منصفانه و محدود به هدف واقعی خدمت باشد. شما متعهد می‌شوید که:'],
    bullets: [
      'هویت، اطلاعات، مدارک و مجوزهای لازم را درست ارائه کنید و از جعل، تحریف یا استفاده از مدارک متعلق به دیگری بدون مجوز خودداری کنید.',
      'برای دور زدن احراز هویت یا کنترل‌های امنیتی، دسترسی غیرمجاز، ارسال بدافزار، ایجاد اختلال، فشار غیرعادی بر سامانه، استخراج خودکار داده یا مهندسی معکوس تلاش نکنید.',
      'حقوق اشخاص ثالث، محرمانگی دیگران، حقوق مالکیت فکری و قوانین جاری را رعایت کنید و از سامانه برای کلاهبرداری، مزاحمت یا ارسال محتوای غیرقانونی استفاده نکنید.',
      'رمز، کد یک‌بارمصرف، رمز پویا، CVV2 یا اطلاعات محرمانهٔ بانکی را در پیام، گفت‌وگو یا برای کارکنان ارسال نکنید؛ فقط داده‌هایی را که فرم رسمی همان خدمت لازم می‌داند وارد کنید.',
    ],
  },
  {
    id: 'terms-requests', title: '۵. ثبت درخواست، مدارک و پیگیری',
    paragraphs: [
      'پیش از تأیید نهایی، شرح خدمت، پیش‌نیازها، مدارک، مبلغ و شیوهٔ انجام را بررسی کنید. مدارک باید خوانا، معتبر، کامل و متعلق به متقاضی یا شخصی باشند که به‌طور مجاز نمایندگی می‌کنید. از بارگذاری مدارک اضافی یا نامرتبط خودداری کنید و نسخهٔ اصلی مدارک و رسیدهای خود را تا پایان کار نگه دارید.',
      'دفتر یا کارشناس مجاز می‌تواند برای تکمیل پرونده مدرک یا توضیح بیشتری بخواهد، مدرک ناخوانا را برای اصلاح بازگرداند یا در صورت ناقص‌بودن، ناسازگاری، نبود پیش‌نیاز یا منع قانونی، رسیدگی را متوقف یا درخواست را نپذیرد. تأخیر در پاسخ شما، نقص اطلاعات یا اختلال مرجع بیرونی می‌تواند زمان انجام را افزایش دهد.',
      'پس از ثبت، وضعیت پرونده و پیام‌های مربوط را از حساب خود دنبال کنید. تغییر وضعیت، ارجاع پرونده به کارشناس و اعلان‌های مرتبط ممکن است از طریق پنل، پیامک، ایمیل یا اعلان دستگاه انجام شود. ثبت دوبارهٔ یک درخواست یا پرداخت پیش از بررسی وضعیت قبلی می‌تواند باعث ایجاد پرونده یا تراکنش تکراری شود؛ ابتدا کد پیگیری و سابقه را بررسی کنید.',
    ],
  },
  {
    id: 'terms-fees', title: '۶. هزینه‌ها، فاکتور و پرداخت',
    paragraphs: [
      'هزینهٔ قابل پرداخت، واحد پول، اقلام فاکتور و هر هزینهٔ جداگانه‌ای که در صفحهٔ خدمت یا فاکتور نمایش داده شود، مبنای پرداخت همان درخواست است. حق‌الزحمهٔ دفتر را با هزینهٔ سازمان، بانک، بیمه‌گر، پست یا سایر اشخاص ثالث یکی ندانید؛ هرجا امکان داشته باشد این اقلام جداگانه توضیح داده می‌شوند. اگر مبلغ یا هزینهٔ دیگری پس از بررسی پرونده لازم شود، باید در پرونده یا فاکتور مربوط به شما اعلام شود.',
      'روش پرداخت بر اساس گزینه‌هایی است که هنگام ثبت یا پرداخت نشان داده می‌شود؛ ممکن است درگاه آنلاین یا کیف پول، در صورت فعال‌بودن، در دسترس باشد. پرداخت در صفحهٔ میزبانی‌شدهٔ ارائه‌دهندهٔ پرداخت انجام می‌شود و وضعیت آن پس از تأیید سروری ثبت می‌شود. صرف بازگشت مرورگر از درگاه، رسید قطعی پرداخت محسوب نمی‌شود؛ نتیجه و رسید را در پنل بررسی کنید.',
      'شرایط لغو درخواست و بازپرداخت به مرحلهٔ پرونده، انجام یا شروع کار، هزینه‌های پرداخت‌شده به مراجع بیرونی، وضعیت تراکنش، روش پرداخت و مقررات لازم‌الاجرا بستگی دارد. درخواست بررسی بازپرداخت را با شمارهٔ پیگیری از پشتیبانی مطرح کنید. بازپرداختِ مبلغی که به مرجع ثالث پرداخت یا برای انجام خدمت هزینه شده ممکن است از اختیار دفتر خارج باشد؛ حقوقی که قانون به‌صورت آمره برای شما مقرر کرده، با این سند محدود نمی‌شود.',
    ],
  },
  {
    id: 'terms-external', title: '۷. سامانه‌ها و ارائه‌دهندگان بیرونی',
    paragraphs: [
      `برخی مراحل به سامانه‌های رسمی، درگاه‌های پرداخت، اپراتور پیامک، ایمیل، اعلان تلفن همراه، زیرساخت میزبانی یا پردازشگرهای دیگر وابسته‌اند. هر ارائه‌دهنده تابع شرایط، سیاست حریم خصوصی و دسترس‌پذیری خودش است. ${brandName} برای قطعی، تغییر ضوابط یا تأخیری که خارج از کنترل متعارف آن باشد، نتیجهٔ قطعی یا زمان تضمین‌شده وعده نمی‌دهد؛ در چنین وضعی وضعیت پرونده را از راه پشتیبانی پیگیری کنید.`,
    ],
  },
  {
    id: 'terms-content', title: '۸. مالکیت محتوا و مدارک شما',
    paragraphs: [
      `نرم‌افزار، نام و نشان، طراحی، متن‌ها و محتوای تهیه‌شده برای سامانه متعلق به ${brandName} یا صاحبان مجاز آن است. استفادهٔ شخصی برای انتخاب و پیگیری خدمت مجاز است؛ بازنشر تجاری، کپی‌برداری گسترده، حذف نشانهٔ مالکیت یا استفاده‌ای که حقوق دیگران را نقض کند، بدون مجوز کتبی مجاز نیست.`,
      'حقوق شما نسبت به مدارکی که خودتان ارائه می‌کنید محفوظ است. برای دریافت، بررسی، انتقال به کارشناس مجاز یا مرجع مرتبط، نگهداری پرونده و پاسخ‌گویی به درخواست، مجوز محدود و غیرانحصاریِ پردازش همان مدارک را در حد لازم به دفتر می‌دهید. این مجوز به معنی اجازهٔ استفادهٔ تبلیغاتی یا انتشار عمومی مدارک شما نیست.',
    ],
  },
  {
    id: 'terms-availability', title: '۹. دسترس‌پذیری و محدودیت مسئولیت',
    paragraphs: [
      'برای امنیت و پایداری سامانه تلاش می‌کنیم، اما دسترسی بی‌وقفه، نبود خطا یا کارکرد تمام خدمات بیرونی را تضمین نمی‌کنیم. نگهداری فنی، اختلال شبکه، محدودیت دستگاه، حوادث خارج از کنترل متعارف یا تغییر مقررات ممکن است دسترسی یا روند کار را موقتاً مختل کند.',
      'در حدودی که قانون اجازه می‌دهد، مسئولیت سامانه نسبت به تأخیر ناشی از مرجع بیرونی، اطلاعات یا مدارک نادرست کاربر، قطعی عمومی شبکه یا حادثهٔ خارج از کنترل متعارف محدود است. هیچ بند این سند مسئولیت‌هایی را که قانون قابل اسقاط نمی‌داند، از بین نمی‌برد.',
    ],
  },
  {
    id: 'terms-restriction', title: '۱۰. توقف یا محدودکردن دسترسی',
    paragraphs: [
      'برای حفاظت از حساب‌ها، پرونده‌ها و پایداری سرویس، در صورت ظن معقول به تقلب، جعل، سوءاستفاده، نقض امنیت، تخلف از این شرایط یا دستور مرجع صالح می‌توان دسترسی یا بخشی از خدمت را موقتاً محدود کرد. هرجا قانون و امنیت اجازه دهد، علت و مسیر پیگیری به شما اعلام می‌شود. محدودیت دسترسی، سوابق مالی یا پرونده‌ای را که نگهداری آن الزام قانونی یا عملیاتی دارد، خودبه‌خود حذف نمی‌کند.',
    ],
  },
  {
    id: 'terms-changes', title: '۱۱. تغییر شرایط و رسیدگی به اختلاف',
    paragraphs: [
      'ممکن است برای هماهنگی با تغییر خدمت، فناوری یا مقررات، این شرایط به‌روزرسانی شوند. نسخهٔ منتشرشده در همین صفحه و تاریخ بازنگری آن ملاک اطلاع‌رسانی است؛ تغییر مهم، هرجا لازم باشد، از طریق اعلان مناسب نیز اعلام می‌شود. ادامهٔ استفاده پس از تاریخ اجرای تغییر، فقط در حدودی به معنی پذیرش است که قانون اجازه دهد؛ در مواردی که رضایت جداگانه لازم باشد، آن رضایت جداگانه دریافت خواهد شد.',
      'اگر دربارهٔ خدمت، مبلغ یا اطلاعات خود اختلاف یا پرسشی دارید، ابتدا با کد پیگیری از پشتیبانی دفتر درخواست بررسی کنید تا سوابق قابل تطبیق باشد. این مسیر، حق مراجعهٔ شما به مراجع قانونی و نظارتی صالح را محدود نمی‌کند. قوانین لازم‌الاجرای جمهوری اسلامی ایران در موارد مربوط اعمال می‌شوند.',
    ],
  },
];

const privacySections = (brandName: string, responsibleName: string): PolicySectionCopy[] => [
  {
    id: 'privacy-controller', title: '۱. چه کسی مسئول اطلاعات شماست؟',
    paragraphs: [
      `این سیاست مربوط به وب‌سایت و اپلیکیشن ${brandName}، پنل مشتری، گفت‌وگوی پشتیبانی و فرایندهای ثبت و پیگیری خدمات است. مسئول ادارهٔ سامانه و رسیدگی اولیه به درخواست‌های حریم خصوصی، ${responsibleName} است؛ راه‌های تماس در انتهای همین صفحه آمده است.`,
      'برای هر خدمت، ممکن است سازمان دولتی، بانک، بیمه‌گر یا ارائه‌دهندهٔ مستقل نیز نسبت به بخشی از اطلاعاتی که مستقیماً در سامانهٔ خود دریافت می‌کند، مسئول جداگانه باشد. در آن مرحله، سیاست و اطلاعیهٔ همان مرجع نیز اعمال می‌شود.',
    ],
  },
  {
    id: 'privacy-data', title: '۲. چه اطلاعاتی دریافت می‌کنیم؟',
    paragraphs: ['فقط داده‌هایی که برای حساب، خدمت درخواستی، پشتیبانی، پرداخت، امنیت یا کارکرد فنی لازم‌اند یا خودتان در اختیار ما می‌گذارید، ممکن است پردازش شوند:'],
    bullets: [
      'اطلاعات حساب و تماس: نام، شمارهٔ موبایل، کد تأیید، و در صورت نیازِ خدمت، شناسه‌های هویتی، نشانی، شهر، ایمیل یا اطلاعات تکمیلی پروفایل.',
      'اطلاعات پرونده: نوع خدمت، پاسخ فرم‌ها، کد پیگیری، وضعیت و تاریخچهٔ مراحل، پیام‌های شما با دفتر، مدارک و فایل‌هایی که برای همان خدمت بارگذاری می‌کنید.',
      'اطلاعات مالی: مبلغ و اقلام فاکتور، کیف پول، روش پرداخت، شناسه و مرجع تراکنش، وضعیت تأیید یا بازپرداخت. پرداخت در درگاه ارائه‌دهنده انجام می‌شود؛ اطلاعات کامل کارت بانکی، CVV2 و رمز پویا را در فرم یا گفت‌وگوهای این سامانه وارد نکنید.',
      'اطلاعات پشتیبانی و ارتباط: متن تیکت یا گفت‌وگو، نام و شماره‌ای که در گفت‌وگوی مهمان می‌نویسید، و پاسخ‌هایی که از پیامک، ایمیل یا اعلان دریافت می‌کنید.',
      'اطلاعات فنی و امنیتی: نشانی IP، نوع مرورگر و دستگاه، زمان و شناسهٔ درخواست، رخدادهای ورود و نشست، خطاهای فنی و اطلاعات لازم برای جلوگیری از سوءاستفاده. برای اعلان دستگاه نیز ممکن است شناسهٔ اشتراک اعلان ذخیره شود.',
      'گفت‌وگو با دستیار هوشمند: پیام‌ها، تاریخچهٔ محدود مکالمه و زمینه‌ای که برای پاسخ یا هدایت به خدمت لازم است؛ جزئیات پردازش بیرونی در بخش «دستیار و پردازشگرها» آمده است.',
    ],
  },
  {
    id: 'privacy-purposes', title: '۳. چرا از اطلاعات استفاده می‌کنیم؟',
    paragraphs: ['اطلاعات برای هدف‌های مشخص و متناسب با رابطهٔ شما با سامانه استفاده می‌شوند، از جمله:'],
    bullets: [
      'ساخت و ایمن‌سازی حساب، تأیید شمارهٔ موبایل، تشخیص نشست معتبر و پیشگیری از دسترسی غیرمجاز یا تقلب.',
      'ثبت، ارزیابی، ارجاع، انجام و پیگیری خدمت؛ تطبیق مدارک؛ پاسخ به پرسش‌ها و تماس دربارهٔ نقص یا تغییر پرونده.',
      'صدور فاکتور، ثبت پرداخت و بازپرداخت، تطبیق تراکنش با درگاه و نگهداری سوابق مالی مورد نیاز.',
      'ارسال پیام‌های ضروری دربارهٔ کد ورود، وضعیت پرونده، پرداخت، پاسخ پشتیبانی یا هشدار امنیتی از کانال‌های فعال‌شده.',
      'پاسخ‌گویی به پشتیبانی، بررسی شکایت یا درخواست شما، حفظ سوابق لازم و انجام تعهدات قانونی یا حسابرسی.',
      'تشخیص خطا، حفاظت از زیرساخت، بررسی رخدادهای امنیتی و بهبود کارکرد سامانه؛ آمار بازدید فقط در صورت فعال‌بودن ابزار تحلیل در تنظیمات سایت.',
    ],
  },
  {
    id: 'privacy-sharing', title: '۴. چه کسانی ممکن است داده را ببینند؟',
    paragraphs: ['اطلاعات شخصی به فروش یا اجاره گذاشته نمی‌شود. انتقال یا دسترسی فقط در حد نیاز یکی از این موارد انجام می‌شود:'],
    bullets: [
      'کارکنان یا کارشناسان مجاز دفتر که برای همان پرونده یا پشتیبانی به داده نیاز دارند؛ دسترسی‌ها بر اساس نقش محدود و رخدادهای مهم در سوابق سامانه ثبت می‌شوند.',
      'مرجع رسمی، سازمان یا ارائه‌دهندهٔ خدمت مرتبط، فقط در حدی که انجام درخواست یا الزام قانونی نیاز داشته باشد؛ مدارک را از مسیر و برای خدمت مشخص ارسال کنید.',
      'پردازشگرهای فنیِ لازم برای پرداخت، پیامک، ایمیل، اعلان، میزبانی، امنیت شبکه یا پشتیبان‌گیری. هرکدام فقط در حدود وظیفهٔ خود به دادهٔ متناسب دسترسی می‌گیرند.',
      'مرجع صالح، در صورت وجود الزام قانونی معتبر یا برای حفاظت از حقوق، امنیت کاربران و سامانه، در حدی که قانون اجازه یا الزام می‌کند.',
    ],
    note: 'ارائه‌دهنده‌های بیرونی ممکن است بر اساس محل و تنظیمات عملیاتی در حوزهٔ قضایی دیگری پردازش انجام دهند؛ سیاست و دورهٔ نگهداری خودشان نیز ممکن است اعمال شود.',
  },
  {
    id: 'privacy-processors', title: '۵. درگاه پرداخت، پیام‌رسانی، تحلیل و دستیار هوشمند',
    paragraphs: [
      'درگاه‌های پرداخت پیکربندی‌شده (برای نمونه زرین‌پال یا زیبال) صفحهٔ پرداخت خود را ارائه می‌کنند. سامانه برای ثبت و تطبیق پرداخت، مبلغ، شناسه/مرجع و نتیجهٔ تراکنش را دریافت می‌کند؛ اطلاعات کامل کارت، CVV2 و رمز پویا را در این صفحه وارد نکنید و فقط نشانی پرداختی را ادامه دهید که از فرایند رسمی سامانه باز شده است.',
      'برای کد ورود و پیام‌های پرونده ممکن است شمارهٔ موبایل و متن پیام به سرویس پیامک تنظیم‌شده ارسال شود. ایمیل، اعلان Firebase/سرویس اعلان دیگر و زیرساخت‌های میزبانی یا امنیت شبکه نیز در صورت فعال‌بودن، دادهٔ لازم برای تحویل یا حفاظت سرویس را پردازش می‌کنند. پیام‌های عملیاتی را از پیام تبلیغاتی جدا در نظر بگیرید؛ اعلان‌های امنیتی و تراکنشی ممکن است برای انجام خدمت ضروری باشند.',
      'دستیار به‌طور پیش‌فرض می‌تواند از موتور داخلی استفاده کند. اگر دفتر یک endpoint مدل زبانی سازگار با OpenAI را فعال کرده باشد، متن جاری شما، حداکثر بخشی از تاریخچهٔ اخیر و زمینهٔ لازم برای پاسخ ممکن است به نشانی همان سرویس ارسال شود؛ endpoint می‌تواند بیرونی یا خودمیزبان باشد. اگر جست‌وجوی رسمی وب فعال باشد، پرسش جست‌وجو نیز ممکن است برای یافتن منابع رسمی به سرویس جست‌وجوی پیکربندی‌شده فرستاده شود. سیاست نگهداری و استفادهٔ ارائه‌دهندهٔ مدل/جست‌وجو خارج از کنترل کامل دفتر است.',
      'ابزار تحلیل، از جمله Google Tag Manager/Google Analytics، فقط در صورت پیکربندی فعال می‌شود و برای صفحات عمومی به کار می‌رود؛ ابزارهای تحلیل ممکن است شناسه‌های مرورگر، بازدید صفحه و دادهٔ فنی را طبق سیاست خود پردازش کنند. می‌توانید کوکی‌ها یا ذخیره‌سازی مرورگر را محدود کنید؛ ممکن است بعضی قابلیت‌ها درست کار نکنند.',
      'اگر نقشهٔ تعاملی در صفحهٔ تماس فعال باشد، مرورگر برای نمایش کاشی‌های نقشه به OpenStreetMap متصل می‌شود؛ آن سرویس نشانی IP و اطلاعات فنی معمول اتصال را دریافت می‌کند. می‌توانید از بارگذاری نقشه صرف‌نظر کنید و همچنان نشانی دفتر و پیوند مسیریابی را ببینید.',
    ],
    note: 'کد ورود، رمز عبور، رمز پویا، اطلاعات کامل کارت، تصویر کامل مدرک هویتی یا اطلاعات محرمانه را در گفت‌وگوی دستیار وارد نکنید. پاسخ دستیار راهنمای اولیه است؛ ثبت واقعی درخواست تنها پس از تأیید صریح شما و از مسیر اصلی سامانه انجام می‌شود.',
  },
  {
    id: 'privacy-cookies', title: '۶. کوکی‌ها و فضای ذخیره‌سازی دستگاه',
    paragraphs: [
      'برای ورود و حفظ نشست از کوکی ضروریِ نشست استفاده می‌شود؛ این کوکی با ویژگی‌های HttpOnly و SameSite=Lax تنظیم می‌شود و ویژگی Secure بر اساس تنظیم استقرار تعیین می‌شود. مدت اعتبار آن تابع زمان نشست و تنظیمات سامانه است. مسدودکردن کوکی ضروری می‌تواند ورود یا بخش‌هایی از پنل را مختل کند.',
      'مرورگر یا اپ ممکن است برای ترجیحات نمایشی، ادامهٔ موقت یک فرایند، شناسهٔ گفت‌وگوی پشتیبانی، اعلان‌ها یا ارجاع، از localStorage یا sessionStorage استفاده کند. این موارد با کوکی نشست فرق دارند و می‌توانید آن‌ها را از تنظیمات مرورگر پاک کنید؛ پاک‌سازی ممکن است سابقهٔ موقت یا دسترسی به گفت‌وگوی مهمان را از همان دستگاه از بین ببرد.',
      'اگر تحلیل بازدید فعال باشد، ابزار مربوط ممکن است کوکی یا شناسهٔ مشابه ایجاد کند. تنظیمات حریم خصوصی مرورگر و افزونه‌های مسدودکننده در اختیار شماست؛ خاموش‌کردن آن‌ها به معنی حذف خودکار سوابقی نیست که قبلاً در چارچوب قانونی ثبت شده‌اند.',
    ],
  },
  {
    id: 'privacy-retention', title: '۷. مدت نگهداری و حذف اطلاعات',
    paragraphs: [
      'اطلاعات پرونده، اسناد، پرداخت و مکاتبات تا زمانی نگهداری می‌شوند که برای انجام خدمت، پشتیبانی، رسیدگی به اختلاف، حسابرسی یا رعایت الزام قانونی لازم باشند. مدت دقیق برای همهٔ داده‌ها یکسان نیست و به نوع خدمت، مرحلهٔ پرونده، تنظیمات عملیاتی و مقررات مربوط بستگی دارد.',
      'سیاست فنی فعلی برای لاگ‌های فنی ساختاریافته، نگهداری کوتاه‌مدت (۷ روز) است؛ سوابق حسابرسی و رخدادهای امنیتی دورهٔ جداگانه دارند و بر اساس تنظیمات و نیاز حفاظتی نگهداری می‌شوند. فایل‌ها و سابقهٔ مالی ممکن است تا پایان نیاز پرونده یا دورهٔ قانونی باقی بمانند. حذف از سامانهٔ اصلی لزوماً به معنی حذف فوری از نسخه‌های پشتیبان در همان لحظه نیست؛ نسخه‌های پشتیبان طبق چرخهٔ امن نگهداری و بازنویسی می‌شوند.',
      'نشست دسترسی گفت‌وگوی مهمان می‌تواند پس از ۳۰ روز منقضی شود؛ انقضای دسترسی به نشست به‌تنهایی به معنی پاک‌شدن فوری همهٔ پیام‌های ثبت‌شده نیست. برای بررسی نگهداری یا حذف دادهٔ مشخص، درخواست خود را از طریق پشتیبانی بفرستید.',
    ],
  },
  {
    id: 'privacy-security', title: '۸. امنیت و محرمانگی',
    paragraphs: [
      'اقدام‌های فنی و سازمانی متناسب با نوع داده به کار گرفته می‌شوند؛ از جمله استفاده از HTTPS در محیط عملیاتی، کوکی نشست HttpOnly، کنترل دسترسی بر اساس نقش، ثبت رخدادهای امنیتی، محدودیت درخواست و کنترل فایل‌های بارگذاری‌شده. دسترسی کارکنان باید به نیاز کاری محدود باشد.',
      'هیچ سامانه‌ای در برابر همهٔ خطرها مصون نیست. از دستگاه و شمارهٔ خود محافظت کنید، کد ورود را به اشتراک نگذارید و اگر احتمال افشای اطلاعات یا دسترسی غیرمجاز می‌دهید، هرچه زودتر با پشتیبانی تماس بگیرید تا نشست یا پرونده بررسی شود.',
    ],
  },
  {
    id: 'privacy-rights', title: '۹. انتخاب‌ها و درخواست‌های شما',
    paragraphs: ['شما می‌توانید از داخل حساب یا از راه پشتیبانی درخواست‌های زیر را مطرح کنید:'],
    bullets: [
      'مشاهده و اصلاح اطلاعات پروفایل و درخواست اصلاح داده‌ای که نادرست یا ناقص است.',
      'درخواست اطلاع از داده‌های مرتبط با حساب، دسترسی یا دریافت نسخهٔ قابل ارائه، تا جایی که احراز هویت و حقوق اشخاص دیگر اجازه دهد.',
      'درخواست بستن حساب یا حذف داده‌ای که دیگر برای خدمت یا الزام قانونی لازم نیست. ممکن است برای تکمیل پرونده، تسویه، پیشگیری از تقلب یا نگهداری قانونی، بخشی از سوابق حذف نشود یا تا پایان دورهٔ لازم باقی بماند.',
      'مدیریت اعلان‌های غیرضروری از تنظیمات دستگاه/مرورگر یا کانال پشتیبانی. خاموش‌کردن پیام‌های ضروری ورود، امنیت یا وضعیت تراکنش ممکن است ممکن نباشد.',
    ],
    note: 'برای حفاظت از اطلاعات، ممکن است پیش از اجرای درخواست، مالکیت حساب یا اختیار نمایندگی شما احراز شود. درخواست به معنی حذف خودکار فوری نیست؛ نتیجه و محدودیت قانونی آن بررسی و اعلام می‌شود.',
  },
  {
    id: 'privacy-minors', title: '۱۰. اطلاعات افراد دیگر و افراد زیر سن قانونی',
    paragraphs: [
      'اطلاعات شخص دیگری را فقط در صورتی وارد کنید که برای انجام خدمت لازم و مجاز باشید. در صورت ثبت درخواست برای فرد زیر سن قانونی یا فردی که نمایندهٔ قانونی دارد، رضایت و مدارک نمایندگی لازم را فراهم کنید. اگر متوجه شدید اطلاعاتی بدون مجوز در اختیار سامانه قرار گرفته، موضوع را از طریق پشتیبانی اعلام کنید.',
    ],
  },
  {
    id: 'privacy-updates', title: '۱۱. تغییر این سیاست و تماس',
    paragraphs: [
      'در صورت تغییر ابزارها، فرایندها یا مقررات، این سیاست ممکن است بازنگری شود. نسخهٔ جاری و تاریخ آخرین به‌روزرسانی در ابتدای همین صفحه نمایش داده می‌شود؛ در صورت تغییر اساسی، هرجا لازم باشد از راه مناسب اطلاع‌رسانی می‌کنیم.',
      'برای پرسش، دسترسی، اصلاح، اعتراض یا درخواست حذف اطلاعات، از پشتیبانی داخل حساب یا اطلاعات تماس همین صفحه استفاده کنید. لطفاً در پیام عمومی، کد یک‌بارمصرف، رمز، شمارهٔ کامل کارت یا تصویر مدرک را ارسال نکنید.',
    ],
  },
];

const faqItems = [
  { q: 'آیا ثبت درخواست به معنی تأیید آن توسط سازمان دولتی است؟', a: 'خیر. سامانه درخواست را برای پیگیری و انجام مراحل خدمت سامان‌دهی می‌کند؛ تصمیم رسمی، پذیرش و زمان نهایی در اختیار مرجع مربوط است.' },
  { q: 'آیا مشتری برای ورود رمز عبور دارد؟', a: 'ورود مشتریان با شمارهٔ موبایل و کد یک‌بارمصرف انجام می‌شود. کد را فقط در فرم ورود رسمی وارد کنید و برای هیچ‌کس نفرستید.' },
  { q: 'آیا اطلاعات کارت بانکی در سامانه ثبت می‌شود؟', a: 'پرداخت در صفحهٔ ارائه‌دهندهٔ درگاه انجام می‌شود. سامانه مبلغ، شناسه و نتیجهٔ تراکنش را برای تطبیق نگه می‌دارد؛ اطلاعات کامل کارت، CVV2 یا رمز پویا را در سامانه یا گفت‌وگو وارد نکنید.' },
  { q: 'آیا پیام‌های دستیار هوشمند برای یک مدل بیرونی ارسال می‌شوند؟', a: 'موتور داخلی ممکن است بدون سرویس مدل بیرونی کار کند؛ اگر endpoint مدل یا جست‌وجوی وب فعال باشد، پیام و بخشی از زمینهٔ مکالمه می‌تواند برای پاسخ به پردازشگر پیکربندی‌شده ارسال شود. اطلاعات حساس را در چت ننویسید.' },
  { q: 'چطور حساب یا اطلاعاتم را اصلاح یا حذف کنم؟', a: 'اطلاعات پروفایل را از پنل خود اصلاح کنید یا با ذکر کد پیگیری از پشتیبانی درخواست بررسی، نسخه یا حذف دهید. داده‌هایی که برای پرونده، تسویه، امنیت یا قانون لازم‌اند ممکن است تا پایان نیاز نگهداری شوند.' },
];

const navigationItems = [
  { id: 'terms', label: 'شرایط استفاده', icon: FileText },
  { id: 'privacy', label: 'سیاست حریم خصوصی', icon: ShieldCheck },
  { id: 'privacy-data', label: 'اطلاعاتی که دریافت می‌شود', icon: LockKeyhole },
  { id: 'privacy-rights', label: 'انتخاب‌ها و حقوق شما', icon: CheckCircle2 },
  { id: 'legal-faq', label: 'پرسش‌های متداول', icon: BookOpen },
  { id: 'legal-contact', label: 'راه‌های تماس', icon: Headphones },
];

function PolicySection({ section }: { section: PolicySectionCopy }) {
  return (
    <section id={section.id} className="scroll-mt-28 border-b border-line py-6 last:border-0 sm:py-8">
      <h3 className="text-base font-extrabold leading-8 text-navy-900 sm:text-lg">{section.title}</h3>
      <div className="mt-2 space-y-3 text-sm leading-8 text-navy-700 sm:text-[15px]">
        {section.paragraphs.map((paragraph, index) => <p key={`${section.id}-p-${index}`}>{paragraph}</p>)}
        {section.bullets && (
          <ul className="space-y-2 pr-5 marker:text-accent">
            {section.bullets.map((bullet, index) => <li key={`${section.id}-b-${index}`} className="ps-1">{bullet}</li>)}
          </ul>
        )}
        {section.note && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-7 text-amber-900">
            <b>نکته: </b>{section.note}
          </p>
        )}
      </div>
    </section>
  );
}

function CustomLegalText({ text }: { text?: string }) {
  if (!text?.trim()) return null;
  const paragraphs = text.trim().split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  return (
    <div className="divide-y divide-line">
      {paragraphs.map((paragraph, index) => (
        <p key={`legal-custom-${index}`} className="whitespace-pre-wrap py-5 text-sm leading-8 text-navy-700 first:pt-6 last:pb-6 sm:text-[15px]">{paragraph}</p>
      ))}
    </div>
  );
}

export function LegalPage() {
  const brand = useBrand();
  const { setting } = useSite();
  const [settings, setSettings] = useState<LegalSettings | null>(null);
  const officeName = settings?.officeName?.trim() || setting('office.name').trim() || brand.name;
  const officeLegalName = setting('office.legal_name').trim();
  const officeRegistrationNumber = setting('office.registration_number').trim();
  const officeLicenseNumber = setting('office.license_number').trim();
  const officeLicenseIssuer = setting('office.license_issuer').trim();
  const terms = useMemo(() => termsSections(brand.name), [brand.name]);
  const privacy = useMemo(() => privacySections(brand.name, officeLegalName || officeName), [brand.name, officeLegalName, officeName]);
  const supportPhone = settings?.supportPhone?.trim() || setting('contact.phone').trim() || setting('office.phone').trim();
  const officeEmail = setting('office.email').trim();
  const officeAddress = setting('contact.address').trim() || setting('office.address').trim();
  const workingHours = setting('office.working_hours').trim();
  const lastUpdated = settings?.lastUpdated?.trim() || DEFAULT_LAST_UPDATED;

  useSeo({
    title: `شرایط استفاده و حریم خصوصی | ${brand.name}`,
    description: `شرایط استفاده از خدمات، پرداخت و پیگیری درخواست‌ها؛ سیاست حریم خصوصی، نوع داده‌های دریافتی، نگهداری و راه‌های درخواست اصلاح یا حذف اطلاعات در ${brand.name}.`,
    canonical: '/legal',
    type: 'website',
    ogTitle: `شرایط استفاده و حریم خصوصی | ${brand.name}`,
    ogDescription: `جزئیات خدمات، حریم خصوصی و شیوهٔ پیگیری درخواست‌های اطلاعاتی در ${brand.name}.`,
    siteName: brand.name,
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', name: `شرایط استفاده و حریم خصوصی | ${brand.name}`, url: typeof window !== 'undefined' ? `${window.location.origin}/legal` : '/legal', inLanguage: 'fa-IR' },
        { '@type': 'BreadcrumbList', itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'خانه', item: typeof window !== 'undefined' ? `${window.location.origin}/` : '/' },
          { '@type': 'ListItem', position: 2, name: 'شرایط و حریم خصوصی', item: typeof window !== 'undefined' ? `${window.location.origin}/legal` : '/legal' },
        ] },
      ],
    },
  });

  useEffect(() => {
    let active = true;
    api.get<{ data: LegalSettings }>('/api/settings/legal')
      .then((response) => { if (active) setSettings(response.data ?? {}); })
      .catch(() => { if (active) setSettings({}); });
    return () => { active = false; };
  }, []);

  return (
    <PublicLayout>
      <div className="legal-page-print mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-10 print:px-0 print:py-0">
        <nav aria-label="مسیر صفحه" className="mb-4 text-xs text-navy-500 print:hidden">
          <Link to="/" className="rounded underline-offset-4 hover:text-accent hover:underline">خانه</Link>
          <ChevronLeft aria-hidden="true" className="mx-1 inline size-3.5" />
          <span aria-current="page" className="font-semibold text-navy-700">شرایط و حریم خصوصی</span>
        </nav>

        <header className="relative overflow-hidden rounded-[1.75rem] border border-brand-200 bg-gradient-to-br from-brand-50 via-surface to-sky-50 p-5 shadow-soft dark:from-brand-950/50 dark:via-surface dark:to-sky-950/30 sm:p-8 lg:p-10 print:overflow-visible print:rounded-none print:border-0 print:bg-white print:p-0 print:shadow-none">
          <div aria-hidden="true" className="pointer-events-none absolute -left-10 -top-16 size-56 rounded-full bg-brand-400/10 blur-3xl print:hidden" />
          <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-surface/80 px-3 py-1.5 text-xs font-bold text-accent">
                <ShieldCheck aria-hidden="true" className="size-4" /> شفافیت، امنیت و حقوق شما
              </div>
              <h1 className="mt-4 text-2xl font-black leading-tight text-navy-950 sm:text-3xl lg:text-4xl">شرایط استفاده و حریم خصوصی</h1>
              <p className="mt-3 max-w-3xl text-sm leading-8 text-navy-700 sm:text-base">
                اینجا توضیح می‌دهیم خدمات چگونه ارائه می‌شوند، چه اطلاعاتی برای رسیدگی لازم است، چه کسانی به آن دسترسی دارند و برای اصلاح یا حذف اطلاعات از چه راهی اقدام کنید.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-navy-600">
                <span className="inline-flex items-center gap-1.5"><Clock3 aria-hidden="true" className="size-3.5" /> آخرین به‌روزرسانی: {lastUpdated}</span>
                <span className="inline-flex items-center gap-1.5"><FileCheck2 aria-hidden="true" className="size-3.5" /> زبان سند: فارسی</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 print:hidden">
              <a href="#terms" className="btn-primary btn-sm"><FileText aria-hidden="true" className="size-4" /> شرایط استفاده</a>
              <a href="#privacy" className="btn-ghost btn-sm"><ShieldCheck aria-hidden="true" className="size-4" /> حریم خصوصی</a>
              <button type="button" onClick={() => window.print()} className="btn-ghost btn-sm" aria-label="چاپ یا ذخیرهٔ صفحه به صورت PDF">
                <Printer aria-hidden="true" className="size-4" /> چاپ / ذخیره PDF
              </button>
            </div>
          </div>
        </header>

        <section aria-labelledby="legal-summary-title" className="mt-5 rounded-2xl border border-line bg-surface p-4 shadow-xs sm:p-5 print:hidden">
          <div className="flex items-start gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-accent"><BookOpen aria-hidden="true" className="size-5" /></div>
            <div>
              <h2 id="legal-summary-title" className="font-extrabold text-navy-900">خلاصهٔ سریع</h2>
              <p className="mt-1 text-sm leading-7 text-navy-600">برای تصمیم‌گیری، متن کامل هر دو بخش را بخوانید؛ این نکات جایگزین جزئیات زیر نیستند.</p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[
              { icon: LockKeyhole, title: 'ورود مشتری', body: 'با شمارهٔ موبایل و کد یک‌بارمصرف؛ کد را محرمانه نگه دارید.' },
              { icon: FileCheck2, title: 'مدارک و پرونده', body: 'فقط اطلاعات و مدارک لازم برای همان خدمت را ارسال کنید.' },
              { icon: CheckCircle2, title: 'پرداخت و فاکتور', body: 'مبلغ و وضعیت را در فاکتور و پنل بررسی کنید؛ بازگشت وجه وابسته به مرحلهٔ پرونده است.' },
              { icon: Sparkles, title: 'دستیار هوشمند', body: 'پاسخ‌ها راهنمای اولیه‌اند؛ در صورت فعال‌بودن پردازشگر بیرونی، متن گفتگو ممکن است برای پاسخ ارسال شود.' },
            ].map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-xl border border-line bg-surface-2/70 p-3">
                <h3 className="flex items-center gap-2 text-sm font-bold text-navy-900"><Icon aria-hidden="true" className="size-4 text-accent" />{title}</h3>
                <p className="mt-1 text-xs leading-6 text-navy-600">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <div className="mt-6 grid items-start gap-6 lg:grid-cols-[250px_minmax(0,1fr)] xl:gap-8 print:mt-4 print:block">
          <aside className="space-y-4 lg:sticky lg:top-24 print:hidden">
            <nav aria-label="فهرست این سند" className="rounded-2xl border border-line bg-surface p-3 shadow-xs">
              <h2 className="px-2 py-2 text-sm font-extrabold text-navy-900">فهرست مطالب</h2>
              <div className="grid grid-cols-2 gap-1 lg:grid-cols-1">
                {navigationItems.map(({ id, label, icon: Icon }) => (
                  <a key={id} href={`#${id}`} className="flex min-h-10 items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold leading-5 text-navy-700 transition hover:bg-brand-50 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-accent" />{label}
                  </a>
                ))}
              </div>
            </nav>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-6 text-amber-900">
              <b className="flex items-center gap-2"><LockKeyhole aria-hidden="true" className="size-4" /> نکتهٔ امنیتی</b>
              <p className="mt-2">کد ورود، رمز پویا، CVV2 و تصویر کامل مدرک را در چت یا برای افرادی که تماس می‌گیرند ارسال نکنید.</p>
            </div>
          </aside>

          <div className="min-w-0 space-y-6">
            <article id="terms" aria-labelledby="terms-title" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5 shadow-xs sm:p-7 print:rounded-none print:border-0 print:p-0 print:shadow-none">
              <header className="flex items-start gap-3 border-b border-line pb-5">
                <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-accent"><FileText aria-hidden="true" className="size-5" /></div>
                <div>
                  <p className="text-xs font-bold text-accent">بخش اول · استفاده از خدمات</p>
                  <h2 id="terms-title" className="mt-1 text-xl font-black text-navy-950">شرایط استفاده</h2>
                  <p className="mt-1 text-sm leading-7 text-navy-600">قواعد ثبت درخواست، مدارک، پرداخت، مسئولیت‌ها و رسیدگی.</p>
                </div>
              </header>
              {settings?.terms?.trim()
                ? <CustomLegalText text={settings.terms} />
                : <div className="divide-y divide-line">{terms.map((section) => <PolicySection key={section.id} section={section} />)}</div>}
            </article>

            <article id="privacy" aria-labelledby="privacy-title" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5 shadow-xs sm:p-7 print:mt-6 print:rounded-none print:border-0 print:p-0 print:shadow-none">
              <header className="flex items-start gap-3 border-b border-line pb-5">
                <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-800"><ShieldCheck aria-hidden="true" className="size-5" /></div>
                <div>
                  <p className="text-xs font-bold text-emerald-800 dark:text-emerald-800">بخش دوم · اطلاعات و انتخاب‌های شما</p>
                  <h2 id="privacy-title" className="mt-1 text-xl font-black text-navy-950">سیاست حریم خصوصی</h2>
                  <p className="mt-1 text-sm leading-7 text-navy-600">چه داده‌ای دریافت می‌شود، برای چه هدفی به‌کار می‌رود و چطور می‌توانید درخواست بررسی بدهید.</p>
                </div>
              </header>
              {settings?.privacy?.trim()
                ? <CustomLegalText text={settings.privacy} />
                : <div className="divide-y divide-line">{privacy.map((section) => <PolicySection key={section.id} section={section} />)}</div>}
            </article>

            <section id="legal-faq" aria-labelledby="legal-faq-title" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5 shadow-xs sm:p-7 print:mt-6 print:rounded-none print:border-0 print:p-0 print:shadow-none">
              <div className="flex items-center gap-3">
                <div className="grid size-10 place-items-center rounded-xl bg-surface-3 text-accent"><BookOpen aria-hidden="true" className="size-5" /></div>
                <div>
                  <p className="text-xs font-bold text-accent">پاسخ به سؤال‌های رایج</p>
                  <h2 id="legal-faq-title" className="text-lg font-black text-navy-950">پرسش‌های متداول</h2>
                </div>
              </div>
              <div className="mt-4 divide-y divide-line">
                {faqItems.map((item) => (
                  <details key={item.q} className="group py-3">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg py-1 text-sm font-bold leading-7 text-navy-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
                      {item.q}
                      <ChevronLeft aria-hidden="true" className="size-4 shrink-0 transition group-open:-rotate-90" />
                    </summary>
                    <p className="pt-2 pe-1 text-sm leading-7 text-navy-600">{item.a}</p>
                  </details>
                ))}
              </div>
            </section>

            <section id="legal-contact" aria-labelledby="legal-contact-title" className="scroll-mt-24 overflow-hidden rounded-2xl border border-brand-200 bg-gradient-to-l from-brand-50 to-surface p-5 shadow-xs sm:p-7 print:mt-6 print:rounded-none print:border-0 print:bg-white print:p-0 print:shadow-none">
              <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-bold text-accent">پاسخ‌گویی و درخواست‌های حریم خصوصی</p>
                  <h2 id="legal-contact-title" className="mt-1 text-lg font-black text-navy-950">برای پیگیری، با دفتر در تماس باشید</h2>
                  <p className="mt-2 max-w-2xl text-sm leading-7 text-navy-700">برای دسترسی، اصلاح یا درخواست حذف اطلاعات، در صورت امکان کد پیگیری را ذکر کنید. اطلاعات حساس را در پیام عمومی ننویسید.</p>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-navy-600">
                    <span><b>نام دفتر:</b> {officeName}</span>
                    {officeLegalName && <span><b>نام ثبتی بهره‌بردار:</b> {officeLegalName}</span>}
                    {officeRegistrationNumber && <span><b>شناسه/شمارهٔ ثبت:</b> <span dir="ltr">{officeRegistrationNumber}</span></span>}
                    {officeLicenseNumber && <span><b>شمارهٔ مجوز:</b> <span dir="ltr">{officeLicenseNumber}</span></span>}
                    {officeLicenseIssuer && <span><b>مرجع صدور:</b> {officeLicenseIssuer}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2 print:hidden">
                  <Link to="/app/support" className="btn-primary btn-sm"><Headphones aria-hidden="true" className="size-4" /> پشتیبانی حساب</Link>
                  <Link to="/services" className="btn-ghost btn-sm">مشاهدهٔ خدمات <ArrowLeft aria-hidden="true" className="size-4" /></Link>
                </div>
              </div>
              {(supportPhone || officeEmail || officeAddress || workingHours) && (
                <address className="mt-5 flex flex-wrap gap-x-5 gap-y-3 border-t border-brand-200 pt-4 text-sm not-italic text-navy-700">
                  {supportPhone && <a href={telephoneHref(supportPhone)} className="inline-flex items-center gap-2 rounded-lg underline-offset-4 hover:text-accent hover:underline"><Phone aria-hidden="true" className="size-4 text-accent" /><span dir="ltr">{supportPhone}</span></a>}
                  {officeEmail && <a href={`mailto:${officeEmail}`} className="inline-flex items-center gap-2 rounded-lg underline-offset-4 hover:text-accent hover:underline"><Mail aria-hidden="true" className="size-4 text-accent" /><span dir="ltr">{officeEmail}</span></a>}
                  {officeAddress && <span className="inline-flex items-start gap-2"><MapPin aria-hidden="true" className="mt-1 size-4 shrink-0 text-accent" />{officeAddress}</span>}
                  {workingHours && <span className="inline-flex items-start gap-2"><Clock3 aria-hidden="true" className="mt-1 size-4 shrink-0 text-accent" />ساعات پاسخ‌گویی: {workingHours}</span>}
                </address>
              )}
            </section>

            <p className="px-1 text-xs leading-6 text-navy-500">
              این متن برای اطلاع‌رسانی عمومی دربارهٔ شیوهٔ استفاده و پردازش داده است، نه مشاورهٔ حقوقی اختصاصی. مقررات لازم‌الاجرا و شرایط رسمی هر خدمت در موارد مربوط مقدم‌اند.
            </p>
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
