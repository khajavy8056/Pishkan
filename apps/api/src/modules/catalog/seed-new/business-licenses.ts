import { f, docs, steps } from '../seed-parts.js';
import type { SeedService } from '../seed-parts.js';

/** پروانه کسب و مجوزها — افزوده‌های Book3 (۱ خدمت) */
export const businessLicensesNew: SeedService[] = [
  {
    slug: 'business-license-amendment',
    category: 'business-licenses',
    title: 'اصلاح مجوز (درگاه ملی مجوزها)',
    summary: 'اصلاح اطلاعات مجوز صادرشده (نام، نشانی، ظرفیت یا مدیر) در درگاه ملی مجوزها',
    description: 'اگر اطلاعات مجوز کسب صادرشده تغییر کرده باشد، درخواست اصلاح مجوز با مدارک جدید (روزنامه رسمی، سند یا صورت‌جلسه) در درگاه ملی مجوزها ثبت و تا صدور مجوز اصلاحی پیگیری می‌شود.',
    icon: 'file-pen',
    tags: ['اصلاح مجوز', 'درگاه ملی مجوزها', 'پروانه کسب'],
    baseFee: 2500000,
    estimatedDays: 7,
    form: [f.fullName, f.nationalId, f.mobile, f.businessName, f.guild, { key: 'license_number', label: 'شماره مجوز فعلی', type: 'text', required: true }, { key: 'change_detail', label: 'توضیح اصلاح موردنیاز', type: 'textarea', required: true }, f.description, f.consent],
    documents: [docs.nationalCard, docs.businessLicense, { title: 'مدرک تغییر (روزنامه رسمی، سند یا صورت‌جلسه)', required: false }],
    workflow: [steps.intake, steps.review, steps.submit, steps.followup, steps.deliver],
  },
];
