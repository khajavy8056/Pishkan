import { one, q, run, tx, nowIso } from '../../db/index.js';
import { badRequest } from '../../http/errors.js';

export const SMS_EVENT_DEFINITIONS = [
  { eventCode: 'request_created', title: 'ثبت درخواست جدید', recipientType: 'customer', variables: ['tracking_code', 'service_title'], description: 'ارسال پس از ثبت قطعی پرونده.' },
  { eventCode: 'urgent_request', title: 'ثبت درخواست فوری', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'پس از ثبت درخواست فوری به مدیران و کارکنان انتخاب‌شده ارسال می‌شود.' },
  { eventCode: 'request_status', title: 'تغییر وضعیت پرونده', recipientType: 'customer', variables: ['tracking_code', 'status'], description: 'فقط وضعیت کوتاه پرونده؛ بدون یادداشت داخلی یا اطلاعات مدارک.' },
  { eventCode: 'request_assigned', title: 'ارجاع پرونده به کارشناس', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'ارسال به کارشناس دریافت‌کننده ارجاع.' },
  { eventCode: 'document_status', title: 'نتیجه بررسی مدرک', recipientType: 'customer', variables: ['tracking_code', 'document_status'], description: 'نتیجه بررسی بدون نام یا محتوای فایل.' },
  { eventCode: 'invoice_created', title: 'صدور فاکتور', recipientType: 'customer', variables: ['invoice_number', 'amount'], description: 'اطلاع‌رسانی درباره فاکتور متعلق به مشتری.' },
  { eventCode: 'request_stage', title: 'تغییر مرحله پرونده', recipientType: 'customer', variables: ['tracking_code', 'stage'], description: 'مرحله فعلی پرونده.' },
  { eventCode: 'request_verification_code', title: 'درخواست کد تأییدِ حین انجام', recipientType: 'customer', variables: ['service_title', 'tracking_code', 'stage_title'], description: 'راهنمای رفتن به اپ و ثبت کد در پرونده؛ هرگز خود کد را ارسال نمی‌کند.' },
  { eventCode: 'document_rejected', title: 'رد مدرک با دلیل', recipientType: 'customer', variables: ['tracking_code', 'reason'], description: 'دلیل لازم برای اصلاح مدرک مشتری.' },
  { eventCode: 'service_delivered', title: 'تحویل و تکمیل خدمت', recipientType: 'customer', variables: ['tracking_code', 'delivery_notice'], description: 'اعلام تکمیل/تحویل خدمت به مشتری.' },
  { eventCode: 'timed_service_reactivated', title: 'فعال‌شدن دوباره خدمت زمان‌دار', recipientType: 'customer', variables: ['service_title', 'deadline'], description: 'برای مشترکان خبررسانی همان خدمت زمان‌دار.' },
  { eventCode: 'staff_request_status', title: 'تغییر وضعیت پرونده کارشناسان و مدیران', recipientType: 'staff', variables: ['tracking_code', 'status'], description: 'تغییر وضعیت پرونده برای مسئول مربوطه.' },
  { eventCode: 'document_submitted', title: 'دریافت مدرک مشتری', recipientType: 'staff', variables: ['tracking_code'], description: 'اطلاع به مسئول پرونده یا مدیر بدون جزئیات مدرک.' },
  { eventCode: 'request_forced_assigned', title: 'واگذاری اجباری پرونده پس از مهلت', recipientType: 'staff', variables: ['tracking_code', 'assignment_notice'], description: 'اطلاع به کارشناس منتخب پس از واگذاری خودکارِ اجباری.' },
  { eventCode: 'ticket_reply', title: 'پاسخ تیکت پشتیبانی', recipientType: 'customer', variables: ['ticket_number'], description: 'پاسخ عمومی دفتر به تیکت؛ بدون متن خصوصی پاسخ.' },
  { eventCode: 'request_deadline', title: 'مهلت پرونده', recipientType: 'customer', variables: ['tracking_code', 'deadline_status'], description: 'تغییر مهلت پرونده بدون جزئیات محرمانه.' },
  { eventCode: 'request_note', title: 'یادداشت جدید پرونده', recipientType: 'customer', variables: ['tracking_code'], description: 'بدون ارسال متن یادداشت.' },
  { eventCode: 'profile_document_review', title: 'نتیجه بررسی مدرک پروفایل', recipientType: 'customer', variables: ['document_status'], description: 'بدون نام یا جزئیات مدرک.' },
  { eventCode: 'customer_message', title: 'پیام جدید دفتر', recipientType: 'customer', variables: ['notice'], description: 'بدون ارسال محتوای گفتگو.' },
  { eventCode: 'custom_offer', title: 'پیشنهاد خدمت اختصاصی', recipientType: 'customer', variables: ['notice'], description: 'اطلاع از پیشنهاد بدون جزئیات.' },
  { eventCode: 'custom_request_result', title: 'نتیجه درخواست اختصاصی', recipientType: 'customer', variables: ['notice'], description: 'بدون ارسال دلیل خصوصی.' },
  { eventCode: 'ticket_closed', title: 'نتیجه تیکت', recipientType: 'customer', variables: ['ticket_number', 'status'], description: 'اعلام بسته یا حل‌شدن تیکت.' },
  { eventCode: 'customer_followup', title: 'یادآوری اقدام مشتری', recipientType: 'customer', variables: ['tracking_code'], description: 'یادآوری اقدام مورد نیاز بدون جزئیات پرونده.' },
  { eventCode: 'customer_message_sent', title: 'ثبت پیام مشتری', recipientType: 'customer', variables: ['notice'], description: 'پیام ارسالی مشتری ثبت شد.' },
  { eventCode: 'customer_banner', title: 'اطلاعیه جدید', recipientType: 'customer', variables: ['notice'], description: 'اطلاعیه منتشرشده در سامانه.' },
  { eventCode: 'staff_customer_message', title: 'پیام مشتری برای کارکنان', recipientType: 'staff', variables: ['notice'], description: 'بدون ارسال متن پیام.' },
  { eventCode: 'staff_ticket_new', title: 'تیکت جدید', recipientType: 'staff', variables: ['notice'], description: 'بدون موضوع و متن تیکت.' },
  { eventCode: 'staff_ticket_reply', title: 'پاسخ مشتری به تیکت', recipientType: 'staff', variables: ['notice'], description: 'بدون متن تیکت.' },
  { eventCode: 'staff_ticket_assign', title: 'واگذاری تیکت', recipientType: 'staff', variables: ['notice'], description: 'بدون متن تیکت.' },
  { eventCode: 'queue_unassigned', title: 'درخواست بدون مسئول', recipientType: 'staff', variables: ['notice'], description: 'اعلان صف بدون مسئول.' },
  { eventCode: 'queue_available', title: 'پرونده در صف آزاد', recipientType: 'staff', variables: ['notice'], description: 'اعلان صف آزاد.' },
  { eventCode: 'queue_overdue', title: 'پرونده بدون مسئول از موعد گذشته', recipientType: 'staff', variables: ['notice'], description: 'هشدار واگذاری پرونده.' },
  { eventCode: 'staff_followup', title: 'یادآوری پیگیری پرونده', recipientType: 'staff', variables: ['notice'], description: 'بدون جزئیات پرونده.' },
  { eventCode: 'custom_offer_declined', title: 'رد پیشنهاد اختصاصی', recipientType: 'staff', variables: ['notice'], description: 'بدون دلیل رد.' },
  { eventCode: 'custom_request_new', title: 'درخواست اختصاصی مشتری', recipientType: 'staff', variables: ['notice'], description: 'بدون جزئیات درخواست.' },
  { eventCode: 'custom_assigned', title: 'واگذاری پرونده اختصاصی', recipientType: 'staff', variables: ['notice'], description: 'بدون جزئیات درخواست.' },
  { eventCode: 'shift_created', title: 'شیفت جدید', recipientType: 'staff', variables: ['notice'], description: 'اعلان ثبت شیفت.' },
  { eventCode: 'shift_decision', title: 'نتیجه درخواست شیفت', recipientType: 'staff', variables: ['notice'], description: 'بدون یادداشت داخلی.' },
  { eventCode: 'withdrawal_new', title: 'درخواست برداشت جدید', recipientType: 'staff', variables: ['notice'], description: 'بدون مشخصات مالی.' },
  { eventCode: 'withdrawal_decision', title: 'نتیجه درخواست برداشت', recipientType: 'staff', variables: ['notice'], description: 'بدون مشخصات مالی.' },
  { eventCode: 'withdrawal_paid', title: 'پرداخت برداشت', recipientType: 'staff', variables: ['notice'], description: 'بدون مشخصات مالی.' },
  { eventCode: 'salary_paid', title: 'پرداخت حقوق', recipientType: 'staff', variables: ['notice'], description: 'بدون مشخصات مالی.' },
  { eventCode: 'handoff_new', title: 'ارجاع برای بررسی', recipientType: 'staff', variables: ['notice'], description: 'بدون دلیل ارجاع.' },
  { eventCode: 'handoff_decision', title: 'نتیجه بررسی ارجاع', recipientType: 'staff', variables: ['notice'], description: 'بدون یادداشت داخلی.' },
  { eventCode: 'external_invoice_paid', title: 'پرداخت هزینه سازمانی', recipientType: 'staff', variables: ['notice'], description: 'اعلان پرداخت هزینه سازمانی.' },
  { eventCode: 'backup_auto_failed', title: 'خطای پشتیبان خودکار', recipientType: 'staff', variables: ['notice'], description: 'بدون اطلاعات فنی یا نام فایل.' },
  { eventCode: 'backup_transfer_failed', title: 'خطای انتقال پشتیبان', recipientType: 'staff', variables: ['notice'], description: 'بدون اطلاعات فنی یا نام فایل.' },
  { eventCode: 'monitor_alert', title: 'هشدار پایش', recipientType: 'staff', variables: ['notice'], description: 'بدون جزئیات فنی.' },
  { eventCode: 'guard_alert', title: 'هشدار گارد', recipientType: 'staff', variables: ['notice'], description: 'بدون جزئیات امنیتی.' },
  { eventCode: 'maintenance_message', title: 'پیام تعمیرات', recipientType: 'staff', variables: ['notice'], description: 'بدون متن یا شماره فرستنده.' },
  { eventCode: 'payment_status', title: 'وضعیت پرداخت', recipientType: 'customer', variables: ['invoice_number', 'payment_status'], description: 'فقط پس از ثبت نتیجه مالی سمت سرور.' },
 ] as const;

const BILLING_EVENTS = new Set(['invoice_created', 'payment_status']);

/**
 * A small set of provider patterns shared by events with the same audience and
 * positional argument count. Event enablement remains independent in the
 * existing per-event rows. Slot meanings are shown per event in the admin UI.
 */
export const SMS_TEMPLATE_GROUPS = [
  {
    groupCode: 'customer_single', title: 'پیام‌های تک‌متغیره مشتریان', recipientType: 'customer',
    description: 'متن مشترک با یک جایگاه؛ معنای مقدار هر رویداد در فهرست زیر مشخص است.', slotCount: 1,
    suggestedPattern: 'به‌روزرسانی پیشخوان: {1}.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.recipientType === 'customer' && event.variables.length === 1),
  },
  {
    groupCode: 'customer_case', title: 'پیگیری پرونده مشتریان', recipientType: 'customer',
    description: 'جایگاه ۱ شناسه پرونده و جایگاه ۲ وضعیت/جزئیات امن رویداد است.', slotCount: 2,
    suggestedPattern: 'پرونده {1}: {2}.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.recipientType === 'customer' && event.variables.length === 2
      && !BILLING_EVENTS.has(event.eventCode) && event.eventCode !== 'timed_service_reactivated'),
  },
  {
    groupCode: 'customer_verification', title: 'راهنمای ثبت کد در پرونده', recipientType: 'customer',
    description: 'جایگاه‌ها: نام خدمت، کد پیگیری پرونده و نام مرحله. الگو هرگز کد واقعی مشتری را در بر نمی‌گیرد.', slotCount: 3,
    suggestedPattern: 'برای ادامهٔ خدمت «{1}»، پروندهٔ {2} را در اپ تک‌پیشخوان باز کنید و کد مرحلهٔ «{3}» را همان‌جا ثبت کنید. کد را در پیامک ارسال نکنید.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.eventCode === 'request_verification_code'),
  },
  {
    groupCode: 'customer_timed_service', title: 'فعال‌شدن دوبارهٔ فرصت زمان‌دار', recipientType: 'customer',
    description: 'جایگاه ۱ نام خدمت و جایگاه ۲ آخرین مهلت ثبت درخواست است.', slotCount: 2,
    suggestedPattern: 'خدمت «{1}» دوباره فعال شد؛ تا {2} فرصت ثبت دارید. برای جزئیات وارد اپ تک‌پیشخوان شوید.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.eventCode === 'timed_service_reactivated'),
  },
  {
    groupCode: 'customer_billing', title: 'فاکتور و پرداخت مشتریان', recipientType: 'customer',
    description: 'جایگاه ۱ شماره فاکتور و جایگاه ۲ مبلغ یا وضعیت پرداخت است.', slotCount: 2,
    suggestedPattern: 'فاکتور {1}: {2}.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => BILLING_EVENTS.has(event.eventCode)),
  },
  {
    groupCode: 'staff_single', title: 'اعلان‌های تک‌متغیره کارکنان', recipientType: 'staff',
    description: 'متن مشترک با یک جایگاه؛ رویدادها جداگانه قابل فعال/غیرفعال‌سازی هستند.', slotCount: 1,
    suggestedPattern: 'اعلان کاری: {1}.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.recipientType === 'staff' && event.variables.length === 1),
  },
  {
    groupCode: 'staff_case', title: 'ارجاع و وضعیت پرونده کارکنان', recipientType: 'staff',
    description: 'جایگاه ۱ شناسه پرونده و جایگاه ۲ خدمت یا وضعیت آن است.', slotCount: 2,
    suggestedPattern: 'پرونده {1}: {2}.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.recipientType === 'staff' && event.variables.length === 2 && event.eventCode !== 'urgent_request'),
  },
  {
    groupCode: 'urgent', title: 'درخواست فوری', recipientType: 'staff',
    description: 'رویداد فوری مستقل است تا متن و فعال‌سازی آن جداگانه کنترل شود.', slotCount: 2,
    suggestedPattern: 'درخواست فوری {1} برای {2} ثبت شد.\nتک پیشخوان',
    events: SMS_EVENT_DEFINITIONS.filter((event) => event.eventCode === 'urgent_request'),
  },
] as const;

const smsGroupByEvent = new Map(SMS_TEMPLATE_GROUPS.flatMap((group) => group.events.map((event) => [event.eventCode, group] as const)));

export function getSmsTemplateGroup(groupCode: string) {
  return SMS_TEMPLATE_GROUPS.find((group) => group.groupCode === groupCode);
}

// Suggested texts for manual registration, not evidence of provider approval.
const PAYAM_SUGGESTIONS: Record<string, string> = {
  customer_message_sent: 'ثبت پیام مشتری: {1}.\nتک پیشخوان',
  customer_banner: 'اطلاعیه جدید: {1}.\nتک پیشخوان',
  staff_customer_message: 'پیام مشتری برای کارکنان: {1}.\nتک پیشخوان',
  staff_ticket_new: 'تیکت جدید: {1}.\nتک پیشخوان',
  staff_ticket_reply: 'پاسخ مشتری به تیکت: {1}.\nتک پیشخوان',
  staff_ticket_assign: 'واگذاری تیکت: {1}.\nتک پیشخوان',
  queue_unassigned: 'درخواست بدون مسئول: {1}.\nتک پیشخوان',
  queue_available: 'پرونده در صف آزاد: {1}.\nتک پیشخوان',
  queue_overdue: 'پرونده بدون مسئول از موعد گذشته: {1}.\nتک پیشخوان',
  staff_followup: 'یادآوری پیگیری پرونده: {1}.\nتک پیشخوان',
  custom_offer_declined: 'رد پیشنهاد اختصاصی: {1}.\nتک پیشخوان',
  custom_request_new: 'درخواست اختصاصی مشتری: {1}.\nتک پیشخوان',
  custom_assigned: 'واگذاری پرونده اختصاصی: {1}.\nتک پیشخوان',
  shift_created: 'شیفت جدید: {1}.\nتک پیشخوان',
  shift_decision: 'نتیجه درخواست شیفت: {1}.\nتک پیشخوان',
  withdrawal_new: 'درخواست برداشت جدید: {1}.\nتک پیشخوان',
  withdrawal_decision: 'نتیجه درخواست برداشت: {1}.\nتک پیشخوان',
  withdrawal_paid: 'پرداخت برداشت: {1}.\nتک پیشخوان',
  salary_paid: 'پرداخت حقوق: {1}.\nتک پیشخوان',
  handoff_new: 'ارجاع برای بررسی: {1}.\nتک پیشخوان',
  handoff_decision: 'نتیجه بررسی ارجاع: {1}.\nتک پیشخوان',
  external_invoice_paid: 'پرداخت هزینه سازمانی: {1}.\nتک پیشخوان',
  backup_auto_failed: 'خطای پشتیبان خودکار: {1}.\nتک پیشخوان',
  backup_transfer_failed: 'خطای انتقال پشتیبان: {1}.\nتک پیشخوان',
  monitor_alert: 'هشدار پایش: {1}.\nتک پیشخوان',
  guard_alert: 'هشدار گارد: {1}.\nتک پیشخوان',
  maintenance_message: 'پیام تعمیرات: {1}.\nتک پیشخوان',

  urgent_request: 'درخواست فوری {2} با کد پیگیری {1} ثبت شد.\nتک پیشخوان',
  request_created: 'درخواست {2} با کد پیگیری {1} ثبت شد.\nتک پیشخوان',
  request_status: 'وضعیت پرونده {1}: {2}.\nتک پیشخوان',
  request_assigned: 'پرونده {1} برای خدمت {2} به شما ارجاع شد.\nتک پیشخوان',
  document_status: 'مدرک پرونده {1} {2}.\nتک پیشخوان',
  invoice_created: 'فاکتور {1} به مبلغ {2} ریال صادر شد.\nتک پیشخوان',
  request_stage: 'مرحله پرونده {1}: {2}.\nتک پیشخوان',
  request_verification_code: 'برای ادامه خدمت {1}، پرونده {2} را در اپ تک‌پیشخوان باز کنید و کد مرحله {3} را همان‌جا ثبت کنید. کد را در پیامک نفرستید.\nتک پیشخوان',
  document_rejected: 'پرونده {1}: {2}.\nتک پیشخوان',
  service_delivered: 'پرونده {1}: {2}.\nتک پیشخوان',
  timed_service_reactivated: 'خدمت {1} دوباره فعال شد؛ تا {2} فرصت ثبت دارید.\nتک پیشخوان',
  request_forced_assigned: 'پرونده {1}: {2}.\nتک پیشخوان',
  staff_request_status: 'وضعیت پرونده {1}: {2}.\nتک پیشخوان',
  document_submitted: 'مدرک جدید برای پرونده {1} دریافت شد.\nتک پیشخوان',
  ticket_reply: 'تیکت {1} پاسخ داده شد.\nتک پیشخوان',
  payment_status: 'وضعیت پرداخت فاکتور {1}: {2}.\nتک پیشخوان',
  request_deadline: 'مهلت پرونده {1} {2}.\nتک پیشخوان',
  request_note: 'یادداشت جدیدی در پرونده {1} ثبت شد.\nتک پیشخوان',
  profile_document_review: 'مدرک پروفایل شما {1}.\nتک پیشخوان',
  customer_message: '{1} در سامانه ثبت شد.\nتک پیشخوان',
  custom_offer: '{1} برای شما ثبت شد.\nتک پیشخوان',
  custom_request_result: 'درخواست اختصاصی شما {1}.\nتک پیشخوان',
  ticket_closed: 'تیکت {1} {2}.\nتک پیشخوان',
  customer_followup: 'برای ادامه پرونده {1} اقدام شما لازم است.\nتک پیشخوان',
};

export type SmsEventCode = (typeof SMS_EVENT_DEFINITIONS)[number]['eventCode'];
export type SmsEvent = { eventCode: SmsEventCode; variables: Record<string, string> };

export function getSmsEventDefinition(eventCode: string) {
  return SMS_EVENT_DEFINITIONS.find((event) => event.eventCode === eventCode);
}

/**
 * Deterministic fake values for the "send every active template" test.
 * Obviously synthetic on purpose — a test SMS must never look like a real
 * case, invoice or payment — yet shaped like production data so the provider
 * pattern accepts the arguments (digits, punctuation, Persian text).
 * Every variable name used anywhere in SMS_EVENT_DEFINITIONS must have an
 * entry here; `sms-template-test.test.ts` locks that completeness in.
 */
export const SMS_TEST_SAMPLES: Record<string, string> = {
  tracking_code: 'TEST-9001234',
  service_title: 'خدمت نمونه آزمایشی',
  stage_title: 'ثبت در سامانه سازمان',
  reason: 'نمونه: تصویر کامل و خوانا نیست',
  delivery_notice: 'خدمت نمونه تکمیل و تحویل شد',
  deadline: '۳۰ دی ۱۴۰۵',
  assignment_notice: 'واگذاری اجباری؛ پرونده خدمت نمونه به شما سپرده شد',
  status: 'در حال بررسی',
  stage: 'کارشناسی',
  document_status: 'تأیید شد',
  invoice_number: 'TEST-INV-1001',
  amount: '15,000,000',
  payment_status: 'پرداخت شد',
  deadline_status: 'نزدیک مهلت',
  ticket_number: 'TEST-1001',
  notice: 'پیام آزمایشی تک پیشخوان',
};

/** Sample variables for one event's test send, in the contract's own names. */
export function smsTestVariables(eventCode: string): Record<string, string> {
  const definition = getSmsEventDefinition(eventCode);
  if (!definition) return {};
  return Object.fromEntries(definition.variables.map((name) => [name, SMS_TEST_SAMPLES[name] ?? 'مقدار آزمایشی']));
}

export type SmsTemplateProvider = 'melipayamak' | 'payam_resan';
export async function listSmsTemplates(provider: SmsTemplateProvider = 'melipayamak') {
  const rows = provider === 'payam_resan'
    ? await q<any>('SELECT event_code, template_key AS body_id, pattern_text, enabled, validation_status, validation_error, created_at, updated_at FROM payam_event_templates ORDER BY event_code')
    : await q<any>('SELECT * FROM sms_templates ORDER BY event_code');
  const byCode = new Map(rows.map((row) => [row.event_code, row]));
  return SMS_EVENT_DEFINITIONS.map((definition) => {
    const row = byCode.get(definition.eventCode);
    const group = smsGroupByEvent.get(definition.eventCode)!;
    return {
      ...definition,
      groupCode: group.groupCode,
      groupTitle: group.title,
      groupDescription: group.description,
      groupSlotCount: group.slotCount,
      groupSuggestedPattern: provider === 'payam_resan' ? group.suggestedPattern : '',
      suggestedPattern: provider === 'payam_resan' ? (PAYAM_SUGGESTIONS[definition.eventCode] ?? '') : '',
      bodyId: row?.body_id ?? '',
      patternText: row?.pattern_text ?? '',
      parameters: definition.variables,
      // A missing row means the event defaults on after a real provider pattern
      // is registered; it does not mean a pattern was created or approved.
      enabled: row ? Boolean(row.enabled) : true,
      validationStatus: row?.validation_status ?? 'incomplete',
      validationError: row?.validation_error ?? null,
      createdAt: row?.created_at ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export async function getEnabledSmsTemplate(eventCode: string, provider: SmsTemplateProvider = 'melipayamak') {
  const definition = getSmsEventDefinition(eventCode);
  if (!definition) return null;
  const row = provider === 'payam_resan'
    ? await one<any>('SELECT template_key AS body_id, validation_status FROM payam_event_templates WHERE event_code = ? AND enabled = 1', [eventCode])
    : await one<any>('SELECT * FROM sms_templates WHERE event_code = ? AND enabled = 1', [eventCode]);
  if (!row || row.validation_status !== 'configured' || !row.body_id) return null;
  return { ...definition, bodyId: row.body_id };
}

export async function saveSmsTemplate(input: {
  eventCode: string; bodyId: string; patternText: string; enabled: boolean; provider?: SmsTemplateProvider;
}, actor: { id: string }) {
  const definition = getSmsEventDefinition(input.eventCode);
  if (!definition) throw badRequest('رویداد پیامکی ناشناخته است.');
  const bodyId = input.bodyId.trim().replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10));
  const patternText = input.patternText.trim();
  const payam = input.provider === 'payam_resan';
  const hasValidId = payam ? /^[A-Za-z][A-Za-z0-9_-]{0,49}$/.test(bodyId) : /^\d{1,12}$/.test(bodyId);
  const placeholderNames = [...patternText.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]);
  const expected = (payam ? definition.variables.map((_, i) => String(i + 1)) : [...definition.variables]).sort();
  const actual = [...placeholderNames].sort();
  const hasExactParameters = actual.length === expected.length && actual.every((name, index) => name === expected[index]);
  const validationError = !hasValidId
    ? (payam ? 'کلید قالب پیام‌رسان باید انگلیسی و بدون فاصله باشد.' : 'شناسه الگوی ثبت‌شده باید عددی و ۱ تا ۱۲ رقم باشد.')
    : !hasExactParameters
      ? `متن الگو باید هر متغیر را دقیقاً یک بار و فقط با این نام‌ها داشته باشد: ${expected.map((name) => `{${name}}`).join('، ')}`
      : null;
  if (input.enabled && validationError) throw badRequest(validationError);

  if (payam) {
    const ts = nowIso();
    await run(`INSERT INTO payam_event_templates (event_code, template_key, pattern_text, enabled, validation_status, validation_error, created_at, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_code) DO UPDATE SET template_key=excluded.template_key, pattern_text=excluded.pattern_text, enabled=excluded.enabled, validation_status=excluded.validation_status, validation_error=excluded.validation_error, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
      [input.eventCode, bodyId, patternText, input.enabled ? 1 : 0, validationError ? 'incomplete' : 'configured', validationError, ts, ts, actor.id]);
    return (await listSmsTemplates('payam_resan')).find((template) => template.eventCode === input.eventCode)!;
  }

  const current = await one('SELECT event_code FROM sms_templates WHERE event_code = ?', [input.eventCode]);
  const ts = nowIso();
  if (current) {
    await run(
      `UPDATE sms_templates SET title=?, recipient_type=?, body_id=?, pattern_text=?, parameter_names=?, enabled=?, validation_status=?, validation_error=?, updated_at=?, updated_by=? WHERE event_code=?`,
      [definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), input.enabled ? 1 : 0,
        validationError ? 'incomplete' : 'configured', validationError, ts, actor.id, input.eventCode],
    );
  } else {
    await run(
      `INSERT INTO sms_templates (event_code, title, recipient_type, body_id, pattern_text, parameter_names, enabled, validation_status, validation_error, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.eventCode, definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), input.enabled ? 1 : 0,
        validationError ? 'incomplete' : 'configured', validationError, ts, ts, actor.id],
    );
  }
  return (await listSmsTemplates()).find((template) => template.eventCode === input.eventCode)!;
}

export async function saveSmsTemplateGroup(input: {
  groupCode: string; bodyId: string; patternText: string; provider?: SmsTemplateProvider;
}, actor: { id: string }) {
  const group = getSmsTemplateGroup(input.groupCode);
  if (!group) throw badRequest('گروه الگوی پیامکی ناشناخته است.');
  const provider = input.provider ?? 'melipayamak';
  const bodyId = input.bodyId.trim().replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10));
  const patternText = input.patternText.trim();
  const hasValidId = provider === 'payam_resan' ? /^[A-Za-z][A-Za-z0-9_-]{0,49}$/.test(bodyId) : /^\d{1,12}$/.test(bodyId);
  const expected = Array.from({ length: group.slotCount }, (_, index) => String(index + 1)).sort();
  const actual = [...patternText.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]).sort();
  if (!hasValidId) throw badRequest(provider === 'payam_resan' ? 'کلید قالب پیام‌رسان باید انگلیسی و بدون فاصله باشد.' : 'شناسه الگوی ثبت‌شده باید عددی و ۱ تا ۱۲ رقم باشد.');
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    throw badRequest(`متن گروه باید جایگاه‌های {1} تا {${group.slotCount}} را هرکدام دقیقاً یک‌بار داشته باشد.`);
  }

  const tableRows = provider === 'payam_resan'
    ? await q<any>('SELECT event_code, enabled FROM payam_event_templates WHERE event_code IN (' + group.events.map(() => '?').join(',') + ')', group.events.map((event) => event.eventCode))
    : await q<any>('SELECT event_code, enabled FROM sms_templates WHERE event_code IN (' + group.events.map(() => '?').join(',') + ')', group.events.map((event) => event.eventCode));
  const enabledByCode = new Map(tableRows.map((row) => [row.event_code, Boolean(row.enabled)]));
  const timestamp = nowIso();

  await tx(async (db) => {
    for (const definition of group.events) {
      const enabled = enabledByCode.has(definition.eventCode)
        ? (enabledByCode.get(definition.eventCode) ? 1 : 0)
        : 1;
      if (provider === 'payam_resan') {
        await db.run(`INSERT INTO payam_event_templates
          (event_code, template_key, pattern_text, enabled, validation_status, validation_error, created_at, updated_at, updated_by)
          VALUES (?, ?, ?, ?, 'configured', NULL, ?, ?, ?)
          ON CONFLICT(event_code) DO UPDATE SET template_key=excluded.template_key, pattern_text=excluded.pattern_text,
            validation_status='configured', validation_error=NULL, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
          [definition.eventCode, bodyId, patternText, enabled, timestamp, timestamp, actor.id]);
      } else {
        await db.run(`INSERT INTO sms_templates
          (event_code, title, recipient_type, body_id, pattern_text, parameter_names, enabled, validation_status, validation_error, created_at, updated_at, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'configured', NULL, ?, ?, ?)
          ON CONFLICT(event_code) DO UPDATE SET title=excluded.title, recipient_type=excluded.recipient_type,
            body_id=excluded.body_id, pattern_text=excluded.pattern_text, parameter_names=excluded.parameter_names,
            validation_status='configured', validation_error=NULL, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
          [definition.eventCode, definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), enabled, timestamp, timestamp, actor.id]);
      }
    }
  });

  return (await listSmsTemplates(provider)).filter((template) => template.groupCode === group.groupCode);
}

export async function setSmsTemplateEnabled(input: {
  eventCode: string; enabled: boolean; provider?: SmsTemplateProvider;
}, actor: { id: string }) {
  const definition = getSmsEventDefinition(input.eventCode);
  if (!definition) throw badRequest('رویداد پیامکی ناشناخته است.');
  const provider = input.provider ?? 'melipayamak';
  const row = provider === 'payam_resan'
    ? await one<any>('SELECT template_key AS body_id, validation_status FROM payam_event_templates WHERE event_code = ?', [input.eventCode])
    : await one<any>('SELECT body_id, validation_status FROM sms_templates WHERE event_code = ?', [input.eventCode]);
  if (input.enabled && (!row || row.validation_status !== 'configured' || !row.body_id)) {
    throw badRequest('ابتدا الگوی گروه را ذخیره و اعتبارسنجی کنید.');
  }
  if (!row && !input.enabled) {
    // Persist an explicit opt-out even when this event has not yet been
    // configured. Without a row, the product default is enabled.
    return saveSmsTemplate({ eventCode: input.eventCode, bodyId: '', patternText: '', enabled: false, provider }, actor);
  }
  if (row) {
    const table = provider === 'payam_resan' ? 'payam_event_templates' : 'sms_templates';
    await run(`UPDATE ${table} SET enabled=?, updated_at=?, updated_by=? WHERE event_code=?`, [input.enabled ? 1 : 0, nowIso(), actor.id, input.eventCode]);
  }
  return (await listSmsTemplates(provider)).find((template) => template.eventCode === input.eventCode)!;
}
