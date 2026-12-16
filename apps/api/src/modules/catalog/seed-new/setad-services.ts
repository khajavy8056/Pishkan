import { f, docs, steps } from '../seed-parts.js';
import type { SeedService } from '../seed-parts.js';

/** سامانه ستاد — ۳ خدمت (ورود Book3) */
export const setadServices: SeedService[] = [
  {
    slug: 'setad-token-purchase',
    category: 'setad-services',
    title: 'فروش توکن سامانه ستاد',
    summary: 'ثبت سفارش و تحویل توکن دیجیتال سامانه تدارکات الکترونیکی دولت (ستاد)',
    description: 'برای شرکت در مناقصه و مزایده‌های سامانه ستاد به توکن دیجیتال معتبر (امضای دیجیتال) نیاز است. درخواست فروش توکن ثبت، اعتبارسنجی و توکن تحویل متقاضی می‌شود.',
    icon: 'key-round',
    tags: ['توکن ستاد', 'امضای دیجیتال', 'سامانه ستاد'],
    baseFee: 41800000,
    estimatedDays: 3,
    form: [{ key: 'requester_type', label: 'نوع متقاضی', type: 'radio', required: true, options: ['شخص حقیقی', 'شخص حقوقی'] }, f.fullName, f.nationalId, f.mobile, { key: 'entity_name', label: 'نام شرکت (برای اشخاص حقوقی)', type: 'text', required: false }, { key: 'token_count', label: 'تعداد توکن', type: 'number', required: true }, { key: 'delivery_method', label: 'روش تحویل', type: 'select', required: true, options: ['تحویل حضوری در دفتر', 'ارسال با پست', 'نصب/پیک'] }, f.description, f.consent],
    documents: [docs.nationalCard, { title: 'آگهی تأسیس و اساسنامه (برای اشخاص حقوقی)', required: false }, { title: 'کارت ملی نماینده شرکت', required: false }],
    workflow: [steps.intake, steps.review, { title: 'ثبت سفارش توکن در سامانه ستاد', role: 'service_expert' }, steps.deliver],
  },
  {
    slug: 'setad-documents-download',
    category: 'setad-services',
    title: 'دریافت اسناد سامانه ستاد',
    summary: 'دریافت اسناد مناقصه و مزایده و بارگذاری آن‌ها برای متقاضی',
    description: 'اسناد فراخوان‌های مناقصه یا مزایده در سامانه ستاد خریداری و دانلود می‌شود و نسخه کامل برای بررسی و تهیه پیشنهاد در اختیار متقاضی قرار می‌گیرد.',
    icon: 'folder-down',
    tags: ['اسناد مناقصه', 'سامانه ستاد', 'مزایده'],
    baseFee: 2500000,
    estimatedDays: 2,
    form: [f.companyName, f.nationalId, f.mobile, { key: 'tender_code', label: 'شماره فراخوان / کد مناقصه', type: 'text', required: true }, { key: 'documents_note', label: 'توضیح درباره اسناد موردنیاز', type: 'textarea', required: false }, f.consent],
    documents: [docs.nationalCard, { title: 'آگهی تأسیس یا روزنامه رسمی شرکت', required: false }],
    workflow: [steps.intake, steps.review, { title: 'خرید و دریافت اسناد از سامانه ستاد', role: 'service_expert' }, steps.deliver],
  },
  {
    slug: 'setad-bid-participation',
    category: 'setad-services',
    title: 'شرکت در مزایده و مناقصه سامانه ستاد',
    summary: 'ثبت‌نام و ارسال پیشنهاد در مزایده یا مناقصه سامانه تدارکات الکترونیکی دولت',
    description: 'در این خدمت پیشنهاد قیمت و مدارک پاکات برای مزایده یا مناقصه در سامانه ستاد آماده و در مهلت مقرر ارسال می‌شود و تا نتیجه فراخوان پیگیری می‌گردد.',
    icon: 'send',
    tags: ['مزایده', 'مناقصه', 'سامانه ستاد'],
    baseFee: 2500000,
    estimatedDays: 3,
    form: [f.companyName, f.nationalId, f.mobile, { key: 'tender_code', label: 'شماره فراخوان / کد مزایده', type: 'text', required: true }, { key: 'participation_kind', label: 'نوع فراخوان', type: 'radio', required: true, options: ['مناقصه', 'مزایده', 'استعلام'] }, { key: 'offer_amount', label: 'مبلغ پیشنهادی (ریال) در صورت تعیین', type: 'money', required: false }, f.description, f.consent],
    documents: [docs.nationalCard, { title: 'اسناد پاکت الف (مدارک شرکت)', required: false }, { title: 'تضمین شرکت در فراخوان (در صورت وجود)', required: false }],
    workflow: [steps.intake, steps.review, { title: 'آماده‌سازی و ارسال پیشنهاد در سامانه ستاد', role: 'service_expert' }, steps.followup, steps.deliver],
  },
];
