import { f, docs, steps } from '../seed-parts.js';
import type { SeedService } from '../seed-parts.js';

/** خدمات شهرداری — ۳ خدمت (ورود Book3) */
export const municipalServices: SeedService[] = [
  {
    slug: 'municipal-fees-payment',
    category: 'municipal-services',
    title: 'پرداخت عوارض شهرداری',
    summary: 'استعلام و پرداخت عوارض نوسازی، پسماند و سایر عوارض شهرداری برای ملک',
    description: 'عوارض سالانه شهرداری (نوسازی، پسماند، تابلو و…) با استعلام از سامانه شهرداری و بر اساس پلاک ثبتی پرداخت و رسید آن دریافت می‌شود.',
    icon: 'receipt-text',
    tags: ['عوارض شهرداری', 'نوسازی', 'پسماند'],
    baseFee: 1800000,
    estimatedDays: 2,
    form: [f.fullName, f.nationalId, f.mobile, { key: 'parcel_number', label: 'شماره پلاک ثبتی / پرونده نوسازی', type: 'text', required: true }, { key: 'fee_type', label: 'نوع عوارض', type: 'select', required: true, options: ['نوسازی و عمران شهری', 'پسماند', 'تابلو و صنفی', 'سایر عوارض'] }, f.address, f.description, f.consent],
    documents: [docs.nationalCard, docs.propertyDeed, { title: 'قبض یا شناسه پرداخت قبلی (در صورت وجود)', required: false }],
    workflow: [steps.intake, steps.review, steps.submit, steps.deliver],
  },
  {
    slug: 'municipal-permit-renewal',
    category: 'municipal-services',
    title: 'تمدید پروانه ساختمانی',
    summary: 'درخواست تمدید مهلت پروانه ساختمانی در شهرداری',
    description: 'پروانه ساختمانی برای دوره مشخصی معتبر است؛ اگر ساخت‌وساز ادامه دارد، درخواست تمدید با مدارک پیشرفت کار به شهرداری ارائه و تا تأیید پیگیری می‌شود.',
    icon: 'refresh-cw',
    tags: ['تمدید پروانه', 'پروانه ساختمانی', 'شهرداری'],
    baseFee: 1800000,
    estimatedDays: 5,
    form: [f.fullName, f.nationalId, f.mobile, { key: 'permit_number', label: 'شماره پروانه ساختمانی', type: 'text', required: true }, { key: 'permit_date', label: 'تاریخ صدور پروانه', type: 'date', required: false }, f.address, f.description, f.consent],
    documents: [docs.nationalCard, docs.buildingPermit, docs.propertyDeed],
    workflow: [steps.intake, steps.review, steps.submit, steps.followup, steps.deliver],
  },
  {
    slug: 'municipal-permit-request',
    category: 'municipal-services',
    title: 'درخواست پروانه ساختمانی',
    summary: 'ثبت درخواست صدور پروانه ساختمان و پیگیری مراحل شهرداری',
    description: 'درخواست صدور پروانه ساخت با نقشه‌های مصوب و سند مالکیت در سامانه شهرداری ثبت می‌شود و تا بازدید، محاسبه عوارض و صدور پروانه پیگیری می‌گردد.',
    icon: 'building',
    tags: ['پروانه ساختمان', 'شهرداری', 'نقشه'],
    baseFee: 1800000,
    estimatedDays: 10,
    form: [f.fullName, f.nationalId, f.mobile, { key: 'parcel_number', label: 'شماره پلاک ثبتی', type: 'text', required: true }, { key: 'building_type', label: 'نوع بنا', type: 'select', required: true, options: ['مسکونی', 'تجاری', 'اداری', 'صنعتی', 'سایر'] }, f.address, f.description, f.consent],
    documents: [docs.nationalCard, docs.propertyDeed, { title: 'نقشه‌های مصوب معماری و سازه', required: true }, { title: 'گواهی عدم خلاف یا پایان کار قبلی (در صورت وجود)', required: false }],
    workflow: [steps.intake, steps.review, steps.submit, steps.followup, steps.deliver],
  },
];
