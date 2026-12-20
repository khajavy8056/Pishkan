/**
 * Shared building blocks for the seeded catalogue: the form-field, document
 * and workflow shapes every catalogue file (the original `seed-data.ts` and the
 * per-category `seed-new/` additions) is written with.
 *
 * IMPORTANT: fees, durations and documents in the catalogue are SAMPLE values
 * marked with `needs_review`. The office must confirm them with the official
 * organisation before publishing. Nothing here claims to be an official tariff.
 */


export interface FormField {
  key: string;
  label: string;
  type: 'text' | 'tel' | 'number' | 'national_id' | 'date' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'file' | 'money' | 'iban' | 'postal_code';
  required?: boolean;
  options?: string[];
  placeholder?: string;
  help?: string;
  /**
   * Character cap the client enforces. The app's `FormFieldDef` has read this
   * since the beginning and the API schema allowed it nowhere, so a preset could
   * never carry one — a «کد ملی» field that accepts 40 digits is the difference
   * between a standard and a suggestion.
   */
  maxLength?: number;
}

/**
 * What a workflow step means for capacity and queue maths:
 * - action: the assigned employee must actively work on the case
 * - waiting_customer: progression is blocked on documents/info from the customer
 * - waiting_organization: the case sits with an external organization
 * - followup: the employee must chase the result again (still active work)
 * - delivery: handing the result back to the customer
 */
export type WorkflowStepKind = 'action' | 'waiting_customer' | 'waiting_organization' | 'followup' | 'delivery';

export interface WorkflowStep {
  title: string;
  description?: string;
  role?: string;
  requiresDocument?: boolean;
  /** Ask the customer for a third-party one-time code only at this stage. */
  requiresVerificationCode?: boolean;
  kind?: WorkflowStepKind;
}

export interface SeedServiceSeo {
  metaTitle?: string;
  metaDescription?: string;
  keywords?: string[];
  focusKeyword?: string;
  h1Title?: string;
  aiSummary?: string;
  faq?: { question: string; answer: string }[];
}

export interface SeedService {
  slug: string;
  category: string;
  title: string;
  summary: string;
  description: string;
  icon: string;
  tags: string[];
  baseFee: number;
  estimatedDays: number;
  form: FormField[];
  documents: { title: string; required: boolean; note?: string; documentType?: string }[];
  workflow: WorkflowStep[];
  contactNotice?: string;
  paymentMethods?: string[];
  seo?: SeedServiceSeo;
}

/* ---------------------------- reusable form parts --------------------------- */

/**
 * The reusable field shapes the seeded catalogue is built from.
 *
 * Exported on purpose: the admin panel's «فیلدهای آماده» palette
 * (`modules/catalog/presets.ts`) inserts *these objects*, so a field added from
 * the palette is byte-for-byte the field every seeded service already uses. A
 * copied list would be a second standard to keep in sync — and the day it stops
 * being in sync is the day two services disagree about what `national_id` means.
 */
export const f = {
  mobile: { key: 'mobile', label: 'شماره موبایل', type: 'tel', required: true, placeholder: '09123456789', maxLength: 11 } as FormField,
  nationalId: { key: 'national_id', label: 'کد ملی', type: 'national_id', required: true, placeholder: '۱۰ رقم', maxLength: 10 } as FormField,
  fullName: { key: 'full_name', label: 'نام و نام خانوادگی', type: 'text', required: true } as FormField,
  birthDate: { key: 'birth_date', label: 'تاریخ تولد', type: 'date', required: false } as FormField,
  insuranceNumber: { key: 'insurance_number', label: 'شماره بیمه / سوابق', type: 'text', required: true, help: 'شماره بیمه‌ای خود را از آخرین فیش یا سابقه بیمه بردارید.' } as FormField,
  employerName: { key: 'employer_name', label: 'نام کارفرما / کارگاه', type: 'text', required: false } as FormField,
  description: { key: 'description', label: 'توضیحات تکمیلی', type: 'textarea', required: false, help: 'هر اطلاعاتی که به بررسی سریع‌تر پرونده کمک می‌کند.' } as FormField,
  consent: { key: 'consent', label: 'تأیید می‌کنم اطلاعات واردشده صحیح است', type: 'checkbox', required: true } as FormField,
  companyName: { key: 'company_name', label: 'نام شرکت / مؤسسه', type: 'text', required: true } as FormField,
  companyType: { key: 'company_type', label: 'نوع شخصیت حقوقی', type: 'select', required: true, options: ['با مسئولیت محدود', 'سهامی خاص', 'مؤسسه / انجمن', 'تعاونی'] } as FormField,
  registrationNumber: { key: 'registration_number', label: 'شماره ثبت فعلی', type: 'text', required: false } as FormField,
  capital: { key: 'capital', label: 'سرمایه شرکت (ریال)', type: 'money', required: false } as FormField,
  address: { key: 'address', label: 'نشانی کامل', type: 'textarea', required: true } as FormField,
  postalCode: { key: 'postal_code', label: 'کد پستی', type: 'postal_code', required: true, maxLength: 10 } as FormField,
  iban: { key: 'iban', label: 'شماره شبا', type: 'iban', required: true, placeholder: 'IR...', maxLength: 26 } as FormField,
  bankName: { key: 'bank_name', label: 'نام بانک', type: 'text', required: true } as FormField,
  householdHead: { key: 'household_head', label: 'نام سرپرست خانوار', type: 'text', required: true } as FormField,
  fatherName: { key: 'father_name', label: 'نام پدر', type: 'text', required: true } as FormField,
  birthCertificateNo: { key: 'birth_certificate_no', label: 'شماره شناسنامه', type: 'text', required: true, maxLength: 20 } as FormField,
  email: { key: 'email', label: 'ایمیل', type: 'text', required: false, placeholder: 'name@example.com' } as FormField,
  plateNumber: { key: 'plate_number', label: 'شماره پلاک خودرو', type: 'text', required: true, placeholder: 'مثلاً ۱۲ ب ۳۴۵ ایران ۶۷', help: 'شماره پلاک را کامل و با حرف وسط وارد کنید.' } as FormField,
  vin: { key: 'vin', label: 'شماره VIN (شاسی)', type: 'text', required: false, help: 'روی کارت خودرو و برگ سبز درج شده است.' } as FormField,
  vehicleType: { key: 'vehicle_type', label: 'نوع وسیله نقلیه', type: 'select', required: true, options: ['سواری', 'وانت', 'کامیون/کامیونت', 'مینی‌بوس/اتوبوس', 'موتورسیکلت'] } as FormField,
  trackingCode: { key: 'tracking_code', label: 'کد پیگیری / کد رهگیری ثبت‌نام قبلی', type: 'text', required: true } as FormField,
  spouseNationalId: { key: 'spouse_national_id', label: 'کد ملی همسر', type: 'national_id', required: true } as FormField,
  marriageDate: { key: 'marriage_date', label: 'تاریخ عقد', type: 'date', required: true } as FormField,
  childName: { key: 'child_name', label: 'نام و نام خانوادگی فرزند', type: 'text', required: true } as FormField,
  childNationalId: { key: 'child_national_id', label: 'کد ملی فرزند', type: 'national_id', required: true } as FormField,
  childBirthDate: { key: 'child_birth_date', label: 'تاریخ تولد فرزند', type: 'date', required: true } as FormField,
  studentName: { key: 'student_name', label: 'نام و نام خانوادگی دانش‌آموز', type: 'text', required: true } as FormField,
  studentNationalId: { key: 'student_national_id', label: 'کد ملی دانش‌آموز', type: 'national_id', required: true } as FormField,
  gradeLevel: { key: 'grade_level', label: 'پایه تحصیلی', type: 'select', required: true, options: ['اول ابتدایی', 'دوم ابتدایی', 'سوم ابتدایی', 'چهارم ابتدایی', 'پنجم ابتدایی', 'ششم ابتدایی', 'هفتم', 'هشتم', 'نهم', 'دهم', 'یازدهم', 'دوازدهم'] } as FormField,
  studentNumber: { key: 'student_number', label: 'شماره دانشجویی', type: 'text', required: true } as FormField,
  universityName: { key: 'university_name', label: 'نام دانشگاه / واحد دانشگاهی', type: 'text', required: true } as FormField,
  fieldOfStudy: { key: 'field_of_study', label: 'رشته تحصیلی', type: 'text', required: false } as FormField,
  economicCode: { key: 'economic_code', label: 'کد اقتصادی / شماره پرونده مالیاتی', type: 'text', required: false } as FormField,
  taxYear: { key: 'tax_year', label: 'سال مالیاتی', type: 'select', required: true, options: ['۱۴۰۴', '۱۴۰۳', '۱۴۰۲', '۱۴۰۱', '۱۴۰۰'] } as FormField,
  businessName: { key: 'business_name', label: 'نام واحد صنفی / کسب‌وکار', type: 'text', required: true } as FormField,
  guild: { key: 'guild', label: 'رسته صنفی', type: 'text', required: true, help: 'مثلاً سوپرمارکت، آرایشگاه مردانه، تعمیرگاه خودرو…' } as FormField,
  workshopCode: { key: 'workshop_code', label: 'کد کارگاه (تأمین اجتماعی)', type: 'text', required: false } as FormField,
  pensionNumber: { key: 'pension_number', label: 'شماره مستمری / دفترچه بازنشستگی', type: 'text', required: false } as FormField,
  examTitle: { key: 'exam_title', label: 'نام آزمون', type: 'text', required: true } as FormField,
  loanAmount: { key: 'loan_amount', label: 'مبلغ وام درخواستی (ریال)', type: 'money', required: false } as FormField,
  accountNumber: { key: 'account_number', label: 'شماره حساب', type: 'text', required: false } as FormField,
};

/**
 * Every requirement names the profile-document type it corresponds to.
 *
 * Without `documentType` the reuse button had nothing to match on and the
 * archive could never answer "you already gave us your national card". The
 * field is optional in the schema, which is why this shipped empty; these are
 * the types the office's own document list already implies.
 *
 * `carCard`, `greenSheet`, `diploma`, `leaseOrDeed`, `boardResolution`,
 * `powerOfAttorney`, `companyDocs` and `militaryCard` deliberately have no type:
 * the archive has no category for them, and inventing one would file them where
 * a later request would never look. They stay title-only, so the customer just
 * uploads them per request.
 */
export const docs = {
  nationalCard: { title: 'تصویر کارت ملی', required: true, documentType: 'national_card' as const },
  idPage: { title: 'تصویر صفحه اول شناسنامه', required: true, documentType: 'birth_certificate' as const },
  selfie: { title: 'تصویر کارت ملی پشت و رو (واضح)', required: true, documentType: 'national_card' as const },
  lastReceipt: { title: 'آخرین فیش حقوقی یا سابقه بیمه', required: false, documentType: 'insurance_card' as const },
  powerOfAttorney: { title: 'وکالت‌نامه یا معرفی‌نامه', required: false },
  companyDocs: { title: 'اساسنامه و آگهی تأسیس', required: true },
  boardResolution: { title: 'صورتجلسه هیئت‌مدیره', required: false },
  bankStatement: { title: 'تصویر کارت بانکی به نام متقاضی', required: true, documentType: 'bank_card' as const },
  greenSheet: { title: 'تصویر برگ سبز خودرو (سند مالکیت)', required: true },
  carCard: { title: 'تصویر کارت خودرو (پشت و رو)', required: true },
  insurancePolicy: { title: 'بیمه‌نامه شخص ثالث معتبر', required: false },
  marriageCertificate: { title: 'تصویر سند ازدواج (عقدنامه)', required: true },
  // Two documents in one slot (شناسنامه *and* کارت ملی); no single archive
  // type is correct, so this one stays per-request.
  spouseId: { title: 'تصویر شناسنامه و کارت ملی همسر', required: true },
  childIdBook: { title: 'تصویر شناسنامه فرزند', required: true, documentType: 'birth_certificate' as const },
  diploma: { title: 'تصویر آخرین مدرک تحصیلی', required: true },
  photo34: { title: 'عکس پرسنلی ۳×۴ جدید', required: true, documentType: 'personal_photo' as const },
  leaseOrDeed: { title: 'سند مالکیت یا اجاره‌نامه رسمی محل', required: true },
  residenceProof: { title: 'مدرک احراز محل سکونت (قبض خدماتی / اجاره‌نامه / سند)', required: true, documentType: 'utility_bill' as const },
  militaryCard: { title: 'تصویر کارت پایان خدمت یا معافیت', required: false },
  drivingLicense: { title: 'تصویر گواهینامه رانندگی', required: true },
  // Added with the Book3 catalogue family: water / gas / electricity / property
  // paperwork reused across many of the utility services.
  waterBill: { title: 'آخرین قبض آب (یا قبض همسایه / طبقه اول)', required: true, documentType: 'utility_bill' as const },
  gasBill: { title: 'آخرین قبض گاز', required: true, documentType: 'utility_bill' as const },
  electricityBill: { title: 'آخرین قبض برق (یا شماره شناسه قبض)', required: true, documentType: 'utility_bill' as const },
  propertyDeed: { title: 'سند مالکیت (یا قول‌نامه و تعهدنامه املاک قول‌نامه‌ای)', required: true },
  buildingPermit: { title: 'پروانه ساختمان / پایان کار / گواهی عدم خلاف', required: true },
  businessLicense: { title: 'جواز کسب یا مجوز فعالیت', required: true, documentType: 'business_license' as const },
  meterPhoto: { title: 'تصویر واضح کنتور (عدد کنتور خوانا باشد)', required: false },
  verdictCopy: { title: 'تصویر دادنامه / ابلاغیه', required: true },
};


export const steps = {
  intake: { title: 'ثبت درخواست', description: 'درخواست مشتری و مدارک اولیه دریافت می‌شود.', kind: 'action' as const },
  review: { title: 'بررسی مدارک', description: 'کارشناس مدارک را بررسی و در صورت نقص اعلام می‌کند.', role: 'document_reviewer', requiresDocument: true, kind: 'action' as const },
  submit: { title: 'ثبت در سامانه سازمان', description: 'درخواست در سامانه مربوطه ثبت و کد رهگیری دریافت می‌شود.', role: 'service_expert', kind: 'action' as const },
  waitCustomer: { title: 'انتظار برای اطلاعات مشتری', description: 'برای ادامهٔ کار منتظر مدرک یا اطلاعات تکمیلی مشتری هستیم.', kind: 'waiting_customer' as const },
  waitOrg: { title: 'انتظار برای پاسخ سازمان', description: 'درخواست نزد سازمان متولی ثبت شده و منتظر پاسخ هستیم.', kind: 'waiting_organization' as const },
  followup: { title: 'پیگیری نتیجه', description: 'وضعیت درخواست نزد سازمان متولی پیگیری می‌شود.', role: 'service_expert', kind: 'followup' as const },
  deliver: { title: 'تحویل نتیجه به مشتری', description: 'نتیجه نهایی اعلام و پرونده بسته می‌شود.', kind: 'delivery' as const },
};

