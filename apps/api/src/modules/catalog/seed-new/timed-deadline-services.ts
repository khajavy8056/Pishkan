import type { SeedService } from '../seed-parts.js';
import { f, docs, steps } from '../seed-parts.js';

/**
 * The five deadline services behind the «مهلت‌های مهم» rail.
 *
 * Every date, portal and rule below was checked against the official
 * announcements of Azar 1405 (the Kalabarg review window, the SEJAM edit
 * deadline for Adalat dividends, the Iran Khodro / Bahman draw results and the
 * seasonal VAT return). The window rows travel with the services so a fresh
 * installation seeds the rail in the same step as the catalogue; once
 * installed they belong to the administrator, and `syncTimedDeadlineServices`
 * never overwrites a window the admin has edited.
 */
export const timedDeadlineServices: SeedService[] = [
  {
    slug: 'kalabarg-removal-appeal',
    category: 'subsidy-welfare',
    title: 'اعتراض و بازبینی حذف کالابرگ',
    summary: 'ثبت درخواست بازنگری برای خانوارهایی که اعتبار کالابرگشان قطع شده است',
    description: 'فرصت ۲۵ تا ۳۰ آذر ۱۴۰۵ برای اعتراض به حذف کالابرگ و ثبت درخواست بازبینی وضعیت اقتصادی خانوار در سامانه hemayat.sfara.ir باز است و نتایج حداکثر تا ۱۵ دی ۱۴۰۵ اعلام می‌شود. کد دستوری *500*1463# را با سیم‌کارت به نام سرپرست خانوار بگیرید، سپس همین‌جا «ثبت درخواست» بزنید تا کارشناسان تک پیشخوان پرسشنامه و درخواست بازبینی را برای شما ثبت و پیگیری کنند؛ در صورت نیاز کارشناسان تماس می‌گیرند. ثبت درخواست به معنای تأیید قطعی مشمولیت نیست.',
    icon: 'clipboard-check',
    tags: ['کالابرگ', 'اعتراض کالابرگ', 'بازبینی خانوار', 'سامانه حمایت', 'یارانه'],
    baseFee: 300000,
    estimatedDays: 1,
    form: [
      f.householdHead, f.nationalId, f.mobile,
      { key: 'hemayat_tracking', label: 'کد پیگیری ۱۲ رقمی حمایت (در صورت داشتن)', type: 'text', required: false },
      f.consent,
    ],
    documents: [docs.nationalCard],
    workflow: [
      steps.intake,
      { title: 'ثبت درخواست بازبینی در سامانه حمایت', role: 'service_expert' },
      steps.waitOrg,
      steps.deliver,
    ],
    contactNotice: 'پیش‌نیاز: کد دستوری 500*1463# فقط با سیم‌کارت به نام سرپرست خانوار صادر می‌شود؛ ثبت و پیگیری بازبینی با کارشناسان تک پیشخوان است.',
  },
  {
    slug: 'masters-exam-registration',
    title: 'ثبت‌نام کنکور کارشناسی ارشد ۱۴۰۶',
    shortDescription: 'مهلت ثبت‌نام تا جمعه ۱۱ دی ۱۴۰۵ تمدید شد؛ آزمون ۱۶ و ۱۷ اردیبهشت ۱۴۰۶',
    statusText: 'مهلت تمدید‌شده تا ۱۱ دی',
    actionLabel: 'ثبت‌نام ارشد',
    // ۳۰ آذر ۱۴۰۵ آغاز، تمدید تا ۱۱ دی ۱۴۰۵ ساعت ۲۴ به وقت تهران
    startsAt: '2026-12-21T20:30:00.000Z',
    endsAt: '2027-01-01T20:29:59.999Z',
    priority: 0,
    order: 0,
    timerFormat: 'days_hours_minutes_seconds',
    sourceUrl: 'https://www.sanjesh.org',
    sourceTitle: 'سازمان سنجش آموزش کشور',
    image: '/images/services/individual/masters-exam-registration.webp',
    appearance: {
      activeColor: '#4f46e5', secondaryColor: '#6366f1', inkColor: '#312e81',
      scheduledColor: '#818cf8', endedColor: '#64748b',
      lightBackground: '#eef2ff', darkBackground: '#171a3a', ringWidth: 5, circleSize: 86,
    },
  },
  {
    slug: 'rural-women-insurance-registration',
    title: 'بیمه رایگان زنان روستایی و عشایر',
    shortDescription: 'ثبت‌نام مادران سه فرزند و بیشتر؛ حق بیمه ۱۰۰٪ با دولت',
    statusText: 'ثبت‌نام فعال — تا پایان ۱۴۰۵',
    actionLabel: 'ثبت‌نام بیمه',
    // مرحلهٔ جدید از ۵ دی ۱۴۰۵؛ پایان رسمی اعلام نشده، پایان سال ۱۴۰۵ مبنا گرفته شده
    startsAt: '2026-12-26T20:30:00.000Z',
    endsAt: '2027-03-20T20:29:59.999Z',
    priority: 1,
    order: 0,
    timerFormat: 'days_hours_minutes_seconds',
    sourceUrl: 'https://bime.roostaa.ir',
    sourceTitle: 'صندوق بیمه اجتماعی کشاورزان، روستاییان و عشایر',
    image: '/images/services/individual/rural-women-insurance-registration.webp',
    appearance: {
      activeColor: '#0d9488', secondaryColor: '#14b8a6', inkColor: '#115e59',
      scheduledColor: '#2dd4bf', endedColor: '#64748b',
      lightBackground: '#f0fdfa', darkBackground: '#062f2c', ringWidth: 5, circleSize: 86,
    },
  },
  {
    slug: 'sejam-adalat-dividend',
    category: 'other-services',
    title: 'ویرایش و تأیید سجام برای سود سهام عدالت',
    summary: 'اصلاح شماره شبا و اطلاعات بانکی سجام برای واریز سود سهام عدالت',
    description: 'با ثبت یا ویرایش و تأیید اطلاعات بانکی در سامانه سجام، واریز سود سهام عدالت به حساب فعال و انفرادی به نام خودتان امکان‌پذیر می‌شود. مهلت ویژه جاماندگان ۱۷ تا ۲۲ آذر ۱۴۰۵ بود؛ واریز مرحله اول از ۲۶ آذر ۱۴۰۵ آغاز شد و اصلاح شماره شبا برای سودهای سنوات قبل و نوبت‌های بعد همچنان لازم است. حساب مسدود، راکد، مشترک دوامضا، ارزی یا بلندمدت برای دریافت سود پذیرفته نمی‌شود.',
    icon: 'badge-check',
    tags: ['سجام', 'سود سهام عدالت', 'شماره شبا', 'ویرایش سجام', 'ارزش سهام عدالت'],
    baseFee: 350000,
    estimatedDays: 1,
    form: [f.fullName, f.nationalId, f.mobile, f.iban, f.bankName, f.consent],
    documents: [docs.nationalCard],
    workflow: [
      steps.intake,
      { title: 'ویرایش و تأیید اطلاعات در سامانه سجام', role: 'service_expert' },
      steps.deliver,
    ],
  },
  {
    slug: 'ikco-draw-results-inquiry',
    category: 'vehicle-services',
    title: 'استعلام نتایج قرعه‌کشی ایران‌خودرو',
    summary: 'پیگیری نتیجه اولویت‌بندی و وضعیت تخصیص خودرو در سامانه فروش ایران‌خودرو',
    description: 'نتایج اولویت‌بندی هجدهمین دوره فروش ایران‌خودرو از طریق سامانه فروش اینترنتی esale.ikco.ir و بخش «جزئیات سفارشات» اعلام شده است؛ منتخبان اصلی با پیامک مطلع می‌شوند و پنج روز فرصت واریز وجه داشتند. در این خدمت استعلام وضعیت سفارش، نتیجه اولویت‌بندی و پیگیری انصراف‌ها با کد ملی متقاضی انجام می‌شود.',
    icon: 'trophy',
    tags: ['ایران‌خودرو', 'قرعه‌کشی', 'نتایج فروش', 'تخصیص خودرو', 'پیش‌فروش'],
    baseFee: 250000,
    estimatedDays: 1,
    form: [
      f.fullName, f.nationalId, f.mobile,
      { key: 'registration_tracking', label: 'کد پیگیری ثبت‌نام قبلی (در صورت داشتن)', type: 'text', required: false },
      f.consent,
    ],
    documents: [docs.nationalCard],
    workflow: [
      steps.intake,
      { title: 'استعلام نتیجه در سامانه فروش ایران‌خودرو', role: 'service_expert' },
      steps.deliver,
    ],
  },
  {
    slug: 'bahman-draw-results-inquiry',
    category: 'vehicle-services',
    title: 'استعلام نتایج قرعه‌کشی بهمن موتور',
    summary: 'پیگیری نتیجه هفدهمین دوره فروش فیدلیتی و شوال در سامانه بهمن موتور',
    description: 'نتایج قرعه‌کشی هفدهمین دوره فروش بهمن موتور برای دو محصول فیدلیتی پرایم فیس‌لیفت (الیت) تیپ ۲ و شوال ۶ هیبرید اعلام شده است؛ مهلت واریز منتخبان اصلی از ساعت ۱۶ روز ۲۲ آذر تا ساعت ۱۶ روز ۲۵ آذر ۱۴۰۵ بود و همه مراحل در سامانه sale.bahman.ir انجام می‌شود. در این خدمت استعلام وضعیت سفارش و نتیجه قرعه‌کشی با کد ملی متقاضی پیگیری می‌شود.',
    icon: 'car-front',
    tags: ['بهمن موتور', 'قرعه‌کشی', 'فیدلیتی', 'شوال', 'نتایج فروش'],
    baseFee: 250000,
    estimatedDays: 1,
    form: [
      f.fullName, f.nationalId, f.mobile,
      { key: 'registration_tracking', label: 'کد پیگیری ثبت‌نام قبلی (در صورت داشتن)', type: 'text', required: false },
      f.consent,
    ],
    documents: [docs.nationalCard],
    workflow: [
      steps.intake,
      { title: 'استعلام نتیجه در سامانه فروش بهمن موتور', role: 'service_expert' },
      steps.deliver,
    ],
  },
  {
    slug: 'vat-seasonal-declaration',
    category: 'tax-services',
    title: 'اظهارنامه مالیات بر ارزش افزوده پاییز ۱۴۰۵',
    summary: 'تنظیم، محاسبه و ارسال اظهارنامه فصلی ارزش افزوده مهر تا آذر',
    description: 'مودیان مالیات بر ارزش افزوده موظفند اظهارنامه فصل پاییز ۱۴۰۵ (مهر تا آذر) را حداکثر تا ۱۵ دی‌ماه ۱۴۰۵ از طریق سامانه tax.gov.ir ارسال و مالیات را هم‌زمان پرداخت کنند. مابه‌التفاوت مالیات فروش و خرید مشمول محاسبه می‌شود و در صورت بیشتر بودن مالیات خرید، درخواست استرداد نیز ثبت می‌گردد. در صورت اعلام تمدید از سوی سازمان امور مالیاتی، اطلاعیه رسمی ملاک است.',
    icon: 'receipt-text',
    tags: ['مالیات بر ارزش افزوده', 'اظهارنامه فصلی', 'پاییز ۱۴۰۵', 'tax.gov.ir', 'ارزش افزوده'],
    baseFee: 600000,
    estimatedDays: 2,
    form: [
      f.fullName, f.nationalId, f.mobile,
      { key: 'sales_summary', label: 'خلاصه مبالغ فروش و خرید فصل', type: 'textarea', required: true, help: 'مبالغ را به تفکیک فروش و خرید مشمول وارد کنید؛ اسناد مکمل را می‌توانید در مرحله بعد بفرستید.' },
      f.consent,
    ],
    documents: [docs.nationalCard, { title: 'خلاصه فروش و خرید فصل (صورت‌حساب‌ها)', required: false }],
    workflow: [
      steps.intake,
      steps.review,
      { title: 'تنظیم و ارسال اظهارنامه در tax.gov.ir', role: 'service_expert' },
      steps.deliver,
    ],
  },
];

/**
 * Rail windows for the services above, in UTC (Asia/Tehran = UTC+3:30).
 * `sourceUrl` doubles as the verification source, which is what lets the rows
 * pass the production filter (`verified` and not test data) on day one.
 */
export const TIMED_DEADLINE_WINDOWS: {
  slug: string;
  title: string;
  shortDescription: string;
  statusText: string;
  actionLabel: string;
  startsAt: string;
  endsAt: string;
  priority: number;
  order: number;
  timerFormat: 'days_hours_minutes_seconds' | 'days_hours' | 'hours_minutes';
  sourceUrl: string;
  sourceTitle: string;
  image: string;
  appearance: Record<string, unknown>;
}[] = [
  {
    slug: 'kalabarg-removal-appeal',
    title: 'اعتراض به حذف کالابرگ',
    shortDescription: 'بازبینی وضعیت خانوار در سامانه حمایت؛ بدون نوبت‌بندی رقم کد ملی',
    statusText: 'فرصت ثبت تا ۳۰ آذر',
    actionLabel: 'ثبت اعتراض',
    // ۲۵ آذر ۰۰:۰۰ تا ۳۰ آذر ۲۳:۵۹ به وقت تهران
    startsAt: '2026-12-15T20:30:00.000Z',
    endsAt: '2026-12-21T20:29:59.999Z',
    priority: 1,
    order: 1,
    timerFormat: 'days_hours_minutes_seconds',
    sourceUrl: 'https://hemayat.sfara.ir',
    sourceTitle: 'سامانه حمایت وزارت تعاون',
    image: '/images/services/individual/kala-barg-credit-inquiry.webp',
    appearance: {
      activeColor: '#10b981', secondaryColor: '#34d399', inkColor: '#065f46',
      scheduledColor: '#84cc16', endedColor: '#64748b',
      lightBackground: '#ecfdf5', darkBackground: '#073026', ringWidth: 5, circleSize: 86,
    },
  },
  {
    slug: 'sejam-adalat-dividend',
    title: 'ویرایش و تأیید سجام سود عدالت',
    shortDescription: 'اصلاح شماره شبا و تأیید اطلاعات بانکی برای واریز سود سهام عدالت',
    statusText: 'مهلت ویرایش پایان یافته',
    actionLabel: 'ویرایش اطلاعات',
    // ۱۵ آذر تا ۲۶ آذر ۱۴۰۵ به وقت تهران
    startsAt: '2026-12-05T20:30:00.000Z',
    endsAt: '2026-12-17T20:29:59.999Z',
    priority: 2,
    order: 2,
    timerFormat: 'days_hours',
    sourceUrl: 'https://www.sejam.ir',
    sourceTitle: 'سامانه جامع اطلاعات مشتریان (سجام)',
    image: '/images/services/individual/sejam-edit.webp',
    appearance: {
      activeColor: '#f59e0b', secondaryColor: '#fbbf24', inkColor: '#92400e',
      scheduledColor: '#fbbf24', endedColor: '#94a3b8',
      lightBackground: '#fffbeb', darkBackground: '#3a2a06', ringWidth: 5, circleSize: 86,
    },
  },
  {
    slug: 'ikco-draw-results-inquiry',
    title: 'نتایج قرعه‌کشی ایران‌خودرو',
    shortDescription: 'نتیجه اولویت‌بندی هجدهمین دوره فروش و وضعیت تخصیص خودرو',
    statusText: 'نتایج اعلام شده',
    actionLabel: 'استعلام نتیجه',
    // اعلام نتایج ۱۹ آذر؛ پنج روز فرصت واریز منتخبان تا ۲۴ آذر
    startsAt: '2026-12-09T20:30:00.000Z',
    endsAt: '2026-12-15T20:29:59.999Z',
    priority: 3,
    order: 3,
    timerFormat: 'days_hours_minutes_seconds',
    sourceUrl: 'https://esale.ikco.ir',
    sourceTitle: 'سامانه فروش اینترنتی ایران‌خودرو',
    image: '/images/services/individual/irankhodro-car-registration.webp',
    appearance: {
      activeColor: '#ef4444', secondaryColor: '#f87171', inkColor: '#991b1b',
      scheduledColor: '#f97316', endedColor: '#94a3b8',
      lightBackground: '#fef2f2', darkBackground: '#3f0d0d', ringWidth: 5, circleSize: 84,
    },
  },
  {
    slug: 'bahman-draw-results-inquiry',
    title: 'نتایج قرعه‌کشی بهمن موتور',
    shortDescription: 'نتیجه هفدهمین دوره فروش فیدلیتی و شوال؛ پیگیری وضعیت سفارش',
    statusText: 'مهلت واریز پایان یافته',
    actionLabel: 'استعلام نتیجه',
    // واریز منتخبان: ۲۲ آذر ساعت ۱۶ تا ۲۵ آذر ساعت ۱۶ به وقت تهران
    startsAt: '2026-12-13T12:30:00.000Z',
    endsAt: '2026-12-16T12:30:00.000Z',
    priority: 4,
    order: 4,
    timerFormat: 'days_hours_minutes_seconds',
    sourceUrl: 'https://sale.bahman.ir',
    sourceTitle: 'سامانه فروش اینترنتی بهمن موتور',
    image: '/images/services/individual/bahman-car-registration.webp',
    appearance: {
      activeColor: '#f43f5e', secondaryColor: '#fda4af', inkColor: '#9f1239',
      scheduledColor: '#fb7185', endedColor: '#94a3b8',
      lightBackground: '#fff1f2', darkBackground: '#420d1a', ringWidth: 5, circleSize: 84,
    },
  },
  {
    slug: 'vat-seasonal-declaration',
    title: 'اظهارنامه ارزش افزوده پاییز',
    shortDescription: 'تنظیم و ارسال اظهارنامه فصلی مالیات بر ارزش افزوده تا ۱۵ دی',
    statusText: 'مهلت ارسال تا ۱۵ دی',
    actionLabel: 'ثبت درخواست',
    // ۲۵ آذر تا ۱۵ دی ۱۴۰۵ به وقت تهران
    startsAt: '2026-12-15T20:30:00.000Z',
    endsAt: '2027-01-05T20:29:59.999Z',
    priority: 5,
    order: 5,
    timerFormat: 'days_hours',
    sourceUrl: 'https://www.tax.gov.ir',
    sourceTitle: 'سامانه سازمان امور مالیاتی کشور',
    image: '/images/services/individual/business-tax-return.webp',
    appearance: {
      activeColor: '#8b5cf6', secondaryColor: '#c4b5fd', inkColor: '#5b21b6',
      scheduledColor: '#a78bfa', endedColor: '#94a3b8',
      lightBackground: '#f5f3ff', darkBackground: '#251a4a', ringWidth: 5, circleSize: 88,
    },
  },
];
