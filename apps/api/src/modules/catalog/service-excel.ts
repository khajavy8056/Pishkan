/**
 * اکسل کامل خدمات — خروجی و ورودی همهٔ بخش‌های یک خدمت
 *
 * The pricing workbook (`pricing-excel.ts`) is deliberately narrow. This one is
 * the full-fidelity counterpart: it exports **every** part of a service in a
 * multi-sheet workbook — one sheet per section — and imports the same workbook
 * back, updating existing services and creating brand-new ones (slug is the
 * key; a slug not in the catalogue is created when the base sheet is present
 * and valid).
 *
 * Sections (each an independent sheet):
 *   base      — عنوان، اسلاگ، دسته، خلاصه، توضیح، تصویر، آیکون، برچسب‌ها، ترتیب
 *   pricing   — قیمت پایه، تخفیف، مدت انجام، فوری (درصد/مدت/ظرفیت)
 *   policy    — پوشش جغرافیایی (سراسری/شهرها)، شهرها، روش پرداخت، اعلان تماس،
 *               هزینه‌های سازمانی، تأیید مدیر، انتشار/پذیرش/بازبینی
 *   form      — فیلدهای فرم (یک ردیف برای هر فیلد)
 *   documents — مدارک لازم (یک ردیف برای هر مدرک)
 *   workflow  — مراحل گردش کار (یک ردیف برای هر مرحله)
 *   seo       — متادیتای سئو (یک ردیف برای هر خدمت + FAQ جداگانه)
 *   faq       — پرسش‌های متداول (یک ردیف برای هر پرسش، اختیاری؛ می‌تواند داخل seo بماند)
 *   guide     — راهنمای خدمت (متن راهنما، چه کسانی می‌توانند، آمادگی، مراحل، نکته‌ها، هشدارها)
 *
 * Round-trip contract (same spirit as pricing-excel):
 *   - **Section selection on export**: `GET .../full-export?sections=base,pricing,…`
 *     (default: all). The workbook only contains the chosen sheets.
 *   - **Auto-detection on import**: the server does not rely on sheet names. It
 *     scans every sheet's header row (text or the cell `note` carrying the
 *     column key) and infers which section it is. Any subset of sections works.
 *   - **Key = slug** (column A of every sheet). The id is never in the file.
 *   - **Blank editable cell = «بدون تغییر»** — for updates. On creation, blank
 *     uses the service defaults.
 *   - **Create new service**: a slug that does not exist is created when the
 *     base sheet has a valid title; all selected sections then populate it.
 *     A new slug without the base sheet / title is an error.
 *   - **Atomic**: if any row in any sheet has an error, apply aborts and nothing
 *     is written. Otherwise a DB-only backup is taken first, then everything is
 *     written in one transaction.
 */
import ExcelJS from 'exceljs';
import { one, q, run, nowIso, tx, jsonStringify } from '../../db/index.js';
import { badRequest } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { createBackup } from '../system/backup.js';
import {
  createService, updateService, listCategories,
  normalizePaymentMethods, normalizeServiceSeo, normalizeServiceGuide, ALLOWED_PAYMENT_METHODS,
  validateFormSchema, validateDocuments, validateWorkflow,
  type ServiceDTO, type ServiceInput,
} from './service.js';
import { DOCUMENT_TYPES } from '../documents/service.js';
import type { FormField, WorkflowStep } from './seed-parts.js';

/* ------------------------------- constants -------------------------------- */

const MAX_IMPORT_ROWS = 2000;
const MAX_CHANGES_LISTED = 400;
const MAX_MONEY = 10_000_000_000;

export const SECTION_KEYS = ['base', 'pricing', 'policy', 'form', 'documents', 'workflow', 'seo', 'faq', 'guide'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export const SECTION_META: Record<SectionKey, { title: string; sheet: string; description: string }> = {
  base: { title: 'اطلاعات پایه', sheet: 'اطلاعات پایه', description: 'عنوان، اسلاگ، دسته، خلاصه، توضیح، تصویر، آیکون، برچسب‌ها و ترتیب نمایش' },
  pricing: { title: 'قیمت و زمان', sheet: 'قیمت و زمان', description: 'قیمت پایه، تخفیف، مدت انجام و تنظیمات انجام فوری' },
  policy: { title: 'تنظیمات و خط‌مشی', sheet: 'تنظیمات و خط‌مشی', description: 'پوشش جغرافیایی و شهرها، روش پرداخت، اعلان تماس، هزینه‌های سازمانی، درخواست کد تأییدِ حین انجام، وضعیت انتشار و پذیرش' },
  form: { title: 'فیلدهای فرم', sheet: 'فیلدهای فرم', description: 'فیلدهای فرم درخواست؛ هر ردیف یک فیلد (کلید، عنوان، نوع، اجباری، گزینه‌ها، راهنما، حداکثر طول)' },
  documents: { title: 'مدارک لازم', sheet: 'مدارک لازم', description: 'مدارک لازم برای ثبت درخواست؛ هر ردیف یک مدرک (کلید، عنوان، الزامی، نوع مدرک، توضیح)' },
  workflow: { title: 'گردش کار', sheet: 'گردش کار', description: 'مراحل انجام کار؛ هر ردیف یک مرحله (عنوان، توضیح، نقش، نوع مرحله، نیاز به مدرک)' },
  seo: { title: 'سئو و متادیتا', sheet: 'سئو', description: 'عنوان متا، توضیح متا، کلیدواژه‌ها، H1، خلاصهٔ هوش مصنوعی و تنظیمات ایندکس' },
  faq: { title: 'پرسش‌های متداول', sheet: 'پرسش‌های متداول', description: 'پرسش و پاسخ‌های متداول هر خدمت؛ هر ردیف یک پرسش' },
  guide: { title: 'راهنمای خدمت', sheet: 'راهنمای خدمت', description: 'راهنمای مشتری: متن معرفی، چه کسانی می‌توانند، آمادگی و مدارک، مراحل انجام (هر خط: عنوان | توضیح)، نکته‌ها، هشدارها و توضیح زمان و هزینه (هر خط یک مورد)' },
};

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalizeNumericText(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[\s٬،,_]/g, '')
    .trim();
}

function cellRaw(cell: ExcelJS.Cell): unknown {
  const value = cell.value as any;
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('result' in value) return value.result ?? null;
    if ('richText' in value) return (value.richText as Array<{ text: string }>).map((t) => t.text).join('');
    if ('text' in value) return String(value.text);
    if ('error' in value) return null;
    return null;
  }
  return value;
}

function cellText(cell: ExcelJS.Cell): string {
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined) return '';
  return String(raw).trim();
}

function cellNumber(cell: ExcelJS.Cell): number | null {
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  const text = normalizeNumericText(String(raw));
  if (!text) return null;
  if (!/^-?\d+(\.\d+)?$/.test(text)) return NaN;
  return Number(text);
}

const TRUE_WORDS = new Set(['بله', 'بلی', 'آره', 'دارد', 'فعال', 'yes', 'true', '1', 'on']);
const FALSE_WORDS = new Set(['خیر', 'نه', 'ندارد', 'غیرفعال', 'no', 'false', '0', 'off']);

function cellBool(cell: ExcelJS.Cell): boolean | null | 'invalid' {
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const text = cellText(cell).toLowerCase();
  if (!text) return null;
  if (TRUE_WORDS.has(text)) return true;
  if (FALSE_WORDS.has(text)) return false;
  const numeric = normalizeNumericText(text);
  if (numeric === '1') return true;
  if (numeric === '0') return false;
  return 'invalid';
}

function durationDays(minutes: number): number {
  return Math.max(1, Math.ceil(minutes / 1440));
}

/* ----------------------------- sheet descriptions -------------------------- */

/**
 * Every column the exporter writes, keyed by the stable `key` stored in the
 * header cell's note. The importer matches columns by **either** the note key
 * or a synonym of the Persian header text, so a hand-made sheet with just the
 * Persian headers still maps correctly.
 */
interface ColumnDef {
  key: string;
  label: string;
  synonyms?: string[];
  width?: number;
  editable?: boolean;
}

const SLUG_COL: ColumnDef = { key: 'slug', label: 'اسلاگ', width: 26, editable: true };
const TITLE_READONLY: ColumnDef = { key: 'titleReadonly', label: 'عنوان خدمت', width: 30, editable: false };

const SECTION_COLUMNS: Record<SectionKey, ColumnDef[]> = {
  base: [
    SLUG_COL,
    { key: 'title', label: 'عنوان خدمت', synonyms: ['عنوان'], width: 30 },
    { key: 'categoryTitle', label: 'دسته‌بندی (عنوان یا اسلاگ)', synonyms: ['دسته', 'دسته‌بندی'], width: 26 },
    { key: 'summary', label: 'خلاصه', width: 40 },
    { key: 'description', label: 'توضیح کامل', width: 60 },
    { key: 'image', label: 'تصویر (نشانی)', synonyms: ['تصویر'], width: 30 },
    { key: 'icon', label: 'آیکون', width: 20 },
    { key: 'tags', label: 'برچسب‌ها (با ویرگول)', synonyms: ['برچسب'], width: 28 },
    { key: 'sortOrder', label: 'ترتیب نمایش', width: 12 },
    TITLE_READONLY,
  ],
  pricing: [
    SLUG_COL,
    TITLE_READONLY,
    { key: 'baseFee', label: 'قیمت پایه (ریال)', synonyms: ['قیمت پایه', 'هزینه پایه'], width: 18 },
    { key: 'discountPercent', label: 'تخفیف (٪)', synonyms: ['تخفیف'], width: 12 },
    { key: 'finalFee', label: 'مبلغ نهایی (خودکار)', width: 18, editable: false },
    { key: 'estimatedMinutes', label: 'مدت انجام (دقیقه)', synonyms: ['مدت انجام'], width: 16 },
    { key: 'urgentEnabled', label: 'حالت فوری فعال است؟', synonyms: ['حالت فوری'], width: 16 },
    { key: 'urgentPercent', label: 'افزایش فوری (٪)', width: 14 },
    { key: 'urgentMinutes', label: 'مدت فوری (دقیقه)', width: 16 },
    { key: 'urgentCapacity', label: 'ظرفیت فوری (تعداد)', width: 16 },
    { key: 'status', label: 'وضعیت', width: 12, editable: false },
  ],
  policy: [
    SLUG_COL,
    TITLE_READONLY,
    { key: 'coverage', label: 'پوشش (سراسری/شهرها)', synonyms: ['پوشش', 'محدوده'], width: 18 },
    { key: 'cityIds', label: 'شناسهٔ شهرها (با ویرگول)', synonyms: ['شهرها', 'شناسه شهرها'], width: 30 },
    { key: 'paymentMethods', label: 'روش پرداخت (online,wallet)', synonyms: ['روش پرداخت'], width: 20 },
    { key: 'contactNotice', label: 'اعلان تماس/تذکر', synonyms: ['اعلان تماس'], width: 40 },
    { key: 'hasExternalCosts', label: 'هزینهٔ سازمانی دارد؟', synonyms: ['هزینه سازمانی'], width: 16 },
    { key: 'externalCostsNote', label: 'توضیح هزینهٔ سازمانی', width: 40 },
    { key: 'externalCostItems', label: 'اقلام هزینهٔ سازمانی (عنوان=مبلغ؛ با | جدا)', synonyms: ['اقلام هزینه سازمانی'], width: 40 },
    { key: 'requiresManagerApproval', label: 'تأیید مدیر لازم است؟', width: 16 },
    { key: 'requiresVerificationCode', label: 'کد تأییدِ حین انجام لازم است؟', width: 22 },
    { key: 'isPublished', label: 'منتشر شده؟', synonyms: ['انتشار', 'منتشر'], width: 12 },
    { key: 'acceptingRequests', label: 'پذیرش درخواست فعال؟', synonyms: ['پذیرش درخواست'], width: 16 },
    { key: 'needsReview', label: 'نیازمند بازبینی؟', width: 14 },
  ],
  form: [
    SLUG_COL,
    { key: 'fieldOrder', label: 'ترتیب', width: 10 },
    { key: 'fieldKey', label: 'کلید فیلد', synonyms: ['کلید'], width: 22 },
    { key: 'fieldLabel', label: 'عنوان فیلد', synonyms: ['عنوان'], width: 28 },
    { key: 'fieldType', label: 'نوع فیلد', synonyms: ['نوع'], width: 18 },
    { key: 'fieldRequired', label: 'اجباری؟', synonyms: ['اجباری'], width: 12 },
    { key: 'fieldOptions', label: 'گزینه‌ها (با | جدا)', synonyms: ['گزینه‌ها'], width: 36 },
    { key: 'fieldPlaceholder', label: 'راهنمای کوتاه', synonyms: ['placeholder'], width: 26 },
    { key: 'fieldHelp', label: 'متن راهنما', synonyms: ['راهنما'], width: 32 },
    { key: 'fieldMaxLength', label: 'حداکثر طول', width: 12 },
  ],
  documents: [
    SLUG_COL,
    { key: 'docOrder', label: 'ترتیب', width: 10 },
    { key: 'docKey', label: 'کلید مدرک', width: 22 },
    { key: 'docTitle', label: 'عنوان مدرک', synonyms: ['عنوان'], width: 30 },
    { key: 'docRequired', label: 'الزامی؟', synonyms: ['الزامی', 'اجباری'], width: 12 },
    { key: 'docType', label: 'نوع مدرک', width: 20 },
    { key: 'docNote', label: 'توضیح/تذکر', synonyms: ['توضیح'], width: 34 },
  ],
  workflow: [
    SLUG_COL,
    { key: 'stepOrder', label: 'ترتیب', width: 10 },
    { key: 'stepTitle', label: 'عنوان مرحله', synonyms: ['عنوان'], width: 30 },
    { key: 'stepKind', label: 'نوع مرحله', width: 18 },
    { key: 'stepRole', label: 'نقش مسئول', width: 18 },
    { key: 'stepDescription', label: 'توضیح مرحله', synonyms: ['توضیح'], width: 40 },
    { key: 'stepRequiresDocument', label: 'نیاز به مدرک؟', width: 14 },
  ],
  seo: [
    SLUG_COL,
    TITLE_READONLY,
    { key: 'seoMetaTitle', label: 'عنوان متا', width: 34 },
    { key: 'seoMetaDescription', label: 'توضیح متا', width: 44 },
    { key: 'seoKeywords', label: 'کلیدواژه‌ها (با ویرگول)', synonyms: ['کلیدواژه'], width: 34 },
    { key: 'seoFocusKeyword', label: 'کلیدواژهٔ اصلی', width: 22 },
    { key: 'seoH1Title', label: 'عنوان H1', width: 34 },
    { key: 'seoCanonicalUrl', label: 'نشانی کانونیکال', width: 30 },
    { key: 'seoRobotsIndex', label: 'ایندکس شود؟', width: 12 },
    { key: 'seoRobotsFollow', label: 'دنبال شود؟', width: 12 },
    { key: 'seoOgTitle', label: 'عنوان OG', width: 30 },
    { key: 'seoOgDescription', label: 'توضیح OG', width: 40 },
    { key: 'seoOgImage', label: 'تصویر OG', width: 30 },
    { key: 'seoTwitterCard', label: 'کارت توییتر (summary/summary_large_image)', width: 26 },
    { key: 'seoAiSummary', label: 'خلاصهٔ هوش مصنوعی', width: 50 },
  ],
  faq: [
    SLUG_COL,
    TITLE_READONLY,
    { key: 'faqOrder', label: 'ترتیب', width: 10 },
    { key: 'faqQuestion', label: 'پرسش', width: 40 },
    { key: 'faqAnswer', label: 'پاسخ', width: 60 },
  ],
  guide: [
    SLUG_COL,
    TITLE_READONLY,
    { key: 'guideIntro', label: 'متن راهنما', width: 60 },
    { key: 'guideWhoCanApply', label: 'چه کسانی می‌توانند (هر خط یک مورد)', width: 40 },
    { key: 'guidePrepare', label: 'آمادگی و مدارک (هر خط یک مورد)', width: 40 },
    { key: 'guideSteps', label: 'مراحل انجام (هر خط: عنوان | توضیح)', width: 50 },
    { key: 'guideTips', label: 'نکته‌ها (هر خط یک مورد)', width: 44 },
    { key: 'guideWarnings', label: 'هشدارها (هر خط یک مورد)', width: 44 },
    { key: 'guideDurationNote', label: 'توضیح زمان انجام', width: 36 },
    { key: 'guideCostNote', label: 'توضیح هزینه', width: 36 },
  ],
};

const FIELD_TYPE_LABELS: Record<string, string> = {
  text: 'متن', tel: 'شماره تماس', number: 'عدد', national_id: 'کد ملی', date: 'تاریخ', textarea: 'متن طولانی',
  select: 'انتخاب از فهرست', radio: 'تک‌انتخاب', checkbox: 'تیک تأیید', file: 'فایل / تصویر', money: 'مبلغ (ریال)',
  iban: 'شماره شبا', postal_code: 'کد پستی',
};
const FIELD_TYPE_BY_LABEL = new Map(Object.entries(FIELD_TYPE_LABELS).map(([code, label]) => [label, code]));
const ALLOWED_FIELD_TYPES = new Set(Object.keys(FIELD_TYPE_LABELS));

const WORKFLOW_KIND_LABELS: Record<string, string> = {
  action: 'اقدام کارمند', waiting_customer: 'انتظار از مشتری', waiting_organization: 'انتظار از سازمان',
  followup: 'پیگیری', delivery: 'تحویل به مشتری',
};
const WORKFLOW_KIND_BY_LABEL = new Map(Object.entries(WORKFLOW_KIND_LABELS).map(([code, label]) => [label, code]));
const ALLOWED_WORKFLOW_KINDS = new Set(Object.keys(WORKFLOW_KIND_LABELS));

const DOC_TYPE_LABELS: Map<string, string> = new Map(DOCUMENT_TYPES.map((type) => [type.code as string, type.label as string]));
const DOC_TYPE_BY_LABEL: Map<string, string> = new Map(DOCUMENT_TYPES.map((type) => [type.label as string, type.code as string]));

const PAYMENT_LABELS: Record<string, string> = { online: 'پرداخت اینترنتی', wallet: 'کیف پول' };
const PAYMENT_BY_LABEL = new Map(Object.entries(PAYMENT_LABELS).map(([code, label]) => [label, code]));

const COVERAGE_LABELS: Record<string, string> = { nationwide: 'سراسری', cities: 'فقط شهرهای انتخابی' };
const COVERAGE_BY_LABEL = new Map(Object.entries(COVERAGE_LABELS).map(([code, label]) => [label, code]));

/* --------------------------------- export ---------------------------------- */

const EDITABLE_FILL = 'FFFDF3D7';
const FIXED_FILL = 'FFF1F5F9';
const HEADER_FILL = 'FF1E293B';
const TITLE_FILL = 'FF0F172A';

function listOf(values: unknown): string[] {
  if (Array.isArray(values)) return values.map(String).filter(Boolean);
  return String(values ?? '').split(/[،,]/).map((item) => item.trim()).filter(Boolean);
}

function joinPipe(values: unknown): string {
  if (Array.isArray(values)) return values.map(String).join('|');
  return String(values ?? '');
}

function externalItemsText(items: { title: string; amount: number }[]): string {
  return (items ?? []).map((item) => `${item.title}=${item.amount}`).join(' | ');
}

/** One guide item per line; a step carries its optional description after «|». */
function guideLines(items: string[]): string {
  return (items ?? []).filter(Boolean).join('\n');
}
function guideStepsText(steps: { title: string; description?: string }[]): string {
  return (steps ?? []).filter((step) => step?.title).map((step) => (step.description ? `${step.title} | ${step.description}` : step.title)).join('\n');
}
/** Split a multi-line guide cell; tolerates a single line that uses «|» as the separator. */
function splitGuideLines(text: string | null): string[] {
  if (!text) return [];
  const lines = text.includes('\n') ? text.split(/\r?\n/) : text.includes('|') ? text.split('|') : [text];
  return lines.map((line) => line.trim()).filter(Boolean);
}
function splitGuideSteps(text: string | null): { title: string; description?: string }[] {
  if (!text) return [];
  const lines = text.includes('\n') ? text.split(/\r?\n/) : [text];
  return lines.map((line) => line.trim()).filter(Boolean).map((line) => {
    const [title, ...rest] = line.split('|');
    const description = rest.join('|').trim();
    return description ? { title: title.trim(), description } : { title: title.trim() };
  }).filter((step) => step.title);
}

interface ExportService {
  dto: ServiceDTO;
}

async function loadAllServices(): Promise<ServiceDTO[]> {
  // Read the full rows directly so we get every section, including unpublished
  // and archived, with their categories.
  const rows = await q<any>(
    `SELECT s.*, c.title AS category_title, c.slug AS category_slug
     FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
     ORDER BY s.sort_order ASC, s.title ASC`,
  );
  const { mapService } = await import('./service.js');
  return rows.map((row) => mapService(row));
}

export function parseSections(raw: unknown): SectionKey[] {
  const text = String(raw ?? '').trim();
  if (!text || text === 'all') return [...SECTION_KEYS];
  const requested = text.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
  const valid = SECTION_KEYS.filter((key) => requested.includes(key));
  if (!valid.length) {
    throw badRequest(`بخش‌های خواسته‌شده معتبر نیستند. مقادیر مجاز: ${SECTION_KEYS.join(', ')}`);
  }
  return valid;
}

export async function buildFullServicesWorkbook(sections: SectionKey[] = [...SECTION_KEYS]): Promise<Buffer> {
  const services = await loadAllServices();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'pishkan';
  workbook.created = new Date();
  const selected = SECTION_KEYS.filter((key) => sections.includes(key));

  for (const section of selected) {
    const meta = SECTION_META[section];
    const columns = SECTION_COLUMNS[section];
    const sheet = workbook.addWorksheet(meta.sheet, {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }],
    });
    sheet.columns = columns.map((column) => ({ width: column.width ?? 18 }));

    sheet.mergeCells(1, 1, 1, columns.length);
    const titleCell = sheet.getCell(1, 1);
    titleCell.value = `${meta.title} — خروجی کامل خدمات پیکان`;
    titleCell.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' }, name: 'Tahoma' };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TITLE_FILL } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    sheet.getRow(1).height = 28;

    sheet.mergeCells(2, 1, 2, columns.length);
    const note = sheet.getCell(2, 1);
    note.value = `[section:${section}] ${meta.description} — سلول خالی یعنی «بدون تغییر». اسلاگ کلید است؛ اسلاگ جدید با عنوان معتبر در برگهٔ «اطلاعات پایه» خدمت تازه می‌سازد. تاریخ: ${new Date().toISOString().slice(0, 10)}`;
    note.font = { size: 9, color: { argb: 'FF475569' }, name: 'Tahoma' };
    note.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    sheet.getRow(2).height = 26;

    columns.forEach((column, index) => {
      const cell = sheet.getRow(3).getCell(index + 1);
      cell.value = column.label;
      cell.note = column.key; // stable key for the importer
      cell.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' }, name: 'Tahoma' };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    sheet.getRow(3).height = 36;

    let rowIndex = 4;
    const writeRow = (values: Record<string, string | number | null | undefined>, editableKeys: Set<string> = new Set()) => {
      const row = sheet.getRow(rowIndex);
      columns.forEach((column, index) => {
        const cell = row.getCell(index + 1);
        const value = values[column.key];
        if (value !== undefined && value !== null && value !== '') cell.value = value;
        const editable = editableKeys.has(column.key);
        cell.font = { size: 10, name: 'Tahoma', bold: editable };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: editable ? EDITABLE_FILL : FIXED_FILL } };
        cell.alignment = { vertical: 'middle', wrapText: true };
      });
      rowIndex += 1;
    };

    for (const service of services) {
      const common = { titleReadonly: service.title, slug: service.slug };
      if (section === 'base') {
        writeRow({
          ...common,
          title: service.title,
          categoryTitle: service.categorySlug ? `${service.categoryTitle ?? service.categorySlug} (${service.categorySlug})` : (service.categoryTitle ?? ''),
          summary: service.summary,
          description: service.description,
          image: service.image ?? '',
          icon: service.icon ?? '',
          tags: service.tags.join('، '),
          sortOrder: service.sortOrder,
        }, new Set(['slug', 'title', 'categoryTitle', 'summary', 'description', 'image', 'icon', 'tags', 'sortOrder']));
      } else if (section === 'pricing') {
        const finalFee = Math.max(0, Math.round(service.baseFee * (1 - service.discountPercent / 100)));
        writeRow({
          ...common,
          baseFee: service.baseFee,
          discountPercent: service.discountPercent,
          finalFee,
          estimatedMinutes: service.estimatedMinutes,
          urgentEnabled: service.urgentEnabled ? 'بله' : 'خیر',
          urgentPercent: service.urgentPercent,
          urgentMinutes: service.urgentMinutes,
          urgentCapacity: service.urgentCapacity,
          status: service.archivedAt ? 'آرشیو' : service.isPublished ? 'منتشر' : 'پیش‌نویس',
        }, new Set(['baseFee', 'discountPercent', 'estimatedMinutes', 'urgentEnabled', 'urgentPercent', 'urgentMinutes', 'urgentCapacity']));
      } else if (section === 'policy') {
        writeRow({
          ...common,
          coverage: COVERAGE_LABELS[service.coverage] ?? service.coverage,
          cityIds: service.cityIds.join(', '),
          paymentMethods: service.paymentMethods.join(', '),
          contactNotice: service.contactNotice ?? '',
          hasExternalCosts: service.hasExternalCosts ? 'بله' : 'خیر',
          externalCostsNote: service.externalCostsNote ?? '',
          externalCostItems: externalItemsText(service.externalCostItems ?? []),
          requiresManagerApproval: service.requiresManagerApproval ? 'بله' : 'خیر',
          requiresVerificationCode: service.requiresVerificationCode ? 'بله' : 'خیر',
          isPublished: service.isPublished ? 'بله' : 'خیر',
          acceptingRequests: service.acceptingRequests ? 'بله' : 'خیر',
          needsReview: service.needsReview ? 'بله' : 'خیر',
        }, new Set(['coverage', 'cityIds', 'paymentMethods', 'contactNotice', 'hasExternalCosts', 'externalCostsNote', 'externalCostItems', 'requiresManagerApproval', 'requiresVerificationCode', 'isPublished', 'acceptingRequests', 'needsReview']));
      } else if (section === 'form') {
        const fields = service.form ?? [];
        if (!fields.length) {
          writeRow({ slug: service.slug }, new Set(['slug']));
        } else {
          fields.forEach((field, index) => {
            writeRow({
              slug: service.slug,
              fieldOrder: index + 1,
              fieldKey: field.key,
              fieldLabel: field.label,
              fieldType: FIELD_TYPE_LABELS[field.type] ?? field.type,
              fieldRequired: field.required ? 'بله' : 'خیر',
              fieldOptions: joinPipe(field.options ?? []),
              fieldPlaceholder: field.placeholder ?? '',
              fieldHelp: field.help ?? '',
              fieldMaxLength: field.maxLength ?? '',
            }, new Set(['fieldKey', 'fieldLabel', 'fieldType', 'fieldRequired', 'fieldOptions', 'fieldPlaceholder', 'fieldHelp', 'fieldMaxLength']));
          });
        }
      } else if (section === 'documents') {
        const docs = service.documents ?? [];
        if (!docs.length) {
          writeRow({ slug: service.slug }, new Set(['slug']));
        } else {
          docs.forEach((doc, index) => {
            writeRow({
              slug: service.slug,
              docOrder: index + 1,
              docKey: doc.key,
              docTitle: doc.title,
              docRequired: doc.required ? 'بله' : 'خیر',
              docType: doc.documentType ? (DOC_TYPE_LABELS.get(doc.documentType) ?? doc.documentType) : '',
              docNote: doc.note ?? '',
            }, new Set(['docKey', 'docTitle', 'docRequired', 'docType', 'docNote']));
          });
        }
      } else if (section === 'workflow') {
        const steps = service.workflow ?? [];
        if (!steps.length) {
          writeRow({ slug: service.slug }, new Set(['slug']));
        } else {
          steps.forEach((step, index) => {
            writeRow({
              slug: service.slug,
              stepOrder: index + 1,
              stepTitle: step.title,
              stepKind: WORKFLOW_KIND_LABELS[step.kind ?? 'action'] ?? step.kind ?? 'action',
              stepRole: step.role ?? '',
              stepDescription: step.description ?? '',
              stepRequiresDocument: step.requiresDocument ? 'بله' : 'خیر',
            }, new Set(['stepTitle', 'stepKind', 'stepRole', 'stepDescription', 'stepRequiresDocument']));
          });
        }
      } else if (section === 'seo') {
        const seo = service.seo;
        writeRow({
          ...common,
          seoMetaTitle: seo.metaTitle,
          seoMetaDescription: seo.metaDescription,
          seoKeywords: seo.keywords.join('، '),
          seoFocusKeyword: seo.focusKeyword,
          seoH1Title: seo.h1Title,
          seoCanonicalUrl: seo.canonicalUrl,
          seoRobotsIndex: seo.robotsIndex ? 'بله' : 'خیر',
          seoRobotsFollow: seo.robotsFollow ? 'بله' : 'خیر',
          seoOgTitle: seo.ogTitle,
          seoOgDescription: seo.ogDescription,
          seoOgImage: seo.ogImage,
          seoTwitterCard: seo.twitterCard,
          seoAiSummary: seo.aiSummary,
        }, new Set(['seoMetaTitle', 'seoMetaDescription', 'seoKeywords', 'seoFocusKeyword', 'seoH1Title', 'seoCanonicalUrl', 'seoRobotsIndex', 'seoRobotsFollow', 'seoOgTitle', 'seoOgDescription', 'seoOgImage', 'seoTwitterCard', 'seoAiSummary']));
      } else if (section === 'faq') {
        const faq = service.seo.faq ?? [];
        if (!faq.length) {
          writeRow({ slug: service.slug }, new Set(['slug']));
        } else {
          faq.forEach((item, index) => {
            writeRow({
              slug: service.slug,
              faqOrder: index + 1,
              faqQuestion: item.question,
              faqAnswer: item.answer,
            }, new Set(['faqQuestion', 'faqAnswer']));
          });
        }
      } else if (section === 'guide') {
        const guide = service.guide;
        writeRow({
          ...common,
          guideIntro: guide.intro,
          guideWhoCanApply: guideLines(guide.whoCanApply),
          guidePrepare: guideLines(guide.prepare),
          guideSteps: guideStepsText(guide.steps),
          guideTips: guideLines(guide.tips),
          guideWarnings: guideLines(guide.warnings),
          guideDurationNote: guide.durationNote,
          guideCostNote: guide.costNote,
        }, new Set(['guideIntro', 'guideWhoCanApply', 'guidePrepare', 'guideSteps', 'guideTips', 'guideWarnings', 'guideDurationNote', 'guideCostNote']));
      }
    }

    const lastRow = Math.max(4, rowIndex - 1);
    sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: lastRow, column: columns.length } };
  }

  // Help sheet (not a data sheet; importer ignores it).
  const help = workbook.addWorksheet('راهنما', { views: [{ rightToLeft: true }] });
  help.columns = [{ width: 120 }];
  const helpLines = [
    { text: 'راهنمای ورود و خروج کامل خدمات', bold: true },
    { text: '۱) در خروجی می‌توانید بخش‌ها را انتخاب کنید؛ هر بخش یک برگه است و فقط برگه‌های انتخاب‌شده در فایل هستند.' },
    { text: '۲) ورودی، بخش هر برگه را خودکار از سرستون‌ها تشخیص می‌دهد؛ لازم نیست برگه‌ها را تغییر نام دهید و هر زیرمجموعه‌ای از برگه‌ها قابل بارگذاری است.' },
    { text: '۳) «اسلاگ» کلید هر خدمت است. اگر اسلاگی در کاتالوگ نباشد و در برگهٔ «اطلاعات پایه» عنوان معتبر داشته باشد، خدمت تازه ساخته می‌شود؛ در غیر این صورت ردیف خطا می‌گیرد.' },
    { text: '۴) برای به‌روزرسانی، سلول خالی یعنی «بدون تغییر». برای خالی‌کردن یک مقدار اختیاری، «-» یا «(خالی)» بنویسید.' },
    { text: '۵) فیلدها، مدارک و مراحل گردش کار «هر ردیف یک مورد» هستند؛ همهٔ ردیف‌های یک اسلاگ با هم جایگزین همان بخش می‌شوند (ترتیب با ستون ترتیب).' },
    { text: '۶) بله/خیر را می‌توانید با «بله/خیر»، ۱/۰ یا true/false بنویسید.' },
    { text: '۷) اگر حتی یک ردیف در هر برگه‌ای خطا داشته باشد، کل ورود لغو می‌شود و هیچ چیزی تغییر نمی‌کند.' },
    { text: '۸) پیش از اعمال، یک نسخهٔ پشتیبان فقط‌دیتابیس به‌صورت خودکار ساخته می‌شود.' },
    { text: '۹) انواع فیلد: متن، شماره تماس، عدد، کد ملی، تاریخ، متن طولانی، انتخاب از فهرست، تک‌انتخاب، تیک تأیید، فایل / تصویر، مبلغ (ریال)، شماره شبا، کد پستی.' },
    { text: '۱۰) انواع مرحله: اقدام کارمند، انتظار از مشتری، انتظار از سازمان، پیگیری، تحویل به مشتری.' },
    { text: '۱۱) برگهٔ «راهنمای خدمت» یک ردیف برای هر خدمت دارد؛ در ستون‌های فهرستی هر خط یک مورد است و در ستون مراحل، هر خط «عنوان | توضیح» نوشته می‌شود.' },
  ];
  helpLines.forEach((line, index) => {
    const cell = help.getCell(index + 1, 1);
    cell.value = line.text;
    cell.alignment = { wrapText: true, vertical: 'middle' };
    cell.font = line.bold ? { bold: true, size: 13, name: 'Tahoma' } : { size: 10, name: 'Tahoma' };
    help.getRow(index + 1).height = line.bold ? 26 : 30;
  });

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

/* --------------------------------- import ---------------------------------- */

export interface FieldChange { field: string; label: string; from: unknown; to: unknown }
export interface RowChange { row: number; slug: string; title: string; fields: FieldChange[] }
export interface ImportError { row: number; slug: string | null; message: string }
export interface ImportWarning { row: number; slug: string; message: string }

export interface FullImportPreview {
  totalRows: number;
  matched: number;
  created: number;
  changed: number;
  unchanged: number;
  sections: SectionKey[];
  errors: ImportError[];
  warnings: ImportWarning[];
  changes: RowChange[];
  creates: { slug: string; title: string }[];
  truncatedChanges: boolean;
}

/** Per-service parsed updates keyed by slug, assembled from every sheet. */
interface ParsedService {
  slug: string;
  title?: string;
  exists: boolean;
  create: boolean;
  input: ServiceInput;
  /** For list sections: full replacement payloads when the sheet lists rows. */
  form?: FormField[] | null;
  documents?: ServiceDTO['documents'] | null;
  workflow?: WorkflowStep[] | null;
  faq?: { question: string; answer: string }[] | null;
  /** Partial guide edits from the guide sheet, merged over the current guide. */
  guide?: Record<string, unknown> | null;
  rowsSeen: number;
  firstRow: number;
  sectionRows: Partial<Record<SectionKey, number[]>>;
}

const SECTION_LABELS: Record<SectionKey, string> = {
  base: 'اطلاعات پایه', pricing: 'قیمت و زمان', policy: 'تنظیمات و خط‌مشی', form: 'فیلدهای فرم',
  documents: 'مدارک لازم', workflow: 'گردش کار', seo: 'سئو', faq: 'پرسش‌های متداول', guide: 'راهنمای خدمت',
};

function normalizedHeader(text: string): string {
  return text
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Match a column to its stable key via note key first, then Persian synonyms. */
function resolveColumn(column: ColumnDef, headerCell: ExcelJS.Cell, headerText: string): boolean {
  const note = String(headerCell.note ?? '').trim().toLowerCase();
  if (note && note === column.key.toLowerCase()) return true;
  const norm = normalizedHeader(headerText);
  if (!norm) return false;
  if (norm === normalizedHeader(column.label)) return true;
  for (const synonym of column.synonyms ?? []) {
    if (norm === normalizedHeader(synonym)) return true;
  }
  // Some labels carry trailing units: «قیمت پایه (ریال)» — match the base word.
  // Only the *label* may be prefix-matched. Synonyms must match exactly, else
  // «پوشش (سراسری/شهرها)» would also claim the «شهرها» column.
  const baseLabel = normalizedHeader(column.label.replace(/\(.*?\)/g, ''));
  if (baseLabel && norm.startsWith(baseLabel)) return true;
  return false;
}

/**
 * Detect which section a sheet describes.
 *
 * Primary: the `[section:key]` marker the exporter writes in the subtitle.
 * Fallback: count how many of each section's key columns are present in the
 * header row. This is what lets a hand-edited sheet (without the marker or the
 * note keys) still map correctly — only column headers are required.
 */
function detectSection(sheet: ExcelJS.Worksheet, headerRow: number): { section: SectionKey | null; map: Map<string, number> } {
  const row = sheet.getRow(headerRow);
  const headers: { col: number; text: string; cell: ExcelJS.Cell }[] = [];
  const maxCol = Math.min(row.cellCount || row.actualCellCount, 60);
  for (let col = 1; col <= maxCol; col += 1) {
    const cell = row.getCell(col);
    const text = cellText(cell);
    if (text) headers.push({ col, text, cell });
  }

  // Marker in any of the first five rows, e.g. «[section:pricing] ...».
  let marked: SectionKey | null = null;
  for (let r = 1; r < headerRow; r += 1) {
    const text = cellText(sheet.getRow(r).getCell(1));
    const match = text.match(/\[section:([a-z]+)\]/i);
    if (match && (SECTION_KEYS as readonly string[]).includes(match[1].toLowerCase())) {
      marked = match[1].toLowerCase() as SectionKey;
      break;
    }
  }

  const scoreSection = (section: SectionKey) => {
    const columns = SECTION_COLUMNS[section];
    const map = new Map<string, number>();
    for (const column of columns) {
      for (const header of headers) {
        if (map.has(column.key)) continue;
        if (resolveColumn(column, header.cell, header.text)) {
          map.set(column.key, header.col);
          break;
        }
      }
    }
    return map;
  };

  if (marked) return { section: marked, map: scoreSection(marked) };

  // No marker: pick the section whose headers match the most columns.
  let best: { section: SectionKey | null; map: Map<string, number>; score: number } = { section: null, map: new Map(), score: 0 };
  for (const section of SECTION_KEYS) {
    const map = scoreSection(section);
    const score = map.size;
    if (score > best.score) best = { section, map, score };
  }
  // Require at least a slug column plus one real column to avoid claiming noise.
  if (best.section && best.map.has('slug') && best.map.size >= 2) return { section: best.section, map: best.map };
  return { section: null, map: new Map() };
}

function findHeaderRowFor(sheet: ExcelJS.Worksheet): number {
  const limit = Math.min(sheet.rowCount, 12);
  for (let r = 1; r <= limit; r += 1) {
    const row = sheet.getRow(r);
    for (let col = 1; col <= Math.min(row.cellCount || 0, 20); col += 1) {
      // The header row is the one whose cell *text* is «اسلاگ». (A data row can
      // also mention the word in a description — we only look at the first 12
      // rows, and the export always writes the header on row 3.)
      if (normalizedHeader(cellText(row.getCell(col))) === normalizedHeader('اسلاگ')) return r;
    }
  }
  return 0;
}

interface ParsedSheet {
  sheetName: string;
  section: SectionKey;
  headerRow: number;
  map: Map<string, number>;
}

function readCell(row: ExcelJS.Row, map: Map<string, number>, key: string): ExcelJS.Cell | null {
  const col = map.get(key);
  return col ? row.getCell(col) : null;
}

function readText(row: ExcelJS.Row, map: Map<string, number>, key: string): string | null {
  const cell = readCell(row, map, key);
  if (!cell) return null;
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  if (text === '-' || text === '(خالی)' || text === 'خالی') return '';
  return text;
}

function readBool(row: ExcelJS.Row, map: Map<string, number>, key: string): { value: boolean | null; invalid: boolean } {
  const cell = readCell(row, map, key);
  if (!cell) return { value: null, invalid: false };
  const parsed = cellBool(cell);
  if (parsed === 'invalid') return { value: null, invalid: true };
  return { value: parsed, invalid: false };
}

function readNum(row: ExcelJS.Row, map: Map<string, number>, key: string): number | null {
  const cell = readCell(row, map, key);
  if (!cell) return null;
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  return cellNumber(cell);
}

/** Split list values: accept `|` or Persian/Latin comma when a cell holds options. */
function splitCellList(text: string | null): string[] {
  if (!text) return [];
  if (text.includes('|')) return text.split('|').map((item) => item.trim()).filter(Boolean);
  return text.split(/[،,]/).map((item) => item.trim()).filter(Boolean);
}

async function analyzeFull(buffer: Buffer): Promise<{
  preview: FullImportPreview;
  updates: Map<string, ParsedService>;
}> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as any);
  } catch {
    throw badRequest('فایل خوانده نشد. فقط فایل .xlsx ساخته‌شده توسط خروجی «پیکان» پذیرفته می‌شود.');
  }

  const errors: ImportError[] = [];
  const warnings: ImportWarning[] = [];
  const pushError = (row: number, slug: string | null, message: string) => errors.push({ row, slug, message });

  // Disk state.
  const existingServices = await loadAllServices();
  const existingBySlug = new Map(existingServices.map((service) => [service.slug, service]));
  const categories = await listCategories({ includeInactive: true });
  const categoryBySlug = new Map(categories.map((c) => [c.slug.toLowerCase(), c]));
  const categoryByTitle = new Map(categories.map((c) => [c.title.trim(), c]));
  const cities = await q<{ id: string; name: string; province: string }>('SELECT id, name, province FROM cities WHERE is_active = 1');
  const cityIdsValid = new Set(cities.map((c) => c.id));

  // Sheets.
  const parsedSheets: ParsedSheet[] = [];
  const sectionSet = new Set<SectionKey>();
  for (const sheet of workbook.worksheets) {
    if (sheet.name === 'راهنما' || sheet.name.toLowerCase() === 'help') continue;
    const headerRow = findHeaderRowFor(sheet);
    if (!headerRow) continue;
    const detected = detectSection(sheet, headerRow);
    if (!detected.section) continue;
    parsedSheets.push({ sheetName: sheet.name, section: detected.section, headerRow, map: detected.map });
    sectionSet.add(detected.section);
  }
  if (!parsedSheets.length) {
    throw badRequest('هیچ برگهٔ قابل‌تشخیصی در فایل پیدا نشد. حداقل یک برگه با ستون «اسلاگ» و سرستون‌های معتبر لازم است.');
  }
  const sections = SECTION_KEYS.filter((key) => sectionSet.has(key));

  const updates = new Map<string, ParsedService>();
  const perSectionRows: Record<SectionKey, Map<string, number[]>> = {
    base: new Map(), pricing: new Map(), policy: new Map(), form: new Map(),
    documents: new Map(), workflow: new Map(), seo: new Map(), faq: new Map(), guide: new Map(),
  };

  const ensureService = (slug: string, row: number): ParsedService => {
    let entry = updates.get(slug);
    if (!entry) {
      const existing = existingBySlug.get(slug);
      entry = {
        slug,
        exists: Boolean(existing),
        create: !existing,
        input: {},
        rowsSeen: 0,
        firstRow: row,
        sectionRows: {},
      };
      updates.set(slug, entry);
    }
    entry.rowsSeen += 1;
    return entry;
  };

  let totalRows = 0;

  for (const parsed of parsedSheets) {
    const sheet = workbook.getWorksheet(parsed.sheetName)!;
    const { section, map, headerRow } = parsed;
    const slug = (row: ExcelJS.Row): string => String(readText(row, map, 'slug') ?? '').trim();
    const slugOk = (value: string) => /^[a-z0-9][a-z0-9-]{0,119}$/.test(value);

    for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      if (row.cellCount === 0) continue;
      const slugRaw = slug(row);
      // Skip fully-empty rows (no slug AND no content in mapped columns).
      const anyValue = [...map.values()].some((col) => {
        const raw = cellRaw(row.getCell(col));
        return raw !== null && raw !== undefined && String(raw).trim() !== '';
      });
      if (!slugRaw && !anyValue) continue;
      totalRows += 1;
      if (totalRows > MAX_IMPORT_ROWS * 4) throw badRequest('تعداد ردیف‌های فایل بیش از حد مجاز است.');

      if (!slugRaw) { pushError(r, null, `برگهٔ «${SECTION_META[section].sheet}»: ستون اسلاگ خالی است.`); continue; }
      if (!slugOk(slugRaw)) { pushError(r, slugRaw, `برگهٔ «${SECTION_META[section].sheet}»: فرمت اسلاگ نامعتبر است.`); continue; }

      const entry = ensureService(slugRaw, r);
      perSectionRows[section].set(slugRaw, [...(perSectionRows[section].get(slugRaw) ?? []), r]);
      entry.sectionRows[section] = [...(entry.sectionRows[section] ?? []), r];

      if (section === 'base') {
        const title = readText(row, map, 'title');
        if (title !== null) {
          if (title.trim().length < 3) pushError(r, slugRaw, 'عنوان خدمت باید حداقل ۳ کاراکتر باشد.');
          else entry.input.title = title.trim().slice(0, 200);
        }
        const categoryText = readText(row, map, 'categoryTitle');
        if (categoryText !== null) {
          if (categoryText === '') entry.input.categoryId = null;
          else {
            const paren = categoryText.match(/\(([^)]+)\)\s*$/);
            const slugCandidate = paren ? paren[1].trim().toLowerCase() : categoryText.trim().toLowerCase();
            const titleCandidate = categoryText.replace(/\([^)]*\)\s*$/, '').trim();
            const cat = categoryBySlug.get(slugCandidate) ?? categoryByTitle.get(titleCandidate) ?? categoryBySlug.get(titleCandidate);
            if (!cat) pushError(r, slugRaw, `دسته‌بندی «${categoryText}» پیدا نشد.`);
            else entry.input.categoryId = cat.id;
          }
        }
        const summary = readText(row, map, 'summary');
        if (summary !== null) {
          if (summary.length > 300) pushError(r, slugRaw, 'خلاصه حداکثر ۳۰۰ کاراکتر است.');
          else entry.input.summary = summary;
        }
        const description = readText(row, map, 'description');
        if (description !== null) {
          if (description.length > 8000) pushError(r, slugRaw, 'توضیح کامل حداکثر ۸۰۰۰ کاراکتر است.');
          else entry.input.description = description;
        }
        const image = readText(row, map, 'image');
        if (image !== null) {
          if (image && !/^\/images\/services\/.+\.(webp|png)$/i.test(image) && !/^https?:\/\//i.test(image)) {
            pushError(r, slugRaw, 'نشانی تصویر باید با /images/services/ شروع شود و به webp یا png ختم شود.');
          } else entry.input.image = image || null;
        }
        const icon = readText(row, map, 'icon');
        if (icon !== null) entry.input.icon = icon.slice(0, 500) || null;
        const tags = readText(row, map, 'tags');
        if (tags !== null) {
          const list = listOf(tags).map((tag) => tag.slice(0, 40)).slice(0, 20);
          entry.input.tags = list;
        }
        const sortOrder = readNum(row, map, 'sortOrder');
        if (sortOrder !== null) {
          if (Number.isNaN(sortOrder) || !Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 100_000) {
            pushError(r, slugRaw, 'ترتیب نمایش باید عدد صحیح بین ۰ و ۱۰۰٬۰۰۰ باشد.');
          } else entry.input.sortOrder = sortOrder;
        }
      } else if (section === 'pricing') {
        const baseFee = readNum(row, map, 'baseFee');
        if (baseFee !== null) {
          if (Number.isNaN(baseFee) || !Number.isInteger(baseFee) || baseFee < 0 || baseFee > MAX_MONEY) {
            pushError(r, slugRaw, `قیمت پایه نامعتبر است؛ عدد صحیح بین ۰ و ${MAX_MONEY.toLocaleString('en-US')} ریال.`);
          } else entry.input.baseFee = baseFee;
        }
        const discount = readNum(row, map, 'discountPercent');
        if (discount !== null) {
          if (Number.isNaN(discount) || discount < 0 || discount > 100) pushError(r, slugRaw, 'تخفیف باید بین ۰ و ۱۰۰ باشد.');
          else entry.input.discountPercent = discount;
        }
        const minutes = readNum(row, map, 'estimatedMinutes');
        if (minutes !== null) {
          if (Number.isNaN(minutes) || !Number.isInteger(minutes) || minutes < 60 || minutes > 200) {
            pushError(r, slugRaw, 'مدت انجام باید عدد صحیح دقیقه بین ۶۰ و ۲۰۰ باشد.');
          } else entry.input.estimatedMinutes = minutes;
        }
        const urgentEnabled = readBool(row, map, 'urgentEnabled');
        if (urgentEnabled.invalid) pushError(r, slugRaw, 'حالت فوری فقط «بله» یا «خیر» است.');
        else if (urgentEnabled.value === false) pushError(r, slugRaw, 'انجام فوری برای همهٔ خدمات فعال است و قابل غیرفعال‌کردن نیست.');
        else if (urgentEnabled.value === true) entry.input.urgentEnabled = true;
        const urgentPercent = readNum(row, map, 'urgentPercent');
        if (urgentPercent !== null) {
          if (Number.isNaN(urgentPercent) || urgentPercent !== 30) pushError(r, slugRaw, 'افزایش هزینهٔ فوری برای همهٔ خدمات باید دقیقاً ۳۰٪ باشد.');
          else entry.input.urgentPercent = 30;
        }
        const urgentMinutes = readNum(row, map, 'urgentMinutes');
        if (urgentMinutes !== null) {
          if (Number.isNaN(urgentMinutes) || !Number.isInteger(urgentMinutes) || urgentMinutes < 15 || urgentMinutes > 30) {
            pushError(r, slugRaw, 'مدت فوری باید عدد صحیح دقیقه بین ۱۵ و ۳۰ باشد.');
          } else entry.input.urgentMinutes = urgentMinutes;
        }
        const urgentCapacity = readNum(row, map, 'urgentCapacity');
        if (urgentCapacity !== null) {
          if (Number.isNaN(urgentCapacity) || urgentCapacity !== 5) {
            pushError(r, slugRaw, 'ظرفیت فوری برای همهٔ خدمات باید دقیقاً ۵ درخواست باشد.');
          } else entry.input.urgentCapacity = 5;
        }
      } else if (section === 'policy') {
        const coverageText = readText(row, map, 'coverage');
        if (coverageText !== null) {
          const norm = coverageText.trim().toLowerCase();
          const code = (COVERAGE_LABELS as any)[norm] ? norm : COVERAGE_BY_LABEL.get(coverageText.trim()) ?? (/(nationwide|سراسری)/.test(norm) ? 'nationwide' : (/(cities|شهر)/.test(norm) ? 'cities' : ''));
          if (!code) pushError(r, slugRaw, 'پوشش باید «سراسری» یا «فقط شهرهای انتخابی» باشد.');
          else entry.input.coverage = code as 'nationwide' | 'cities';
        }
        const cityText = readText(row, map, 'cityIds');
        if (cityText !== null) {
          const list = cityText.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
          const bad: string[] = [];
          for (const city of list) {
            const byId = cityIdsValid.has(city);
            const byName = cities.find((c) => c.name === city);
            if (!byId && !byName) bad.push(city);
          }
          if (bad.length) pushError(r, slugRaw, `شهر نامعتبر: ${bad.join('، ')}`);
          else entry.input.cityIds = [...new Set(list.map((city) => cities.find((c) => c.id === city)?.id ?? cities.find((c) => c.name === city)!.id))];
        }
        const paymentText = readText(row, map, 'paymentMethods');
        if (paymentText !== null) {
          const parts = paymentText.split(/[،,|]+/).map((item) => item.trim()).filter(Boolean);
          const methods: string[] = [];
          const bad: string[] = [];
          for (const part of parts) {
            const code = (ALLOWED_PAYMENT_METHODS as readonly string[]).includes(part.toLowerCase())
              ? part.toLowerCase()
              : PAYMENT_BY_LABEL.get(part) ?? (part === 'آنلاین' ? 'online' : '');
            if (!code) bad.push(part); else methods.push(code);
          }
          if (bad.length) pushError(r, slugRaw, `روش پرداخت نامعتبر: ${bad.join('، ')}. مقادیر مجاز: online، wallet`);
          else entry.input.paymentMethods = normalizePaymentMethods(methods);
        }
        const contactNotice = readText(row, map, 'contactNotice');
        if (contactNotice !== null) {
          if (contactNotice.length > 500) pushError(r, slugRaw, 'اعلان تماس حداکثر ۵۰۰ کاراکتر است.');
          else entry.input.contactNotice = contactNotice || null;
        }
        const hasExternal = readBool(row, map, 'hasExternalCosts');
        if (hasExternal.invalid) pushError(r, slugRaw, 'هزینهٔ سازمانی فقط «بله» یا «خیر» است.');
        else if (hasExternal.value !== null) entry.input.hasExternalCosts = hasExternal.value;
        const externalNote = readText(row, map, 'externalCostsNote');
        if (externalNote !== null) entry.input.externalCostsNote = externalNote.slice(0, 1000) || null;
        const externalItems = readText(row, map, 'externalCostItems');
        if (externalItems !== null) {
          if (!externalItems) entry.input.externalCostItems = [];
          else {
            const items: { title: string; amount: number }[] = [];
            let bad = '';
            for (const chunk of externalItems.split('|').map((c) => c.trim()).filter(Boolean)) {
              const match = chunk.match(/^(.*?)[=:]\s*(.+)$/);
              if (!match) { bad = chunk; break; }
              const title = match[1].trim();
              const amount = Number(normalizeNumericText(match[2]));
              if (title.length < 2 || !Number.isFinite(amount) || amount < 0 || amount > MAX_MONEY) { bad = chunk; break; }
              items.push({ title: title.slice(0, 200), amount: Math.round(amount) });
            }
            if (bad) pushError(r, slugRaw, `قلم هزینهٔ سازمانی نامعتبر: «${bad}». قالب درست: عنوان=مبلغ | عنوان=مبلغ`);
            else if (items.length > 20) pushError(r, slugRaw, 'حداکثر ۲۰ قلم هزینهٔ سازمانی مجاز است.');
            else entry.input.externalCostItems = items;
          }
        }
        const managerApproval = readBool(row, map, 'requiresManagerApproval');
        if (managerApproval.invalid) pushError(r, slugRaw, 'تأیید مدیر فقط «بله» یا «خیر» است.');
        else if (managerApproval.value !== null) entry.input.requiresManagerApproval = managerApproval.value;
        const verificationCode = readBool(row, map, 'requiresVerificationCode');
        if (verificationCode.invalid) pushError(r, slugRaw, 'نیاز به کد تأیید فقط «بله» یا «خیر» است.');
        else if (verificationCode.value !== null) entry.input.requiresVerificationCode = verificationCode.value;
        const isPublished = readBool(row, map, 'isPublished');
        if (isPublished.invalid) pushError(r, slugRaw, 'منتشر شده فقط «بله» یا «خیر» است.');
        else if (isPublished.value !== null) entry.input.isPublished = isPublished.value;
        const accepting = readBool(row, map, 'acceptingRequests');
        if (accepting.invalid) pushError(r, slugRaw, 'پذیرش درخواست فقط «بله» یا «خیر» است.');
        else if (accepting.value !== null) entry.input.acceptingRequests = accepting.value;
        const needsReview = readBool(row, map, 'needsReview');
        if (needsReview.invalid) pushError(r, slugRaw, 'نیازمند بازبینی فقط «بله» یا «خیر» است.');
        else if (needsReview.value !== null) entry.input.needsReview = needsReview.value;
      } else if (section === 'form' || section === 'documents' || section === 'workflow' || section === 'faq') {
        // Handled after the sheet loop, grouped by slug (list sections are
        // replaced wholesale per service).
      } else if (section === 'seo') {
        const seo = entry.input.seo as any ?? (entry.input.seo = {});
        const setText = (key: string, field: string, max: number) => {
          const value = readText(row, map, key);
          if (value === null) return;
          if (value.length > max) pushError(r, slugRaw, `${key === 'seoMetaTitle' ? 'عنوان متا' : 'مقدار سئو'} حداکثر ${max} کاراکتر است.`);
          else seo[field] = value;
        };
        setText('seoMetaTitle', 'metaTitle', 120);
        setText('seoMetaDescription', 'metaDescription', 320);
        setText('seoFocusKeyword', 'focusKeyword', 80);
        setText('seoH1Title', 'h1Title', 140);
        setText('seoCanonicalUrl', 'canonicalUrl', 500);
        setText('seoOgTitle', 'ogTitle', 120);
        setText('seoOgDescription', 'ogDescription', 320);
        setText('seoOgImage', 'ogImage', 1000);
        setText('seoAiSummary', 'aiSummary', 1200);
        const keywords = readText(row, map, 'seoKeywords');
        if (keywords !== null) seo.keywords = splitCellList(keywords).map((k) => k.slice(0, 60)).filter(Boolean).slice(0, 30);
        const index = readBool(row, map, 'seoRobotsIndex');
        if (index.invalid) pushError(r, slugRaw, 'ایندکس شود فقط «بله» یا «خیر» است.');
        else if (index.value !== null) seo.robotsIndex = index.value;
        const follow = readBool(row, map, 'seoRobotsFollow');
        if (follow.invalid) pushError(r, slugRaw, 'دنبال شود فقط «بله» یا «خیر» است.');
        else if (follow.value !== null) seo.robotsFollow = follow.value;
        const card = readText(row, map, 'seoTwitterCard');
        if (card !== null) {
          if (card && card !== 'summary' && card !== 'summary_large_image') pushError(r, slugRaw, 'کارت توییتر باید summary یا summary_large_image باشد.');
          else seo.twitterCard = card || 'summary_large_image';
        }
      } else if (section === 'guide') {
        const guide = entry.input.guide as Record<string, unknown> ?? (entry.input.guide = {});
        const setGuideText = (key: string, field: string, max: number, label: string) => {
          const value = readText(row, map, key);
          if (value === null) return;
          if (value.length > max) pushError(r, slugRaw, `${label} حداکثر ${max} کاراکتر است.`);
          else guide[field] = value;
        };
        setGuideText('guideIntro', 'intro', 6000, 'متن راهنما');
        setGuideText('guideDurationNote', 'durationNote', 500, 'توضیح زمان انجام');
        setGuideText('guideCostNote', 'costNote', 500, 'توضیح هزینه');
        const who = readText(row, map, 'guideWhoCanApply');
        if (who !== null) guide.whoCanApply = splitGuideLines(who).map((item) => item.slice(0, 300)).slice(0, 15);
        const prepare = readText(row, map, 'guidePrepare');
        if (prepare !== null) guide.prepare = splitGuideLines(prepare).map((item) => item.slice(0, 300)).slice(0, 15);
        const steps = readText(row, map, 'guideSteps');
        if (steps !== null) {
          const parsedSteps = splitGuideSteps(steps).map((step) => ({
            title: step.title.slice(0, 200),
            ...(step.description ? { description: step.description.slice(0, 1000) } : {}),
          }));
          if (parsedSteps.length > 20) pushError(r, slugRaw, 'حداکثر ۲۰ مرحله برای راهنمای خدمت مجاز است.');
          else guide.steps = parsedSteps;
        }
        const tips = readText(row, map, 'guideTips');
        if (tips !== null) guide.tips = splitGuideLines(tips).map((item) => item.slice(0, 400)).slice(0, 20);
        const warnings = readText(row, map, 'guideWarnings');
        if (warnings !== null) guide.warnings = splitGuideLines(warnings).map((item) => item.slice(0, 400)).slice(0, 10);
      }
    }
  }

  // List sections need grouped parsing so all rows of one slug become one list.
  const listSectionData = (section: 'form' | 'documents' | 'workflow' | 'faq') => {
    const sheets = parsedSheets.filter((p) => p.section === section);
    for (const parsed of sheets) {
      const sheet = workbook.getWorksheet(parsed.sheetName)!;
      const { map, headerRow } = parsed;
      const groups = new Map<string, { order: number; row: number; values: Record<string, string | null> }[]>();
      for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
        const row = sheet.getRow(r);
        if (row.cellCount === 0) continue;
        const slugRaw = String(readText(row, map, 'slug') ?? '').trim();
        const anyValue = [...map.values()].some((col) => {
          const raw = cellRaw(row.getCell(col));
          return raw !== null && raw !== undefined && String(raw).trim() !== '';
        });
        if (!slugRaw && !anyValue) continue;
        if (!slugRaw || !/^[a-z0-9][a-z0-9-]{0,119}$/.test(slugRaw)) continue;
        // A slug with only the slug cell filled = "clear this list".
        const values: Record<string, string | null> = {};
        const keys = map.keys();
        for (const key of keys) values[key] = readText(row, map, key);
        const orderRaw = readNum(row, map, section === 'form' ? 'fieldOrder' : section === 'documents' ? 'docOrder' : section === 'workflow' ? 'stepOrder' : 'faqOrder');
        const order = orderRaw !== null && Number.isFinite(orderRaw) ? orderRaw : r;
        groups.set(slugRaw, [...(groups.get(slugRaw) ?? []), { order, row: r, values }]);
      }
      for (const [slugRaw, items] of groups) {
        const entry = ensureService(slugRaw, items[0].row);
        const sorted = [...items].sort((a, b) => a.order - b.order || a.row - b.row);
        const onlySlugRows = sorted.filter((item) => Object.entries(item.values).every(([key, value]) => key === 'slug' || value === null));
        if (onlySlugRows.length === sorted.length) {
          if (section === 'form') entry.form = [];
          else if (section === 'documents') entry.documents = [];
          else if (section === 'workflow') entry.workflow = [];
          else entry.faq = [];
          continue;
        }
        if (section === 'form') {
          const fields: FormField[] = [];
          const seenKeys = new Set<string>();
          for (const item of sorted) {
            const v = item.values;
            if ((v.fieldKey ?? '') === null && (v.fieldLabel ?? '') === null) continue;
            const key = (v.fieldKey ?? `field_${fields.length + 1}`).trim();
            const label = (v.fieldLabel ?? '').trim();
            if (!/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/.test(key)) { pushError(item.row, slugRaw, `کلید فیلد «${key}» نامعتبر است (حرف انگلیسی شروع، فقط حروف/رقم/_، ۲ تا ۴۱ نویسه).`); continue; }
            if (seenKeys.has(key)) { pushError(item.row, slugRaw, `کلید فیلد «${key}» تکراری است.`); continue; }
            seenKeys.add(key);
            if (label.length < 2) { pushError(item.row, slugRaw, `عنوان فیلد «${key}» الزامی است.`); continue; }
            const typeRaw = (v.fieldType ?? '').trim();
            const type = ALLOWED_FIELD_TYPES.has(typeRaw.toLowerCase()) ? typeRaw.toLowerCase()
              : FIELD_TYPE_BY_LABEL.get(typeRaw) ?? '';
            if (!type) { pushError(item.row, slugRaw, `نوع فیلد «${typeRaw}» پشتیبانی نمی‌شود.`); continue; }
            const requiredRaw = v.fieldRequired ?? '';
            const required = requiredRaw ? TRUE_WORDS.has(requiredRaw.toLowerCase()) || requiredRaw === '۱' : false;
            if (requiredRaw && !required && !FALSE_WORDS.has(requiredRaw.toLowerCase()) && requiredRaw !== '۰') {
              pushError(item.row, slugRaw, 'ستون اجباری فقط «بله» یا «خیر» است.');
              continue;
            }
            const options = splitCellList(v.fieldOptions ?? '');
            if ((type === 'select' || type === 'radio') && !options.length) {
              pushError(item.row, slugRaw, `فیلد «${label}» از نوع انتخابی باید حداقل یک گزینه داشته باشد.`);
              continue;
            }
            const maxLengthRaw = v.fieldMaxLength ?? '';
            let maxLength: number | undefined;
            if (maxLengthRaw) {
              const parsedMax = Number(normalizeNumericText(maxLengthRaw));
              if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 500) {
                pushError(item.row, slugRaw, `حداکثر طول فیلد «${key}» باید بین ۱ و ۵۰۰ باشد.`);
                continue;
              }
              maxLength = parsedMax;
            }
            fields.push({
              key, label: label.slice(0, 120), type: type as FormField['type'], required,
              ...(options.length ? { options } : {}),
              ...(v.fieldPlaceholder ? { placeholder: v.fieldPlaceholder.slice(0, 120) } : {}),
              ...(v.fieldHelp ? { help: v.fieldHelp.slice(0, 300) } : {}),
              ...(maxLength ? { maxLength } : {}),
            });
          }
          entry.form = fields;
        } else if (section === 'documents') {
          const docs: ServiceDTO['documents'] = [];
          const seenKeys = new Set<string>();
          for (const item of sorted) {
            const v = item.values;
            if ((v.docTitle ?? '') === null && (v.docKey ?? '') === null) continue;
            const key = (v.docKey ?? `document_${docs.length + 1}`).trim();
            const title = (v.docTitle ?? '').trim();
            if (!/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/.test(key)) { pushError(item.row, slugRaw, `کلید مدرک «${key}» نامعتبر است.`); continue; }
            if (seenKeys.has(key)) { pushError(item.row, slugRaw, `کلید مدرک «${key}» تکراری است.`); continue; }
            seenKeys.add(key);
            if (title.length < 2) { pushError(item.row, slugRaw, `عنوان مدرک «${key}» الزامی است.`); continue; }
            const typeRaw = (v.docType ?? '').trim();
            let documentType: string | undefined;
            if (typeRaw) {
              const code = DOC_TYPE_LABELS.has(typeRaw) ? typeRaw : DOC_TYPE_BY_LABEL.get(typeRaw) ?? '';
              if (!code || code === 'other') { pushError(item.row, slugRaw, `نوع مدرک «${typeRaw}» معتبر نیست.`); continue; }
              documentType = code;
            }
            const requiredRaw = v.docRequired ?? '';
            const required = requiredRaw ? TRUE_WORDS.has(requiredRaw.toLowerCase()) : false;
            docs.push({
              key, title: title.slice(0, 200), required,
              ...(v.docNote ? { note: v.docNote.slice(0, 300) } : {}),
              ...(documentType ? { documentType } : {}),
            });
          }
          entry.documents = docs;
        } else if (section === 'workflow') {
          const steps: WorkflowStep[] = [];
          for (const item of sorted) {
            const v = item.values;
            if ((v.stepTitle ?? '') === null) continue;
            const title = (v.stepTitle ?? '').trim();
            if (title.length < 2) { pushError(item.row, slugRaw, 'عنوان مرحله الزامی است.'); continue; }
            const kindRaw = (v.stepKind ?? '').trim();
            let kind: WorkflowStep['kind'] = 'action';
            if (kindRaw) {
              const code = ALLOWED_WORKFLOW_KINDS.has(kindRaw.toLowerCase()) ? kindRaw.toLowerCase()
                : WORKFLOW_KIND_BY_LABEL.get(kindRaw) ?? '';
              if (!code) { pushError(item.row, slugRaw, `نوع مرحله «${kindRaw}» معتبر نیست.`); continue; }
              kind = code as WorkflowStep['kind'];
            }
            const reqDocRaw = v.stepRequiresDocument ?? '';
            const requiresDocument = reqDocRaw ? TRUE_WORDS.has(reqDocRaw.toLowerCase()) : false;
            steps.push({
              title: title.slice(0, 200), kind, requiresDocument,
              ...(v.stepDescription ? { description: v.stepDescription.slice(0, 1000) } : {}),
              ...(v.stepRole ? { role: v.stepRole.slice(0, 60) } : {}),
            });
          }
          entry.workflow = steps;
        } else {
          const faq: { question: string; answer: string }[] = [];
          for (const item of sorted) {
            const v = item.values;
            if ((v.faqQuestion ?? '') === null && (v.faqAnswer ?? '') === null) continue;
            const question = (v.faqQuestion ?? '').trim();
            const answer = (v.faqAnswer ?? '').trim();
            if (!question || !answer) { pushError(item.row, slugRaw, 'پرسش و پاسخ هر دو باید پر باشند.'); continue; }
            if (question.length > 300) { pushError(item.row, slugRaw, 'پرسش حداکثر ۳۰۰ کاراکتر است.'); continue; }
            if (answer.length > 2000) { pushError(item.row, slugRaw, 'پاسخ حداکثر ۲۰۰۰ کاراکتر است.'); continue; }
            faq.push({ question, answer });
          }
          if (faq.length > 20) { pushError(sorted[0].row, slugRaw, 'حداکثر ۲۰ پرسش متداول مجاز است.'); continue; }
          entry.faq = faq;
        }
      }
    }
  };
  listSectionData('form');
  listSectionData('documents');
  listSectionData('workflow');
  listSectionData('faq');

  // Creation rules: a new slug needs a base row with a title.
  for (const entry of updates.values()) {
    if (!entry.exists) {
      if (!entry.input.title || entry.input.title.trim().length < 3) {
        pushError(entry.firstRow, entry.slug, 'خدمت تازه‌ای با این اسلاگ شناخته نشد؛ برای ساخت خدمت جدید، برگهٔ «اطلاعات پایه» با عنوان معتبر لازم است.');
      }
    }
  }

  // Compare against current state and count changes / creates.
  const changes: RowChange[] = [];
  const creates: { slug: string; title: string }[] = [];
  let changedCount = 0;
  let matched = 0;
  let createdCount = 0;

  for (const entry of updates.values()) {
    const existing = existingBySlug.get(entry.slug);
    if (!existing) {
      if (entry.input.title) {
        createdCount += 1;
        creates.push({ slug: entry.slug, title: entry.input.title });
      }
      continue;
    }
    matched += 1;
    const merged: ServiceInput = { ...entry.input };
    if (entry.form) merged.form = entry.form;
    if (entry.documents) merged.documents = entry.documents;
    if (entry.workflow) merged.workflow = entry.workflow;
    if (entry.faq) {
      const currentSeo = (existing.seo ?? {}) as any;
      // FAQ is replaced while any other SEO edits from this file win.
      merged.seo = { ...normalizeServiceSeo({ ...currentSeo, ...(entry.input.seo as any ?? {}), faq: entry.faq }) };
    }
    if (entry.input.guide) {
      // Guide cells are patched over the current guide: an untouched column
      // keeps what the office already wrote.
      merged.guide = { ...(existing.guide as any ?? {}), ...(entry.input.guide as any) };
    }

    const fields = diffService(existing, merged);
    if (fields.length) changedCount += 1;
    changes.push({ row: entry.firstRow, slug: entry.slug, title: existing.title, fields });
  }

  const preview: FullImportPreview = {
    totalRows,
    matched,
    created: createdCount,
    changed: changedCount,
    unchanged: matched - changedCount,
    sections,
    errors,
    warnings,
    changes: changes.slice(0, MAX_CHANGES_LISTED),
    creates,
    truncatedChanges: changes.length > MAX_CHANGES_LISTED,
  };
  return { preview, updates };
}

const FIELD_LABELS: Record<string, string> = {
  title: 'عنوان', categoryId: 'دسته‌بندی', summary: 'خلاصه', description: 'توضیح', image: 'تصویر', icon: 'آیکون',
  tags: 'برچسب‌ها', sortOrder: 'ترتیب نمایش', baseFee: 'قیمت پایه', discountPercent: 'تخفیف',
  estimatedMinutes: 'مدت انجام', urgentEnabled: 'حالت فوری', urgentPercent: 'افزایش فوری',
  urgentMinutes: 'مدت فوری', urgentCapacity: 'ظرفیت فوری', coverage: 'پوشش', cityIds: 'شهرها',
  paymentMethods: 'روش پرداخت', contactNotice: 'اعلان تماس', hasExternalCosts: 'هزینهٔ سازمانی',
  externalCostsNote: 'توضیح هزینهٔ سازمانی', externalCostItems: 'اقلام هزینهٔ سازمانی',
  requiresManagerApproval: 'تأیید مدیر', requiresVerificationCode: 'درخواست کد تأیید حین انجام',
  isPublished: 'انتشار', acceptingRequests: 'پذیرش درخواست',
  needsReview: 'بازبینی', form: 'فیلدهای فرم', documents: 'مدارک لازم', workflow: 'گردش کار', seo: 'سئو', guide: 'راهنمای خدمت',
};

function summarize(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'بله' : 'خیر';
  if (Array.isArray(value)) return `${value.length} مورد`;
  if (typeof value === 'object') {
    const obj = value as any;
    if ('question' in obj) return String(obj.question).slice(0, 60);
    if ('title' in obj) return String(obj.title).slice(0, 60);
    return 'تغییر یافت';
  }
  return String(value).slice(0, 120);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Canonical forms so an untouched export is a true zero-diff.
 *
 * `updateService`/`createService` run the validators before writing (adding
 * `kind: 'action'`, `requiresDocument: false`, trimming SEO, …). A stored row
 * seeded by an older version may not carry those normalised shapes, so the
 * comparison applies the *same* normalisers to both sides.
 */
function canonicalForm(value: unknown): unknown {
  try { return validateFormSchema(Array.isArray(value) ? value : []); } catch { return value ?? []; }
}
function canonicalDocuments(value: unknown): unknown {
  try { return validateDocuments(Array.isArray(value) ? value : []); } catch { return value ?? []; }
}
function canonicalWorkflow(value: unknown): unknown {
  try { return validateWorkflow(Array.isArray(value) ? value : []); } catch { return value ?? []; }
}
function canonicalSeo(value: unknown): unknown {
  return normalizeServiceSeo(value ?? {});
}
function canonicalGuide(value: unknown): unknown {
  return normalizeServiceGuide(value ?? {});
}
function canonicalField(key: string, value: unknown): unknown {
  if (key === 'form') return canonicalForm(value);
  if (key === 'documents') return canonicalDocuments(value);
  if (key === 'workflow') return canonicalWorkflow(value);
  if (key === 'seo') return canonicalSeo(value);
  if (key === 'guide') return canonicalGuide(value);
  return value ?? null;
}

function diffService(existing: ServiceDTO, merged: ServiceInput): FieldChange[] {
  const fields: FieldChange[] = [];
  const add = (field: string, from: unknown, to: unknown) => {
    if (sameJson(canonicalField(field, from), canonicalField(field, to))) return;
    fields.push({ field, label: FIELD_LABELS[field] ?? field, from: summarize(from), to: summarize(to) });
  };
  for (const key of ['title', 'categoryId', 'summary', 'description', 'image', 'icon', 'tags', 'sortOrder',
    'baseFee', 'discountPercent', 'estimatedMinutes', 'urgentEnabled', 'urgentPercent', 'urgentMinutes', 'urgentCapacity',
    'coverage', 'cityIds', 'paymentMethods', 'contactNotice', 'hasExternalCosts', 'externalCostsNote', 'externalCostItems',
    'requiresManagerApproval', 'requiresVerificationCode', 'isPublished', 'acceptingRequests', 'needsReview', 'form', 'documents', 'workflow', 'seo', 'guide'] as const) {
    if ((merged as any)[key] === undefined) continue;
    add(key, (existing as any)[key], (merged as any)[key]);
  }
  return fields;
}

export async function previewFullServicesImport(buffer: Buffer): Promise<FullImportPreview> {
  const { preview } = await analyzeFull(buffer);
  return preview;
}

export interface FullApplyResult {
  applied: number;
  created: number;
  unchanged: number;
  backupId: string | null;
  changes: RowChange[];
  creates: { slug: string; title: string }[];
  truncatedChanges: boolean;
}

export async function applyFullServicesImport(buffer: Buffer, actor: { id: string; name: string; ip?: string }): Promise<FullApplyResult> {
  const { preview, updates } = await analyzeFull(buffer);
  if (preview.errors.length) {
    throw badRequest('برخی ردیف‌ها خطا دارند؛ هیچ تغییری اعمال نشد.');
  }

  // Filter to entries that actually change something (or create).
  const existingBySlug = new Map((await loadAllServices()).map((service) => [service.slug, service]));

  const toCreate: ParsedService[] = [];
  const toUpdate: { entry: ParsedService; existing: ServiceDTO; input: ServiceInput }[] = [];

  for (const entry of updates.values()) {
    const existing = existingBySlug.get(entry.slug);
    const input: ServiceInput = { ...entry.input };
    if (entry.form) input.form = entry.form;
    if (entry.documents) input.documents = entry.documents;
    if (entry.workflow) input.workflow = entry.workflow;
    if (entry.faq) {
      input.seo = normalizeServiceSeo({ ...(existing?.seo ?? {}), ...(entry.input.seo as any ?? {}), faq: entry.faq });
    }
    if (entry.input.guide && existing) {
      input.guide = { ...(existing.guide as any ?? {}), ...(entry.input.guide as any) };
    }
    if (!existing) {
      // The slug is the file's key; pass it explicitly so the created service
      // keeps the exact slug from the sheet (createService would otherwise
      // derive a slug from the Persian title).
      if (input.title) toCreate.push({ ...entry, input: { ...input, slug: entry.slug } });
      continue;
    }
    const fields = diffService(existing, input);
    if (fields.length) toUpdate.push({ entry, existing, input });
  }

  if (!toCreate.length && !toUpdate.length) {
    return { applied: 0, created: 0, unchanged: preview.matched, backupId: null, changes: [], creates: [], truncatedChanges: false };
  }

  const backup = await createBackup(actor, 'پشتیبان پیش از ورود اکسل کامل خدمات', { dbOnly: true });

  // Every write runs in a single transaction. The service repository helpers
  // open their own transaction; `tx` is re-entrant via the async-local scope,
  // so calling them inside this tx keeps the whole apply atomic.
  let applied = 0;
  let created = 0;
  await tx(async () => {
    for (const { existing, input } of toUpdate) {
      await updateService(existing.id, input, actor);
      applied += 1;
    }
    for (const entry of toCreate) {
      const input: ServiceInput = { ...entry.input };
      const service = await createService(input, actor);
      created += 1;
      await writeAudit({
        actorId: actor.id, actorName: actor.name, action: 'service.excel_create',
        entityType: 'service', entityId: service.id, after: { slug: service.slug, title: service.title }, ip: actor.ip,
      });
    }
  });

  for (const { existing, input } of toUpdate) {
    await writeAudit({
      actorId: actor.id, actorName: actor.name, action: 'service.excel_import',
      entityType: 'service', entityId: existing.id,
      before: { slug: existing.slug }, after: { fields: Object.keys(input) }, ip: actor.ip,
    });
  }

  const changes = preview.changes.filter((change) => toUpdate.some((u) => u.entry.slug === change.slug));
  return {
    applied,
    created,
    unchanged: preview.matched - toUpdate.length,
    backupId: backup.id,
    changes,
    creates: toCreate.map((entry) => ({ slug: entry.slug, title: entry.input.title ?? '' })),
    truncatedChanges: preview.truncatedChanges,
  };
}
