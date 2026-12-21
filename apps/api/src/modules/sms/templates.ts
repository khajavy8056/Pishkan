import { one, q, run, tx, nowIso } from '../../db/index.js';
import { badRequest } from '../../http/errors.js';

/**
 * Increment whenever the meaning, variables, or recommended text of an event
 * changes. Rows from an older revision are intentionally withheld from sending
 * until an operator registers the matching provider-approved pattern.
 */
export const SMS_TEMPLATE_CONTENT_REVISION = 2;
export const SMS_TEMPLATE_OUTDATED_ERROR = 'متن این رویداد تغییر کرده است؛ الگوی جدید را در پنل ارائه‌دهنده ثبت/تأیید و دوباره ذخیره کنید.';

export const SMS_EVENT_DEFINITIONS = [
  { eventCode: 'request_created', title: 'ثبت درخواست جدید', recipientType: 'customer', variables: ['tracking_code', 'service_title'], description: 'تأیید ثبت درخواست و شناسهٔ پیگیری مشتری.', suggestedPattern: 'درخواست شما برای خدمت «{2}» ثبت شد؛ کد پیگیری {1}. جزئیات در پنل مشتری.\nتک‌پیشخوان' },
  { eventCode: 'urgent_request', title: 'ثبت درخواست فوری', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'اطلاع به مدیران و کارکنان انتخاب‌شده برای پذیرش درخواست فوری.', suggestedPattern: 'درخواست فوری «{2}» با کد پیگیری {1} ثبت شد؛ برای بررسی وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'request_status', title: 'تغییر وضعیت پرونده', recipientType: 'customer', variables: ['tracking_code', 'status'], description: 'وضعیت کوتاه پرونده؛ بدون یادداشت داخلی یا جزئیات مدارک.', suggestedPattern: 'وضعیت پروندهٔ {1} تغییر کرد: {2}. جزئیات و اقدام بعدی در پنل مشتری.\nتک‌پیشخوان' },
  { eventCode: 'request_assigned', title: 'ارجاع پرونده به کارشناس', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'اطلاع به کارشناس دریافت‌کنندهٔ پرونده.', suggestedPattern: 'پروندهٔ {1} برای خدمت «{2}» به شما واگذار شد؛ برای بررسی وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'document_status', title: 'نتیجه بررسی مدرک', recipientType: 'customer', variables: ['tracking_code', 'document_status'], description: 'نتیجهٔ بررسی مدرک پرونده، بدون نام یا محتوای فایل.', suggestedPattern: 'نتیجهٔ بررسی مدرک پروندهٔ {1}: {2}. جزئیات در پنل مشتری.\nتک‌پیشخوان' },
  { eventCode: 'invoice_created', title: 'صدور فاکتور', recipientType: 'customer', variables: ['invoice_number', 'amount'], description: 'شماره و مبلغ فاکتور همراه با راهنمای پرداخت در پنل مشتری.', suggestedPattern: 'فاکتور {1} به مبلغ {2} ریال صادر شد؛ برای پرداخت وارد پنل مشتری شوید.\nتک‌پیشخوان' },
  { eventCode: 'request_stage', title: 'تغییر مرحله پرونده', recipientType: 'customer', variables: ['tracking_code', 'stage'], description: 'مرحلهٔ جاری پرونده و مسیر پیگیری مشتری.', suggestedPattern: 'پروندهٔ {1} به مرحلهٔ «{2}» رسید؛ برای پیگیری وارد پنل مشتری شوید.\nتک‌پیشخوان' },
  { eventCode: 'request_verification_code', title: 'درخواست کد تأییدِ حین انجام', recipientType: 'customer', variables: ['service_title', 'tracking_code', 'stage_title'], description: 'راهنمای بازکردن پرونده و ثبت کدی که مشتری از سامانهٔ مقصد می‌گیرد؛ خود کد هرگز پیامک نمی‌شود.', suggestedPattern: 'برای ادامهٔ «{1}»، پروندهٔ {2} را در اپ باز کنید و کد مرحلهٔ «{3}» را همان‌جا ثبت کنید؛ کد در پیامک نیست.\nتک‌پیشخوان' },
  { eventCode: 'document_rejected', title: 'رد مدرک با راهنمای اصلاح', recipientType: 'customer', variables: ['tracking_code'], description: 'اعلام روشن رد مدرک؛ برای دیدن دلیل و اصلاح، مشتری را به پنل هدایت می‌کند و یادداشت خصوصی را پیامک نمی‌کند.', suggestedPattern: 'مدرک پروندهٔ {1} رد شد؛ برای دیدن دلیل و اصلاح مدرک، وارد پنل مشتری شوید.\nتک‌پیشخوان' },
  { eventCode: 'service_delivered', title: 'تحویل و تکمیل خدمت', recipientType: 'customer', variables: ['tracking_code', 'service_title'], description: 'تأیید پایان موفق درخواست و تحویل نتیجه به مشتری.', suggestedPattern: 'درخواست {1} با موفقیت تکمیل شد؛ نتیجهٔ «{2}» به شما تحویل شد. برای دریافت آن وارد پنل شوید.\nتک‌پیشخوان' },
  { eventCode: 'timed_service_reactivated', title: 'فعال‌شدن دوباره خدمت زمان‌دار', recipientType: 'customer', variables: ['service_title', 'deadline'], description: 'اعلام بازشدن دوبارهٔ خدمت و مهلت ثبت درخواست.', suggestedPattern: 'خدمت «{1}» دوباره فعال شد؛ تا {2} فرصت ثبت دارید. برای ثبت درخواست وارد پنل شوید.\nتک‌پیشخوان' },
  { eventCode: 'staff_request_status', title: 'تغییر وضعیت پرونده کارشناسان و مدیران', recipientType: 'staff', variables: ['tracking_code', 'status'], description: 'تغییر وضعیت پرونده برای کارشناس مسئول یا مدیر مربوطه.', suggestedPattern: 'وضعیت پروندهٔ {1} به «{2}» تغییر کرد؛ برای بررسی اقدام بعدی وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'document_submitted', title: 'دریافت مدرک مشتری', recipientType: 'staff', variables: ['tracking_code'], description: 'اطلاع به مسئول پرونده یا مدیر؛ بدون نام یا محتوای مدرک.', suggestedPattern: 'مدرک تازه‌ای برای پروندهٔ {1} دریافت شد؛ برای بررسی به پنل کارکنان مراجعه کنید.\nتک‌پیشخوان' },
  { eventCode: 'request_forced_assigned', title: 'واگذاری اجباری پرونده پس از مهلت', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'اطلاع به کارشناس منتخب از واگذاری خودکار پس از پایان مهلت پذیرش.', suggestedPattern: 'پروندهٔ {1} برای خدمت «{2}» پس از پایان مهلت به شما واگذار شد؛ در پنل کارکنان بررسی کنید.\nتک‌پیشخوان' },
  { eventCode: 'ticket_reply', title: 'پاسخ تیکت پشتیبانی', recipientType: 'customer', variables: ['ticket_number'], description: 'اعلام پاسخ دفتر به تیکت؛ بدون ارسال متن خصوصی پاسخ.', suggestedPattern: 'پشتیبانی به تیکت {1} پاسخ داد؛ برای خواندن پاسخ وارد پنل پشتیبانی شوید.\nتک‌پیشخوان' },
  { eventCode: 'request_deadline', title: 'مهلت پرونده', recipientType: 'customer', variables: ['tracking_code', 'deadline_status'], description: 'اعلام تعیین یا برداشته‌شدن مهلت، همراه با تاریخ در صورت تعیین.', suggestedPattern: 'مهلت پروندهٔ {1}: {2}. برای جزئیات و اقدام بعدی پنل مشتری را ببینید.\nتک‌پیشخوان' },
  { eventCode: 'request_note', title: 'یادداشت جدید پرونده', recipientType: 'customer', variables: ['tracking_code'], description: 'اعلام یادداشت تازه بدون ارسال محتوای یادداشت؛ جزئیات در پنل پرونده است.', suggestedPattern: 'یادداشت تازه‌ای برای پروندهٔ {1} ثبت شد؛ برای خواندن آن وارد پنل مشتری شوید.\nتک‌پیشخوان' },
  { eventCode: 'profile_document_review', title: 'نتیجه بررسی مدرک پروفایل', recipientType: 'customer', variables: ['document_status'], description: 'اعلام نتیجهٔ بررسی مدرک پروفایل و راه مشاهدهٔ جزئیات.', suggestedPattern: 'مدرک پروفایل شما بررسی شد: {1}. برای دیدن جزئیات یا اصلاح، وارد پنل شوید.\nتک‌پیشخوان' },
  { eventCode: 'customer_message', title: 'پیام جدید دفتر', recipientType: 'customer', variables: ['action'], description: 'اطلاع از پیام دفتر بدون ارسال محتوای گفتگو؛ راه مشاهده در پنل پیام‌ها.', suggestedPattern: 'پیام تازه‌ای از دفتر برای شما ثبت شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'custom_offer', title: 'پیشنهاد خدمت اختصاصی', recipientType: 'customer', variables: ['service_title', 'amount'], description: 'عنوان و مبلغ پیشنهاد، همراه با راه مشاهده و پاسخ در پنل پیشنهادها.', suggestedPattern: 'پیشنهاد خدمت اختصاصی «{1}» به مبلغ {2} ریال آماده است؛ برای بررسی و پاسخ وارد پنل پیشنهادها شوید.\nتک‌پیشخوان' },
  { eventCode: 'custom_request_result', title: 'نتیجه درخواست اختصاصی', recipientType: 'customer', variables: ['result'], description: 'اعلام نتیجهٔ بررسی؛ توضیحات و دلیل در پنل مشتری باقی می‌ماند.', suggestedPattern: 'نتیجهٔ بررسی درخواست اختصاصی شما: {1}. برای دیدن توضیحات وارد پنل شوید.\nتک‌پیشخوان' },
  { eventCode: 'ticket_closed', title: 'نتیجه تیکت', recipientType: 'customer', variables: ['ticket_number', 'status'], description: 'اعلام حل یا بسته‌شدن تیکت و مسیر پیگیری آن.', suggestedPattern: 'تیکت {1}: {2}. برای دیدن جزئیات یا ادامهٔ پیگیری وارد پنل پشتیبانی شوید.\nتک‌پیشخوان' },
  { eventCode: 'customer_followup', title: 'یادآوری اقدام مشتری', recipientType: 'customer', variables: ['tracking_code'], description: 'یادآوری اقدام لازم برای ادامهٔ پرونده؛ جزئیات در پنل است.', suggestedPattern: 'برای ادامهٔ پروندهٔ {1}، اقدام شما لازم است؛ جزئیات و کار بعدی در پنل مشتری است.\nتک‌پیشخوان' },
  { eventCode: 'customer_message_sent', title: 'ثبت پیام مشتری', recipientType: 'customer', variables: ['status'], description: 'تأیید ثبت پیام ارسالی مشتری و راه پیگیری پاسخ.', suggestedPattern: 'پیام شما {1}؛ برای پیگیری پاسخ وارد بخش پیام‌ها شوید.\nتک‌پیشخوان' },
  { eventCode: 'customer_banner', title: 'اطلاعیه جدید', recipientType: 'customer', variables: ['banner_title'], description: 'عنوان اطلاعیهٔ تازه و راه مشاهدهٔ متن کامل در پنل.', suggestedPattern: 'اطلاعیهٔ تازهٔ «{1}» منتشر شد؛ برای دیدن متن کامل وارد بخش اطلاعیه‌ها شوید.\nتک‌پیشخوان' },
  { eventCode: 'staff_customer_message', title: 'پیام مشتری برای کارکنان', recipientType: 'staff', variables: ['action'], description: 'اطلاع از پیام مشتری بدون ارسال متن گفتگو؛ راه مشاهده در پنل پیام‌ها.', suggestedPattern: 'مشتری برای شما پیام تازه‌ای فرستاد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'staff_ticket_new', title: 'تیکت جدید', recipientType: 'staff', variables: ['ticket_number'], description: 'اعلام تیکت تازه به کارکنان پشتیبانی، بدون موضوع یا متن تیکت.', suggestedPattern: 'تیکت تازهٔ {1} ثبت شد؛ برای بررسی وارد پنل پشتیبانی شوید.\nتک‌پیشخوان' },
  { eventCode: 'staff_ticket_reply', title: 'پاسخ مشتری به تیکت', recipientType: 'staff', variables: ['ticket_number'], description: 'اعلام پاسخ تازهٔ مشتری به مسئول یا مدیر پشتیبانی، بدون متن تیکت.', suggestedPattern: 'در تیکت {1} پاسخ تازهٔ مشتری دارید؛ برای پاسخ‌گویی وارد پنل پشتیبانی شوید.\nتک‌پیشخوان' },
  { eventCode: 'staff_ticket_assign', title: 'واگذاری تیکت', recipientType: 'staff', variables: ['ticket_number'], description: 'اعلام واگذاری تیکت و راه شروع رسیدگی.', suggestedPattern: 'تیکت {1} به شما واگذار شد؛ برای رسیدگی وارد پنل پشتیبانی شوید.\nتک‌پیشخوان' },
  { eventCode: 'queue_unassigned', title: 'درخواست بدون مسئول', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'هشدار به مدیریت دربارهٔ پروندهٔ ثبت‌شده‌ای که هنوز مسئول ندارد.', suggestedPattern: 'پروندهٔ «{2}» با کد {1} بدون مسئول مانده است؛ برای ارجاع وارد پنل مدیریت شوید.\nتک‌پیشخوان' },
  { eventCode: 'queue_available', title: 'پرونده در صف آزاد', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'اطلاع به کارشناس واجد شرایط از پروندهٔ آزاد برای پذیرش.', suggestedPattern: 'پروندهٔ «{2}» با کد {1} در صف آزاد است؛ برای پذیرش وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'queue_overdue', title: 'پرونده بدون مسئول از موعد گذشته', recipientType: 'staff', variables: ['tracking_code', 'service_title'], description: 'هشدار مدیریت دربارهٔ پروندهٔ بدون کارشناس پس از پایان مهلت واگذاری.', suggestedPattern: 'پروندهٔ «{2}» با کد {1} از مهلت واگذاری گذشته و هنوز مسئول ندارد؛ در پنل مدیریت بررسی کنید.\nتک‌پیشخوان' },
  { eventCode: 'staff_followup', title: 'یادآوری پیگیری پرونده', recipientType: 'staff', variables: ['tracking_code', 'service_title', 'waiting_status'], description: 'شناسهٔ پرونده و علت پیگیری کارکنان، بدون افشای جزئیات داخلی.', suggestedPattern: 'پیگیری پروندهٔ {1} («{2}»): {3}. برای رسیدگی وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'custom_offer_declined', title: 'رد پیشنهاد اختصاصی توسط مشتری', recipientType: 'staff', variables: ['decision'], description: 'اطلاع به کارشناس از رد پیشنهاد توسط مشتری؛ دلیل در پنل قابل بررسی است.', suggestedPattern: 'مشتری پیشنهاد خدمت اختصاصی شما را {1}؛ برای دیدن جزئیات وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'custom_offer_rejected', title: 'رد پیشنهاد اختصاصی توسط دفتر', recipientType: 'customer', variables: ['result'], description: 'اطلاع به مشتری از رد پیشنهاد توسط دفتر؛ توضیحات در پنل پیشنهادهاست.', suggestedPattern: 'پیشنهاد خدمت اختصاصی شما {1}. برای دیدن توضیحات وارد پنل پیشنهادها شوید.\nتک‌پیشخوان' },
  { eventCode: 'custom_request_new', title: 'درخواست اختصاصی مشتری', recipientType: 'staff', variables: ['request_title'], description: 'اطلاع به کارکنان از درخواست تازه برای بررسی و قیمت‌گذاری.', suggestedPattern: 'درخواست اختصاصی «{1}» از مشتری ثبت شد؛ برای بررسی و قیمت‌گذاری وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'custom_assigned', title: 'واگذاری پرونده اختصاصی', recipientType: 'staff', variables: ['service_title'], description: 'اطلاع به کارشناس از واگذاری پروندهٔ خدمت اختصاصی.', suggestedPattern: 'پروندهٔ خدمت اختصاصی «{1}» به شما واگذار شد؛ برای انجام آن وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'shift_created', title: 'شیفت جدید', recipientType: 'staff', variables: ['action'], description: 'تأیید ثبت شیفت و راه مشاهدهٔ زمان‌بندی.', suggestedPattern: 'شیفت جدید برای شما ثبت شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'shift_decision', title: 'نتیجه درخواست شیفت', recipientType: 'staff', variables: ['result'], description: 'اعلام تأیید یا رد درخواست تغییر شیفت و راه مشاهدهٔ جزئیات.', suggestedPattern: 'درخواست تغییر شیفت شما {1}. جزئیات را در پنل شیفت‌ها ببینید.\nتک‌پیشخوان' },
  { eventCode: 'withdrawal_new', title: 'درخواست برداشت جدید', recipientType: 'staff', variables: ['amount'], description: 'مبلغ درخواست برداشت و راه بررسی آن برای مدیران مالی.', suggestedPattern: 'درخواست برداشت به مبلغ {1} ریال ثبت شد؛ برای بررسی وارد پنل مالی کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'withdrawal_decision', title: 'نتیجه درخواست برداشت', recipientType: 'staff', variables: ['result'], description: 'اعلام تأیید یا رد درخواست برداشت؛ جزئیات در پنل مالی است.', suggestedPattern: 'درخواست برداشت شما {1}. برای دیدن نتیجه و توضیحات وارد پنل مالی شوید.\nتک‌پیشخوان' },
  { eventCode: 'withdrawal_paid', title: 'پرداخت برداشت', recipientType: 'staff', variables: ['tracking_code'], description: 'تأیید پرداخت برداشت و شناسهٔ پیگیری؛ رسید در پنل مالی است.', suggestedPattern: 'برداشت شما پرداخت شد؛ شناسهٔ پیگیری {1}. رسید و جزئیات در پنل مالی است.\nتک‌پیشخوان' },
  { eventCode: 'salary_paid', title: 'پرداخت حقوق', recipientType: 'staff', variables: ['period', 'amount'], description: 'دوره و مبلغ حقوق پرداخت‌شدهٔ کارمند.', suggestedPattern: 'حقوق دورهٔ {1} به مبلغ {2} ریال پرداخت شد؛ جزئیات را در پنل مالی ببینید.\nتک‌پیشخوان' },
  { eventCode: 'handoff_new', title: 'ارجاع برای بررسی', recipientType: 'staff', variables: ['tracking_code', 'department'], description: 'پرونده و واحد دریافت‌کنندهٔ ارجاع برای بررسی.', suggestedPattern: 'پروندهٔ {1} برای بررسی به واحد {2} ارجاع شد؛ برای تصمیم‌گیری وارد پنل شوید.\nتک‌پیشخوان' },
  { eventCode: 'handoff_decision', title: 'نتیجه بررسی ارجاع', recipientType: 'staff', variables: ['tracking_code', 'decision'], description: 'نتیجهٔ تصمیم واحد مدیریت یا حسابداری دربارهٔ ارجاع پرونده.', suggestedPattern: 'نتیجهٔ ارجاع پروندهٔ {1}: {2}. برای پیگیری پرونده وارد پنل کارکنان شوید.\nتک‌پیشخوان' },
  { eventCode: 'external_invoice_paid', title: 'پرداخت هزینه سازمانی', recipientType: 'staff', variables: ['invoice_title', 'amount'], description: 'عنوان و مبلغ هزینهٔ سازمانی پرداخت‌شده و امکان ادامهٔ پرونده.', suggestedPattern: 'فاکتور هزینهٔ سازمانی «{1}» به مبلغ {2} ریال پرداخت شد؛ پرونده برای ادامه آماده است.\nتک‌پیشخوان' },
  { eventCode: 'backup_auto_failed', title: 'خطای پشتیبان خودکار', recipientType: 'staff', variables: ['action'], description: 'هشدار شکست پشتیبان‌گیری زمان‌بندی‌شده و راه بررسی تنظیمات.', suggestedPattern: 'پشتیبان‌گیری خودکار انجام نشد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'backup_transfer_failed', title: 'خطای انتقال پشتیبان', recipientType: 'staff', variables: ['transfer_status'], description: 'وضعیت انتقال پشتیبان به مقصد خارجی؛ بدون نام فایل یا جزئیات محرمانه.', suggestedPattern: 'انتقال پشتیبان به مقصد خارجی: {1}.\nتک‌پیشخوان' },
  { eventCode: 'backup_retention_failed', title: 'توقف پاک‌سازی خودکار پشتیبان', recipientType: 'staff', variables: ['action'], description: 'هشدار توقف پاک‌سازی نسخه‌های قدیمی و راه بررسی تاریخچه.', suggestedPattern: 'پاک‌سازی خودکار نسخه‌های قدیمی پشتیبان متوقف شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'monitor_alert', title: 'هشدار پایش', recipientType: 'staff', variables: ['action'], description: 'هشدار بحرانی پایش بدون جزئیات فنی؛ راه بررسی در پنل مدیریت.', suggestedPattern: 'هشدار بحرانی پایش سامانه ثبت شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'guard_alert', title: 'هشدار گارد', recipientType: 'staff', variables: ['action'], description: 'هشدار امنیتی مهم بدون افشای جزئیات امنیتی؛ راه بررسی در پنل گارد.', suggestedPattern: 'هشدار امنیتی مهم ثبت شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'maintenance_message', title: 'پیام تعمیرات', recipientType: 'staff', variables: ['action'], description: 'اعلام پیام تازه در بخش تعمیرات و راه پاسخ‌گویی.', suggestedPattern: 'پیام تازه‌ای در بخش تعمیرات ثبت شد؛ {1}.\nتک‌پیشخوان' },
  { eventCode: 'payment_status', title: 'وضعیت پرداخت', recipientType: 'customer', variables: ['payment_reference', 'amount', 'payment_status'], description: 'وضعیت پرداخت و مبلغ فاکتور یا شارژ کیف پول؛ فقط پس از ثبت نتیجهٔ مالی سمت سرور.', suggestedPattern: 'وضعیت پرداخت {1}: {2} ریال، {3}. برای جزئیات وارد پنل شوید.\nتک‌پیشخوان' },
] as const;

/** Each event gets its own approved provider pattern unless contracts truly match. */
export const SMS_TEMPLATE_GROUPS = SMS_EVENT_DEFINITIONS.map((event) => ({
  groupCode: event.eventCode,
  title: event.title,
  recipientType: event.recipientType,
  description: event.description,
  slotCount: event.variables.length,
  suggestedPattern: event.suggestedPattern,
  events: [event] as const,
}));

const smsGroupByEvent = new Map(SMS_TEMPLATE_GROUPS.flatMap((group) => group.events.map((event) => [event.eventCode, group] as const)));

export function getSmsTemplateGroup(groupCode: string) {
  return SMS_TEMPLATE_GROUPS.find((group) => group.groupCode === groupCode);
}

export type SmsEventCode = (typeof SMS_EVENT_DEFINITIONS)[number]['eventCode'];
type SmsEventDefinition = (typeof SMS_EVENT_DEFINITIONS)[number];
type SmsEventFromDefinition<D> = D extends {
  eventCode: infer EventCode extends string;
  variables: readonly (infer Variable extends string)[];
} ? { eventCode: EventCode; variables: Record<Variable, string> } : never;
/** Discriminated event contract: every call site must provide exactly its named variables. */
export type SmsEvent = SmsEventFromDefinition<SmsEventDefinition>;

export function getSmsEventDefinition(eventCode: string) {
  return SMS_EVENT_DEFINITIONS.find((event) => event.eventCode === eventCode);
}

/**
 * Deterministic fake values for the "send every active template" test.
 * They are synthetic, shaped like production values, and contain no actual
 * request, invoice, payment, or staff data.
 */
export const SMS_TEST_SAMPLES: Record<string, string> = {
  tracking_code: 'TEST-9001234',
  service_title: 'خدمت نمونه آزمایشی',
  stage_title: 'مرحلهٔ نمونه',
  deadline: '۳۰ دی ۱۴۰۵',
  status: 'در حال بررسی',
  stage: 'کارشناسی',
  document_status: 'تأیید شد',
  invoice_number: 'TEST-INV-1001',
  invoice_title: 'هزینهٔ نمونه سازمانی',
  amount: '15,000,000',
  payment_reference: 'فاکتور TEST-INV-1001',
  payment_status: 'با موفقیت ثبت شد',
  deadline_status: 'تا ۳۰ دی ۱۴۰۵ تعیین شد',
  ticket_number: 'TEST-1001',
  action: 'برای مشاهده به پنل آزمایشی مراجعه کنید',
  result: 'رد شد',
  decision: 'تأیید شد',
  request_title: 'درخواست نمونه مشتری',
  banner_title: 'اطلاعیهٔ نمونه',
  waiting_status: 'منتظر اقدام مشتری',
  department: 'مدیریت',
  period: 'آذر ۱۴۰۵',
  transfer_status: 'انتقال کامل نشد؛ نسخهٔ محلی حفظ شده و مقصد را بررسی کنید',
};

/** Sample variables for one event's test send, in the contract's own names. */
export function smsTestVariables(eventCode: string): Record<string, string> {
  const definition = getSmsEventDefinition(eventCode);
  if (!definition) return {};
  return Object.fromEntries(definition.variables.map((name) => [name, SMS_TEST_SAMPLES[name] ?? 'مقدار آزمایشی']));
}

/** A correctly shaped event for the same production send path used by the test suite. */
export function smsTestEvent(eventCode: string): SmsEvent | null {
  const definition = getSmsEventDefinition(eventCode);
  if (!definition) return null;
  return { eventCode: definition.eventCode, variables: smsTestVariables(eventCode) } as SmsEvent;
}

export type SmsTemplateProvider = 'melipayamak' | 'payam_resan';
export async function listSmsTemplates(provider: SmsTemplateProvider = 'melipayamak') {
  const rows = provider === 'payam_resan'
    ? await q<any>('SELECT event_code, template_key AS body_id, pattern_text, enabled, validation_status, validation_error, content_revision, created_at, updated_at FROM payam_event_templates ORDER BY event_code')
    : await q<any>('SELECT * FROM sms_templates ORDER BY event_code');
  const byCode = new Map(rows.map((row) => [row.event_code, row]));
  return SMS_EVENT_DEFINITIONS.map((definition) => {
    const row = byCode.get(definition.eventCode);
    const group = smsGroupByEvent.get(definition.eventCode)!;
    const contentRevision = row ? Number(row.content_revision ?? 1) : 0;
    const outdated = Boolean(row) && contentRevision !== SMS_TEMPLATE_CONTENT_REVISION;
    return {
      ...definition,
      groupCode: group.groupCode,
      groupTitle: group.title,
      groupDescription: group.description,
      groupSlotCount: group.slotCount,
      groupSuggestedPattern: group.suggestedPattern,
      bodyId: row?.body_id ?? '',
      patternText: row?.pattern_text ?? '',
      parameters: definition.variables,
      // A missing row means the event defaults on after a real provider pattern
      // is registered; it does not mean a pattern was created or approved.
      enabled: row ? Boolean(row.enabled) : true,
      validationStatus: outdated ? 'outdated' : row?.validation_status ?? 'incomplete',
      validationError: outdated ? SMS_TEMPLATE_OUTDATED_ERROR : row?.validation_error ?? null,
      contentRevision,
      createdAt: row?.created_at ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export async function getEnabledSmsTemplate(eventCode: string, provider: SmsTemplateProvider = 'melipayamak') {
  const definition = getSmsEventDefinition(eventCode);
  if (!definition) return null;
  const row = provider === 'payam_resan'
    ? await one<any>('SELECT template_key AS body_id, validation_status, content_revision FROM payam_event_templates WHERE event_code = ? AND enabled = 1', [eventCode])
    : await one<any>('SELECT * FROM sms_templates WHERE event_code = ? AND enabled = 1', [eventCode]);
  if (!row || row.validation_status !== 'configured' || !row.body_id
    || Number(row.content_revision ?? 1) !== SMS_TEMPLATE_CONTENT_REVISION) return null;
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
    await run(`INSERT INTO payam_event_templates
      (event_code, template_key, pattern_text, enabled, validation_status, validation_error, content_revision, created_at, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_code) DO UPDATE SET template_key=excluded.template_key, pattern_text=excluded.pattern_text,
        enabled=excluded.enabled, validation_status=excluded.validation_status, validation_error=excluded.validation_error,
        content_revision=excluded.content_revision, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
      [input.eventCode, bodyId, patternText, input.enabled ? 1 : 0, validationError ? 'incomplete' : 'configured', validationError,
        SMS_TEMPLATE_CONTENT_REVISION, ts, ts, actor.id]);
    return (await listSmsTemplates('payam_resan')).find((template) => template.eventCode === input.eventCode)!;
  }

  const current = await one('SELECT event_code FROM sms_templates WHERE event_code = ?', [input.eventCode]);
  const ts = nowIso();
  if (current) {
    await run(
      `UPDATE sms_templates SET title=?, recipient_type=?, body_id=?, pattern_text=?, parameter_names=?, enabled=?, validation_status=?, validation_error=?, content_revision=?, updated_at=?, updated_by=? WHERE event_code=?`,
      [definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), input.enabled ? 1 : 0,
        validationError ? 'incomplete' : 'configured', validationError, SMS_TEMPLATE_CONTENT_REVISION, ts, actor.id, input.eventCode],
    );
  } else {
    await run(
      `INSERT INTO sms_templates (event_code, title, recipient_type, body_id, pattern_text, parameter_names, enabled, validation_status, validation_error, content_revision, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.eventCode, definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), input.enabled ? 1 : 0,
        validationError ? 'incomplete' : 'configured', validationError, SMS_TEMPLATE_CONTENT_REVISION, ts, ts, actor.id],
    );
  }
  return (await listSmsTemplates()).find((template) => template.eventCode === input.eventCode)!;
}

export async function saveSmsTemplateGroup(input: {
  groupCode: string; bodyId: string; patternText: string; provider?: SmsTemplateProvider;
}, actor: { id: string }) {
  const group = getSmsTemplateGroup(input.groupCode);
  if (!group) throw badRequest('رویداد پیامکی ناشناخته است.');
  const provider = input.provider ?? 'melipayamak';
  const bodyId = input.bodyId.trim().replace(/[۰-۹٠-٩]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10));
  const patternText = input.patternText.trim();
  const hasValidId = provider === 'payam_resan' ? /^[A-Za-z][A-Za-z0-9_-]{0,49}$/.test(bodyId) : /^\d{1,12}$/.test(bodyId);
  const expected = Array.from({ length: group.slotCount }, (_, index) => String(index + 1)).sort();
  const actual = [...patternText.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1]).sort();
  if (!hasValidId) throw badRequest(provider === 'payam_resan' ? 'کلید قالب پیام‌رسان باید انگلیسی و بدون فاصله باشد.' : 'شناسه الگوی ثبت‌شده باید عددی و ۱ تا ۱۲ رقم باشد.');
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    throw badRequest(`متن الگو باید جایگاه‌های {1} تا {${group.slotCount}} را هرکدام دقیقاً یک‌بار داشته باشد.`);
  }

  const eventCodes = group.events.map((event) => event.eventCode);
  const placeholders = eventCodes.map(() => '?').join(',');
  const tableRows = provider === 'payam_resan'
    ? await q<any>(`SELECT event_code, enabled FROM payam_event_templates WHERE event_code IN (${placeholders})`, eventCodes)
    : await q<any>(`SELECT event_code, enabled FROM sms_templates WHERE event_code IN (${placeholders})`, eventCodes);
  const enabledByCode = new Map(tableRows.map((row) => [row.event_code, Boolean(row.enabled)]));
  const timestamp = nowIso();

  await tx(async (db) => {
    for (const definition of group.events) {
      const enabled = enabledByCode.has(definition.eventCode)
        ? (enabledByCode.get(definition.eventCode) ? 1 : 0)
        : 1;
      if (provider === 'payam_resan') {
        await db.run(`INSERT INTO payam_event_templates
          (event_code, template_key, pattern_text, enabled, validation_status, validation_error, content_revision, created_at, updated_at, updated_by)
          VALUES (?, ?, ?, ?, 'configured', NULL, ?, ?, ?, ?)
          ON CONFLICT(event_code) DO UPDATE SET template_key=excluded.template_key, pattern_text=excluded.pattern_text,
            validation_status='configured', validation_error=NULL, content_revision=excluded.content_revision,
            updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
          [definition.eventCode, bodyId, patternText, enabled, SMS_TEMPLATE_CONTENT_REVISION, timestamp, timestamp, actor.id]);
      } else {
        await db.run(`INSERT INTO sms_templates
          (event_code, title, recipient_type, body_id, pattern_text, parameter_names, enabled, validation_status, validation_error, content_revision, created_at, updated_at, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'configured', NULL, ?, ?, ?, ?)
          ON CONFLICT(event_code) DO UPDATE SET title=excluded.title, recipient_type=excluded.recipient_type,
            body_id=excluded.body_id, pattern_text=excluded.pattern_text, parameter_names=excluded.parameter_names,
            validation_status='configured', validation_error=NULL, content_revision=excluded.content_revision,
            updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
          [definition.eventCode, definition.title, definition.recipientType, bodyId, patternText, JSON.stringify(definition.variables), enabled,
            SMS_TEMPLATE_CONTENT_REVISION, timestamp, timestamp, actor.id]);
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
    ? await one<any>('SELECT template_key AS body_id, validation_status, content_revision FROM payam_event_templates WHERE event_code = ?', [input.eventCode])
    : await one<any>('SELECT body_id, validation_status, content_revision FROM sms_templates WHERE event_code = ?', [input.eventCode]);
  if (input.enabled && row && Number(row.content_revision ?? 1) !== SMS_TEMPLATE_CONTENT_REVISION) {
    throw badRequest(SMS_TEMPLATE_OUTDATED_ERROR);
  }
  if (input.enabled && (!row || row.validation_status !== 'configured' || !row.body_id)) {
    throw badRequest('ابتدا الگوی همین رویداد را ذخیره و اعتبارسنجی کنید.');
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
