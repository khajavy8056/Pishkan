import ExcelJS from 'exceljs';
import { q, run, nowIso, tx } from '../../db/index.js';
import { badRequest } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { createBackup } from '../system/backup.js';

/**
 * اکسل قیمت و زمان خدمات
 *
 * A deliberately narrow round trip: the export carries **only** the pricing /
 * duration / urgent-mode parameters, and the import applies exactly those.
 * Form schema, documents, workflow, coverage, publication flags and every
 * other section are never read from or written to the spreadsheet.
 *
 * Round-trip contract:
 *  - The key is the service `slug` (column A). Slug → id is resolved in the
 *    database; the file itself never carries the id.
 *  - An empty editable cell means «بدون تغییر» for that field only.
 *  - All parsed edits are validated first. `mode=dry-run` reports them;
 *    `mode=apply` re-validates and, if any row is broken, aborts the whole
 *    apply atomically (nothing is written).
 */

const MAX_IMPORT_ROWS = 2000;
const MAX_CHANGES_LISTED = 500;

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** Persian/Arabic digits → ASCII, and strip thousands separators/spaces. */
function normalizeNumericText(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[\s٬،,_]/g, '')
    .trim();
}

/** Unwrap the shapes ExcelJS can produce for a cell the user may have edited. */
function cellRaw(cell: ExcelJS.Cell): unknown {
  const value = cell.value as any;
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('result' in value) return value.result ?? null;   // cached formula result
    if ('richText' in value) return (value.richText as Array<{ text: string }>).map((t) => t.text).join('');
    if ('text' in value) return String(value.text);        // hyperlink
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

const TRUE_WORDS = new Set(['بله', 'بلی', 'آره', 'yes', 'true', '1']);
const FALSE_WORDS = new Set(['خیر', 'نه', 'no', 'false', '0']);

function cellBoolean(cell: ExcelJS.Cell): boolean | null {
  const raw = cellRaw(cell);
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const text = normalizeNumericText(String(raw)).trim().toLowerCase();
  if (!text) return null;
  if (TRUE_WORDS.has(text)) return true;
  if (FALSE_WORDS.has(text)) return false;
  return undefined as unknown as boolean | null; // sentinel: caller distinguishes invalid
}

interface ServicePricingRow {
  id: string;
  slug: string;
  title: string;
  categoryTitle: string | null;
  status: string;
  baseFee: number;
  discountPercent: number;
  estimatedMinutes: number;
  urgentEnabled: boolean;
  urgentPercent: number;
  urgentMinutes: number;
  urgentCapacity: number;
}

function durationDays(minutes: number): number {
  return Math.max(1, Math.ceil(minutes / 1440));
}

const PRICING_SELECT = `
  SELECT s.id, s.slug, s.title, c.title AS category_title,
         s.is_published, s.archived_at,
         s.base_fee, s.discount_percent, s.estimated_minutes,
         s.urgent_enabled, s.urgent_percent, s.urgent_minutes, s.urgent_capacity
  FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
`;

function mapPricingRow(row: any): ServicePricingRow {
  const urgentMinutes = Number(row.urgent_minutes ?? Number(row.urgent_days ?? 1) * 1440);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    categoryTitle: row.category_title ?? null,
    status: row.archived_at ? 'آرشیو' : row.is_published ? 'منتشر' : 'پیش‌نویس',
    baseFee: Number(row.base_fee),
    discountPercent: Number(row.discount_percent),
    estimatedMinutes: Number(row.estimated_minutes ?? Number(row.estimated_days ?? 1) * 1440),
    urgentEnabled: Boolean(row.urgent_enabled),
    urgentPercent: Number(row.urgent_percent ?? 0),
    urgentMinutes,
    urgentCapacity: Number(row.urgent_capacity ?? 0),
  };
}

export async function loadPricingRows(): Promise<ServicePricingRow[]> {
  const rows = await q<any>(`${PRICING_SELECT} ORDER BY s.sort_order ASC, s.title ASC`);
  return rows.map(mapPricingRow);
}

/* --------------------------------- export --------------------------------- */

const EDITABLE_FILL = 'FFFDF3D7'; // soft amber = «این ستون را می‌توانید تغییر دهید»
const FIXED_FILL = 'FFF1F5F9';   // light slate = read-only context
const HEADER_FILL = 'FF1E293B';
const TITLE_FILL = 'FF0F172A';

export const PRICING_SHEET = 'خدمات';
export const HELP_SHEET = 'راهنما';

// Column positions (1-based). Kept identical between export and import.
const COL = { slug: 1, title: 2, category: 3, baseFee: 4, discountPercent: 5, finalFee: 6, estimatedMinutes: 7, urgentEnabled: 8, urgentPercent: 9, urgentMinutes: 10, urgentCapacity: 11, status: 12 } as const;
const HEADER_ROW = 3;
const FIRST_DATA_ROW = 4;

export async function buildServicesWorkbook(): Promise<Buffer> {
  const services = await loadPricingRows();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'pishkan';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(PRICING_SHEET, {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: HEADER_ROW, activeCell: 'D4' }],
  });
  sheet.columns = [
    { width: 26 }, { width: 34 }, { width: 20 }, { width: 18 }, { width: 12 },
    { width: 18 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 14 }, { width: 12 },
  ];

  sheet.mergeCells(1, 1, 1, COL.status);
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = 'قیمت و زمان انجام خدمت‌ها — خروجی پیکان';
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' }, name: 'Tahoma' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TITLE_FILL } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 30;

  sheet.mergeCells(2, 1, 2, COL.status);
  const noteCell = sheet.getCell(2, 1);
  noteCell.value = 'فقط ستون‌های زرد قابل ویرایش‌اند. اسلاگ (شناسه) و عنوان تغییر نمی‌کنند. سلول خالی یعنی «بدون تغییر».   تاریخ خروجی: ' + new Date().toISOString().slice(0, 10);
  noteCell.font = { size: 9, color: { argb: 'FF475569' }, name: 'Tahoma' };
  noteCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  sheet.getRow(2).height = 24;

  const headers: Array<{ col: number; label: string; key: string; editable: boolean }> = [
    { col: COL.slug, label: 'اسلاگ', key: 'slug', editable: false },
    { col: COL.title, label: 'عنوان خدمت', key: 'title', editable: false },
    { col: COL.category, label: 'دسته', key: 'category', editable: false },
    { col: COL.baseFee, label: 'قیمت پایه (ریال)', key: 'baseFee', editable: true },
    { col: COL.discountPercent, label: 'تخفیف (٪)', key: 'discountPercent', editable: true },
    { col: COL.finalFee, label: 'مبلغ نهایی (خودکار)', key: 'finalFee', editable: false },
    { col: COL.estimatedMinutes, label: 'مدت انجام (دقیقه)', key: 'estimatedMinutes', editable: true },
    { col: COL.urgentEnabled, label: 'حالت فوری فعال است؟', key: 'urgentEnabled', editable: true },
    { col: COL.urgentPercent, label: 'افزایش فوری (٪)', key: 'urgentPercent', editable: true },
    { col: COL.urgentMinutes, label: 'مدت فوری (دقیقه)', key: 'urgentMinutes', editable: true },
    { col: COL.urgentCapacity, label: 'ظرفیت فوری (تعداد)', key: 'urgentCapacity', editable: true },
    { col: COL.status, label: 'وضعیت', key: 'status', editable: false },
  ];
  for (const header of headers) {
    const cell = sheet.getCell(HEADER_ROW, header.col);
    cell.value = header.label;
    cell.note = header.key;
    cell.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' }, name: 'Tahoma' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.protection = { locked: true };
  }
  sheet.getRow(HEADER_ROW).height = 34;

  let rowIndex = FIRST_DATA_ROW;
  for (const service of services) {
    const row = sheet.getRow(rowIndex);
    row.getCell(COL.slug).value = service.slug;
    row.getCell(COL.title).value = service.title;
    row.getCell(COL.category).value = service.categoryTitle ?? 'بدون دسته';
    row.getCell(COL.baseFee).value = service.baseFee;
    row.getCell(COL.baseFee).numFmt = '#,##0';
    row.getCell(COL.discountPercent).value = service.discountPercent;
    row.getCell(COL.finalFee).value = { formula: `MAX(0,ROUND(D${rowIndex}*(1-E${rowIndex}/100),0))`, result: Math.max(0, Math.round(service.baseFee * (1 - service.discountPercent / 100))) };
    row.getCell(COL.finalFee).numFmt = '#,##0';
    row.getCell(COL.estimatedMinutes).value = service.estimatedMinutes;
    row.getCell(COL.urgentEnabled).value = service.urgentEnabled ? 'بله' : 'خیر';
    row.getCell(COL.urgentEnabled).alignment = { horizontal: 'center' };
    row.getCell(COL.urgentPercent).value = service.urgentPercent;
    row.getCell(COL.urgentMinutes).value = service.urgentMinutes;
    row.getCell(COL.urgentCapacity).value = service.urgentCapacity;
    row.getCell(COL.status).value = service.status;

    for (const header of headers) {
      const cell = row.getCell(header.col);
      cell.font = { size: 10, name: 'Tahoma', bold: header.editable };
      cell.fill = {
        type: 'pattern', pattern: 'solid',
        fgColor: { argb: header.editable ? EDITABLE_FILL : FIXED_FILL },
      };
      cell.protection = { locked: !header.editable };
      if (header.editable) cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    rowIndex += 1;
  }

  const lastRow = Math.max(FIRST_DATA_ROW, rowIndex - 1);
  sheet.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: lastRow, column: COL.status } };
  (sheet as any).dataValidations.add(`H${FIRST_DATA_ROW}:H${lastRow}`, {
    type: 'list', allowBlank: true, formulae: ['"بله,خیر"'],
    showErrorMessage: true, errorTitle: 'حالت فوری', error: 'فقط «بله» یا «خیر» وارد کنید.',
  });
  (sheet as any).dataValidations.add(`E${FIRST_DATA_ROW}:E${lastRow}`, {
    type: 'decimal', operator: 'between', allowBlank: true, formulae: ['0', '100'],
    showErrorMessage: true, errorTitle: 'تخفیف', error: 'تخفیف باید بین ۰ و ۱۰۰ باشد.',
  });
  (sheet as any).dataValidations.add(`I${FIRST_DATA_ROW}:I${lastRow}`, {
    type: 'decimal', operator: 'between', allowBlank: true, formulae: ['0', '100'],
    showErrorMessage: true, errorTitle: 'افزایش فوری', error: 'درصد افزایش فوری باید بین ۰ و ۱۰۰ باشد.',
  });
  // Sheet protection keeps the identity columns safe; editable cells stay editable.
  await sheet.protect('', { selectLockedCells: true, selectUnlockedCells: true, formatCells: false, formatColumns: false, formatRows: false });

  const help = workbook.addWorksheet(HELP_SHEET, { views: [{ rightToLeft: true }] });
  help.columns = [{ width: 120 }];
  const lines: Array<{ text: string; bold?: boolean }> = [
    { text: 'راهنمای ورود اطلاعات از اکسل', bold: true },
    { text: '۱) فایل «خدمات.xlsx» را همین‌جا ویرایش کنید؛ فقط ستون‌های زرد شامل قیمت پایه، تخفیف، مدت انجام و تنظیمات فوری را تغییر دهید.' },
    { text: '۲) ستون «اسلاگ» کلید شناسایی خدمت است؛ آن را تغییر ندهید. اگر اسلاگی در فایل باشد که در کاتالوگ نیست، آن ردیف خطا می‌گیرد و هیچ تغییری اعمال نمی‌شود.' },
    { text: '۳) سلول خالی یعنی «بدون تغییر» همان مقدار در پایگاه داده. برای صفر کردن یک عدد، مقدار ۰ را بنویسید (نه خالی).' },
    { text: '۴) قیمت پایه به ریال و به صورت عدد صحیح است. تخفیف و افزایش فوری درصد هستند و باید بین ۰ و ۱۰۰ باشند.' },
    { text: '۵) مدت انجام و مدت فوری به دقیقه هستند؛ ۱۴۴۰ دقیقه = یک روز. وضعیت فوری را با «بله» یا «خیر» پر کنید (می‌توانید از ۱/۰ هم استفاده کنید).' },
    { text: '۶) مبلغ نهایی ستون محاسباتی است و از فرمول ساخته می‌شود؛ مقدار آن خوانده نمی‌شود و فقط برای نمایش است.' },
    { text: '۷) عددها با ارقام فارسی هم پذیرفته می‌شوند و جداکننده هزارگان نادیده گرفته می‌شود.' },
    { text: '۸) مسیر اعمال: آپلود → گزارش «پیش‌نمایش» (dry-run) → در صورت نبود خطا، تأیید → اعمال کامل و یک‌جای تغییرات.' },
    { text: '۹) اگر حتی یک ردیف خطا داشته باشد، کل ورود لغو می‌شود و هیچ خدمتی تغییر نمی‌کند.' },
    { text: '۱۰) پیش از اعمال، به صورت خودکار یک نسخه پشتیبان فقط‌دیتابیس از آخرین وضعیت «پیکان» ساخته می‌شود.' },
    { text: '۱۱) فرم‌ها، مدارک، گردش کار، دسته‌بندی، وضعیت انتشار و سایر بخش‌های خدمت از این فایل تغییر نمی‌کنند.' },
  ];
  lines.forEach((line, index) => {
    const cell = help.getCell(index + 1, 1);
    cell.value = line.text;
    cell.alignment = { wrapText: true, vertical: 'middle' };
    cell.font = line.bold ? { bold: true, size: 13, name: 'Tahoma' } : { size: 10, name: 'Tahoma' };
    help.getRow(index + 1).height = line.bold ? 26 : 30;
  });

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

/* --------------------------------- import --------------------------------- */

interface ParsedRow {
  row: number;
  slug: string;
  values: Partial<Pick<ServicePricingRow, 'baseFee' | 'discountPercent' | 'estimatedMinutes' | 'urgentEnabled' | 'urgentPercent' | 'urgentMinutes' | 'urgentCapacity'>>;
}

export interface FieldChange { field: string; label: string; from: unknown; to: unknown }
export interface RowChange { row: number; slug: string; title: string; fields: FieldChange[] }
export interface ImportError { row: number; slug: string | null; message: string }
export interface ImportWarning { row: number; slug: string; message: string }

export interface ImportPreview {
  totalRows: number;
  matched: number;
  changed: number;
  unchanged: number;
  errors: ImportError[];
  warnings: ImportWarning[];
  changes: RowChange[];
  truncatedChanges: boolean;
}

const MAX_DURATION_MINUTES = 5_256_000; // ten years, same bound as the service editor
const MAX_MONEY = 10_000_000_000;

const FIELD_LABELS: Record<string, string> = {
  baseFee: 'قیمت پایه',
  discountPercent: 'تخفیف',
  estimatedMinutes: 'مدت انجام (دقیقه)',
  urgentEnabled: 'حالت فوری',
  urgentPercent: 'افزایش فوری (٪)',
  urgentMinutes: 'مدت فوری (دقیقه)',
  urgentCapacity: 'ظرفیت فوری',
};

async function findHeaderRow(sheet: ExcelJS.Worksheet): Promise<number> {
  const limit = Math.min(sheet.rowCount, 12);
  for (let r = 1; r <= limit; r += 1) {
    if (cellText(sheet.getRow(r).getCell(COL.slug)).startsWith('اسلاگ')) return r;
  }
  throw badRequest('ستون «اسلاگ» پیدا نشد. فایل باید همان فایل خروجی «قیمت و زمان خدمات» باشد.');
}

async function analyze(buffer: Buffer): Promise<{ preview: ImportPreview; rows: ParsedRow[] }> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as any);
  } catch {
    throw badRequest('فایل خوانده نشد. فقط فایل .xlsx ساخته‌شده توسط خود خروجی «پیکان» پذیرفته می‌شود.');
  }
  const sheet = workbook.getWorksheet(PRICING_SHEET) ?? workbook.worksheets[0];
  if (!sheet) throw badRequest('برگه «خدمات» در فایل پیدا نشد.');
  const headerRow = await findHeaderRow(sheet);

  const current = await loadPricingRows();
  const currentBySlug = new Map(current.map((row) => [row.slug, row]));

  const errors: ImportError[] = [];
  const warnings: ImportWarning[] = [];
  const changes: RowChange[] = [];
  const parsedRows: ParsedRow[] = [];
  let totalRows = 0;
  let matched = 0;
  let changedCount = 0;

  const pushError = (row: number, slug: string | null, message: string) => errors.push({ row, slug, message });

  for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const slugRaw = cellText(row.getCell(COL.slug));
    const anyEditable = [COL.baseFee, COL.discountPercent, COL.estimatedMinutes, COL.urgentEnabled, COL.urgentPercent, COL.urgentMinutes, COL.urgentCapacity]
      .some((col) => cellRaw(row.getCell(col)) !== null && cellText(row.getCell(col)) !== '');
    if (!slugRaw && !anyEditable) continue; // fully empty line, not a row
    totalRows += 1;
    if (totalRows > MAX_IMPORT_ROWS) {
      throw badRequest(`حداکثر ${MAX_IMPORT_ROWS} ردیف در هر ورود مجاز است.`);
    }

    const slug = slugRaw.trim();
    if (!slug) { pushError(r, null, 'ستون اسلاگ خالی است.'); continue; }
    if (!/^[a-z0-9][a-z0-9-]{0,119}$/.test(slug)) { pushError(r, slug, 'فرمت اسلاگ نامعتبر است.'); continue; }

    const service = currentBySlug.get(slug);
    if (!service) { pushError(r, slug, 'این اسلاگ در کاتالوگ خدمت وجود ندارد.'); continue; }
    matched += 1;

    const values: ParsedRow['values'] = {};
    const fieldError = (message: string) => pushError(r, slug, message);

    const baseFee = cellNumber(row.getCell(COL.baseFee));
    if (baseFee !== null) {
      if (Number.isNaN(baseFee) || !Number.isInteger(baseFee) || baseFee < 0 || baseFee > MAX_MONEY) {
        fieldError(`قیمت پایه نامعتبر است؛ عدد صحیح بین ۰ و ${MAX_MONEY.toLocaleString('en-US')} ریال وارد کنید.`);
      } else values.baseFee = baseFee;
    }

    const discount = cellNumber(row.getCell(COL.discountPercent));
    if (discount !== null) {
      if (Number.isNaN(discount) || discount < 0 || discount > 100) {
        fieldError('تخفیف نامعتبر است؛ عدد بین ۰ و ۱۰۰ وارد کنید.');
      } else values.discountPercent = discount;
    }

    const minutes = cellNumber(row.getCell(COL.estimatedMinutes));
    if (minutes !== null) {
      if (Number.isNaN(minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_DURATION_MINUTES) {
        fieldError('مدت انجام نامعتبر است؛ عدد صحیح دقیقه بین ۱ و ده سال وارد کنید.');
      } else values.estimatedMinutes = minutes;
    }

    const urgentRaw = cellRaw(row.getCell(COL.urgentEnabled));
    if (urgentRaw !== null && cellText(row.getCell(COL.urgentEnabled)) !== '') {
      const bool = cellBoolean(row.getCell(COL.urgentEnabled));
      if (bool === undefined) fieldError('حالت فوری فقط با «بله» یا «خیر» پر می‌شود.');
      else if (bool !== null) values.urgentEnabled = bool;
    }

    const urgentPercent = cellNumber(row.getCell(COL.urgentPercent));
    if (urgentPercent !== null) {
      if (Number.isNaN(urgentPercent) || urgentPercent < 0 || urgentPercent > 100) {
        fieldError('افزایش فوری نامعتبر است؛ عدد بین ۰ و ۱۰۰ وارد کنید.');
      } else values.urgentPercent = urgentPercent;
    }

    const urgentMinutes = cellNumber(row.getCell(COL.urgentMinutes));
    if (urgentMinutes !== null) {
      if (Number.isNaN(urgentMinutes) || !Number.isInteger(urgentMinutes) || urgentMinutes < 1 || urgentMinutes > MAX_DURATION_MINUTES) {
        fieldError('مدت فوری نامعتبر است؛ عدد صحیح دقیقه بین ۱ و ده سال وارد کنید.');
      } else values.urgentMinutes = urgentMinutes;
    }

    const urgentCapacity = cellNumber(row.getCell(COL.urgentCapacity));
    if (urgentCapacity !== null) {
      if (Number.isNaN(urgentCapacity) || !Number.isInteger(urgentCapacity) || urgentCapacity < 0 || urgentCapacity > 100_000) {
        fieldError('ظرفیت فوری نامعتبر است؛ عدد صحیح بین ۰ و ۱۰۰٬۰۰۰ وارد کنید.');
      } else values.urgentCapacity = urgentCapacity;
    }

    // Cross-field sanity (non-blocking): فوری should not last longer than normal delivery.
    const effectiveEstimated = values.estimatedMinutes ?? service.estimatedMinutes;
    const effectiveUrgent = values.urgentMinutes ?? service.urgentMinutes;
    if (effectiveUrgent > effectiveEstimated) {
      warnings.push({ row: r, slug, message: 'مدت فوری از مدت انجام عادی بیشتر است؛ این مقدار احتمالاً اشتباه است.' });
    }
    if ((values.urgentEnabled ?? service.urgentEnabled) && (values.urgentCapacity ?? service.urgentCapacity) === 0) {
      warnings.push({ row: r, slug, message: 'حالت فوری فعال است ولی ظرفیت فوری صفر است.' });
    }

    const fields: FieldChange[] = [];
    const compare = (field: keyof ParsedRow['values'], from: unknown, to: unknown) => {
      if (to === undefined) return;
      if (typeof to === 'number' && typeof from === 'number') {
        if (from === to) return;
      } else if (Boolean(from) === Boolean(to) || from === to) return;
      fields.push({ field, label: FIELD_LABELS[field] ?? field, from, to });
    };
    compare('baseFee', service.baseFee, values.baseFee);
    compare('discountPercent', service.discountPercent, values.discountPercent);
    compare('estimatedMinutes', service.estimatedMinutes, values.estimatedMinutes);
    if (values.urgentEnabled !== undefined && values.urgentEnabled !== service.urgentEnabled) {
      fields.push({ field: 'urgentEnabled', label: FIELD_LABELS.urgentEnabled,
        from: service.urgentEnabled ? 'بله' : 'خیر', to: values.urgentEnabled ? 'بله' : 'خیر' });
    }
    compare('urgentPercent', service.urgentPercent, values.urgentPercent);
    compare('urgentMinutes', service.urgentMinutes, values.urgentMinutes);
    compare('urgentCapacity', service.urgentCapacity, values.urgentCapacity);

    if (fields.length) changedCount += 1;
    changes.push({ row: r, slug, title: service.title, fields });
    parsedRows.push({ row: r, slug, values });
  }

  const changedRows = changes.filter((c) => c.fields.length > 0);
  const preview: ImportPreview = {
    totalRows,
    matched,
    changed: changedCount,
    unchanged: matched - changedCount,
    errors,
    warnings,
    changes: changedRows.slice(0, MAX_CHANGES_LISTED),
    truncatedChanges: changedRows.length > MAX_CHANGES_LISTED,
  };
  return { preview, rows: parsedRows };
}

export async function previewServicesImport(buffer: Buffer): Promise<ImportPreview> {
  const { preview } = await analyze(buffer);
  return preview;
}

export interface ApplyResult {
  applied: number;
  unchanged: number;
  backupId: string | null;
  changes: RowChange[];
  truncatedChanges: boolean;
}

export async function applyServicesImport(buffer: Buffer, actor: { id: string; name: string; ip?: string }): Promise<ApplyResult> {
  const { preview, rows } = await analyze(buffer);
  if (preview.errors.length) {
    throw badRequest('برخی ردیف‌ها خطا دارند؛ هیچ تغییری اعمال نشد.');
  }
  const changedRows = rows.filter((row) => Object.keys(row.values).length > 0);
  // Rows whose values exist but equal the current state are silently unchanged;
  // `analyze` already counted them. Apply only real diffs.
  const current = await loadPricingRows();
  const currentBySlug = new Map(current.map((row) => [row.slug, row]));
  const effective = changedRows
    .map((row) => ({ ...row, service: currentBySlug.get(row.slug)! }))
    .map((row) => {
      const merged = { ...row.service, ...row.values };
      const differs = (['baseFee', 'discountPercent', 'estimatedMinutes', 'urgentEnabled', 'urgentPercent', 'urgentMinutes', 'urgentCapacity'] as const)
        .some((field) => merged[field] !== row.service[field]);
      return { ...row, merged, differs };
    })
    .filter((row) => row.differs);

  if (!effective.length) {
    return { applied: 0, unchanged: preview.matched, backupId: null, changes: [], truncatedChanges: false };
  }

  // Safety net: a database-only snapshot is taken before the mass update,
  // outside the transaction, so a failure here aborts the import entirely.
  const backup = await createBackup(actor, 'پشتیبان پیش از ورود اکسل قیمت و زمان', { dbOnly: true });

  const ts = nowIso();
  await tx(async () => {
    for (const entry of effective) {
      const { service, merged } = entry;
      const urgentMinutes = merged.urgentMinutes;
      await run(
        `UPDATE services SET
           base_fee = ?, discount_percent = ?,
           estimated_days = ?, estimated_minutes = ?,
           urgent_enabled = ?, urgent_percent = ?, urgent_days = ?, urgent_minutes = ?, urgent_capacity = ?,
           updated_at = ?
         WHERE id = ?`,
        [
          merged.baseFee, Math.min(100, Math.max(0, merged.discountPercent)),
          durationDays(merged.estimatedMinutes), merged.estimatedMinutes,
          merged.urgentEnabled ? 1 : 0, Math.min(100, Math.max(0, merged.urgentPercent)), durationDays(urgentMinutes), urgentMinutes, merged.urgentCapacity,
          ts, service.id,
        ],
      );
    }
  });

  for (const entry of effective) {
    const { service, values } = entry;
    const before: Record<string, unknown> = {};
    for (const field of Object.keys(values)) before[field] = (service as any)[field];
    await writeAudit({
      actorId: actor.id, actorName: actor.name, action: 'service.pricing_import',
      entityType: 'service', entityId: service.id, before,
      after: values as Record<string, unknown>, ip: actor.ip,
    });
  }

  const allChanges = preview.changes;
  return {
    applied: effective.length,
    unchanged: preview.matched - effective.length,
    backupId: backup.id,
    changes: allChanges,
    truncatedChanges: preview.truncatedChanges,
  };
}
