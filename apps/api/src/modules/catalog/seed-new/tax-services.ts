import { f, docs, steps } from '../seed-parts.js';
import type { SeedService } from '../seed-parts.js';

/** خدمات مالیاتی — افزوده‌های Book3 (۲ خدمت) */
export const taxServicesNew: SeedService[] = [
  {
    slug: 'tax-consultant-registration',
    category: 'tax-services',
    title: 'ثبت‌نام معتمد مالیاتی',
    summary: 'ثبت‌نام و تشکیل پرونده معتمد مالیاتی (مشاور مالیاتی) در درگاه مالیاتی',
    description: 'اشخاص واجد شرایط که قصد فعالیت به‌عنوان «معتمد مالیاتی» یا مشاور مالیاتی را دارند، مدارک و شرایطشان بررسی و درخواست ثبت‌نام در درگاه خدمات مالیاتی پیگیری می‌شود. هزینهٔ این خدمت بر اساس بررسی پرونده توافقی است.',
    icon: 'file-signature',
    tags: ['معتمد مالیاتی', 'مشاور مالیاتی', 'درگاه مالیاتی'],
    baseFee: 0,
    estimatedDays: 7,
    form: [{ key: 'applicant_type', label: 'نوع متقاضی', type: 'radio', required: true, options: ['شخص حقیقی', 'شخص حقوقی'] }, f.fullName, f.nationalId, f.mobile, { key: 'qualification', label: 'مدرک یا سابقه مرتبط (مثلاً کارشناسی ارشد مالیاتی)', type: 'textarea', required: true }, f.economicCode, f.description, f.consent],
    documents: [docs.nationalCard, docs.diploma, { title: 'مدارک سابقه کاری یا پروانه اشتغال', required: false }, { title: 'آگهی تأسیس و اساسنامه (برای اشخاص حقوقی)', required: false }],
    workflow: [steps.intake, steps.review, { title: 'اعلام هزینه توافقی و تأیید مشتری', role: 'service_expert', kind: 'waiting_customer' }, steps.submit, steps.followup, steps.deliver],
  },
  {
    slug: 'tax-debt-inquiry',
    category: 'tax-services',
    title: 'استعلام بدهی مالیاتی',
    summary: 'استعلام بدهی مالیاتی پرونده/دوره از درگاه ملی خدمات مالیاتی (my.tax.gov.ir)',
    description: 'بدهی مالیاتی (ارزش افزوده، عملکرد، تکلیفی) به تفکیک پرونده و دوره از درگاه ملی خدمات مالیاتی استعلام و در صورت وجود، قبض پرداخت برای مشتری صادر می‌شود. هزینهٔ این خدمت توافقی است.',
    icon: 'file-search',
    tags: ['استعلام بدهی مالیاتی', 'درگاه مالیاتی', 'my.tax.gov.ir'],
    baseFee: 0,
    estimatedDays: 2,
    form: [f.fullName, f.nationalId, f.mobile, { key: 'file_type', label: 'نوع پرونده', type: 'select', required: true, options: ['مالیات بر درآمد مشاغل', 'مالیات بر ارزش افزوده', 'مالیات بر درآمد اشخاص حقوقی', 'مالیات تکلیفی', 'مالیات بر ارث', 'سایر'] }, { key: 'tax_period', label: 'دوره مورد استعلام', type: 'text', required: false, help: 'مثلاً سال ۱۴۰۲ یا فصل بهار ۱۴۰۳' }, f.economicCode, f.description, f.consent],
    documents: [docs.nationalCard, { title: 'کارت ملی صاحب پرونده (اگر متفاوت از متقاضی است)', required: false }],
    workflow: [steps.intake, steps.review, steps.submit, steps.deliver],
  },
];
