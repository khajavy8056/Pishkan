import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { adminSession, app, customerSession } from './helpers.js';
import { buildFullServicesWorkbook, SECTION_META } from '../src/modules/catalog/service-excel.js';
import { one, q } from '../src/db/index.js';

/**
 * اکسل کامل خدمات — خروجی و ورودی همهٔ بخش‌های یک خدمت
 *
 * Covers the full round trip the admin panel uses: section selection on export,
 * header-based auto-detection on import, updates of every section, and creating
 * a brand-new service with all parameters from the same file.
 */

let server: Awaited<ReturnType<typeof app>>;
let admin: { cookie: string[] };
let customer: { cookie: string[] };
let testServiceId: string;
let testSlug: string;

interface SheetPack { sheet: ExcelJS.Worksheet; rowBySlug: Map<string, number>; col: (key: string) => number }

/** Resolve a column by the stable header key stored in row 3's cell note. */
function columnIndex(sheet: ExcelJS.Worksheet, key: string): number {
  const header = sheet.getRow(3);
  for (let c = 1; c <= header.cellCount; c += 1) {
    if (String(header.getCell(c).note ?? '') === key) return c;
  }
  throw new Error(`column ${key} not found in ${sheet.name}`);
}

async function editWorkbook(
  sections: string[] | undefined,
  mutate: (sheets: Record<string, SheetPack>, workbook: ExcelJS.Workbook) => void,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const buffer = await buildFullServicesWorkbook(sections as any);
  await workbook.xlsx.load(buffer as any);
  const sheets: Record<string, SheetPack> = {};
  const sectionBySheet = new Map(Object.entries(SECTION_META).map(([key, meta]) => [meta.sheet, key]));
  for (const sheet of workbook.worksheets) {
    const key = sectionBySheet.get(sheet.name);
    if (!key) continue;
    const rowBySlug = new Map<string, number>();
    for (let r = 4; r <= sheet.rowCount; r += 1) {
      const slug = String(sheet.getRow(r).getCell(1).value ?? '').trim();
      if (slug && !rowBySlug.has(slug)) rowBySlug.set(slug, r);
    }
    sheets[key] = { sheet, rowBySlug, col: (columnKey: string) => columnIndex(sheet, columnKey) };
  }
  mutate(sheets, workbook);
  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  customer = await customerSession();
  testSlug = `full-excel-${Date.now().toString(36)}`;
  const created = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
    title: 'خدمت آزمون اکسل کامل',
    slug: testSlug,
    summary: 'خلاصهٔ اولیه',
    description: 'توضیح اولیه',
    baseFee: 3_000_000,
    discountPercent: 5,
    estimatedMinutes: 180,
    paymentMethods: ['online'],
    tags: ['آزمون'],
    form: [
      { key: 'full_name', label: 'نام و نام خانوادگی', type: 'text', required: true },
      { key: 'delivery_type', label: 'نوع تحویل', type: 'select', required: true, options: ['حضوری', 'الکترونیکی'] },
    ],
    documents: [{ key: 'national_card', title: 'تصویر کارت ملی', required: true, documentType: 'national_card' }],
    workflow: [{ title: 'بررسی مدارک', kind: 'action' }, { title: 'تحویل', kind: 'delivery' }],
  });
  expect(created.status).toBe(201);
  testServiceId = created.body.data.id as string;
});

afterAll(async () => {
  await request(server).delete(`/api/catalog/services/${testServiceId}`).set('Cookie', admin.cookie);
});

describe('services full excel', () => {
  it('serves the section catalogue and section-filtered exports to editors only', async () => {
    const forbidden = await request(server).get('/api/catalog/admin/services/full-export').set('Cookie', customer.cookie);
    expect([401, 403]).toContain(forbidden.status);

    const sections = await request(server).get('/api/catalog/admin/services/full-export/sections').set('Cookie', admin.cookie).expect(200);
    expect(sections.body.data.map((item: any) => item.key)).toEqual(['base', 'pricing', 'policy', 'form', 'documents', 'workflow', 'seo', 'faq', 'guide']);

    const res = await request(server).get('/api/catalog/admin/services/full-export?sections=base,pricing')
      .set('Cookie', admin.cookie).buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (chunk: Buffer) => chunks.push(chunk));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as any);
    const names = workbook.worksheets.map((sheet) => sheet.name);
    expect(names).toContain(SECTION_META.base.sheet);
    expect(names).toContain(SECTION_META.pricing.sheet);
    expect(names).not.toContain(SECTION_META.form.sheet);
    expect(names).not.toContain(SECTION_META.seo.sheet);
  });

  it('reports a clean dry-run for an untouched full export and applies nothing', async () => {
    const file = await buildFullServicesWorkbook();
    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', file, 'services-full.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    expect(dry.body.data.changed).toBe(0);
    expect(dry.body.data.created).toBe(0);
    expect(dry.body.data.sections).toEqual(['base', 'pricing', 'policy', 'form', 'documents', 'workflow', 'seo', 'faq', 'guide']);
  });

  it('auto-detects sections from column headers even without the marker or note keys', async () => {
    // Build a plain sheet whose headers are only Persian labels (no [section] marker, no notes).
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('برگهٔ دلخواه');
    sheet.getRow(1).values = ['اسلاگ', 'عنوان خدمت', 'قیمت پایه (ریال)', 'تخفیف (٪)', 'مدت انجام (دقیقه)'];
    sheet.getRow(2).values = [testSlug, 'هر چه', 6_500_000, 10, 160];
    const out = await workbook.xlsx.writeBuffer();

    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', Buffer.from(out), 'hand-made.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    expect(dry.body.data.sections).toContain('pricing');
    const change = dry.body.data.changes.find((c: any) => c.slug === testSlug);
    expect(change.fields.map((f: any) => f.field).sort()).toEqual(['baseFee', 'discountPercent', 'estimatedMinutes'].sort());

    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', Buffer.from(out), 'hand-made.xlsx');
    expect(applied.status).toBe(200);
    const row = await one<any>('SELECT base_fee, discount_percent, estimated_minutes FROM services WHERE id = ?', [testServiceId]);
    expect(Number(row.base_fee)).toBe(6_500_000);
    expect(Number(row.discount_percent)).toBe(10);
    expect(Number(row.estimated_minutes)).toBe(160);
  });

  it('round-trips base, pricing, policy, form, documents, workflow, seo, faq and guide', async () => {
    const file = await editWorkbook(undefined, ({ base, pricing, policy, form, documents, workflow, seo, faq, guide }) => {
      // base
      const baseRow = base.rowBySlug.get(testSlug)!;
      base.sheet.getCell(baseRow, base.col('summary')).value = 'خلاصهٔ ویرایش‌شده';
      base.sheet.getCell(baseRow, base.col('tags')).value = 'برچسب‌یک، برچسب‌دو';
      base.sheet.getCell(baseRow, base.col('sortOrder')).value = 77;
      // pricing
      const pricingRow = pricing.rowBySlug.get(testSlug)!;
      pricing.sheet.getCell(pricingRow, pricing.col('baseFee')).value = 4_200_000;
      pricing.sheet.getCell(pricingRow, pricing.col('urgentEnabled')).value = 'بله';
      pricing.sheet.getCell(pricingRow, pricing.col('urgentPercent')).value = 30;
      pricing.sheet.getCell(pricingRow, pricing.col('urgentMinutes')).value = 25;
      pricing.sheet.getCell(pricingRow, pricing.col('urgentCapacity')).value = 5;
      // policy
      const policyRow = policy.rowBySlug.get(testSlug)!;
      policy.sheet.getCell(policyRow, policy.col('coverage')).value = 'فقط شهرهای انتخابی';
      policy.sheet.getCell(policyRow, policy.col('cityIds')).value = 'tehran, mashhad';
      policy.sheet.getCell(policyRow, policy.col('paymentMethods')).value = 'online, wallet';
      policy.sheet.getCell(policyRow, policy.col('contactNotice')).value = 'لطفاً اصل مدارک را همراه داشته باشید.';
      policy.sheet.getCell(policyRow, policy.col('hasExternalCosts')).value = 'بله';
      policy.sheet.getCell(policyRow, policy.col('externalCostsNote')).value = 'هزینهٔ دفترچه';
      policy.sheet.getCell(policyRow, policy.col('externalCostItems')).value = 'دفترچه=150000 | عوارض=50000';
      policy.sheet.getCell(policyRow, policy.col('requiresManagerApproval')).value = 'بله';
      policy.sheet.getCell(policyRow, policy.col('requiresVerificationCode')).value = 'بله';
      policy.sheet.getCell(policyRow, policy.col('needsReview')).value = 'خیر';
      // form — keep only the first row of this slug and turn it into one date field
      const formRows: number[] = [];
      for (let r = 4; r <= form.sheet.rowCount; r += 1) {
        if (String(form.sheet.getRow(r).getCell(1).value ?? '').trim() === testSlug) formRows.push(r);
      }
      const formRow = formRows[0];
      form.sheet.getCell(formRow, form.col('fieldKey')).value = 'birth_date';
      form.sheet.getCell(formRow, form.col('fieldLabel')).value = 'تاریخ تولد';
      form.sheet.getCell(formRow, form.col('fieldType')).value = 'تاریخ';
      form.sheet.getCell(formRow, form.col('fieldRequired')).value = 'بله';
      for (const r of formRows.slice(1).reverse()) form.sheet.spliceRows(r, 1);
      // documents — one doc
      const docRows: number[] = [];
      for (let r = 4; r <= documents.sheet.rowCount; r += 1) {
        if (String(documents.sheet.getRow(r).getCell(1).value ?? '').trim() === testSlug) docRows.push(r);
      }
      const docRow = docRows[0];
      documents.sheet.getCell(docRow, documents.col('docKey')).value = 'photo';
      documents.sheet.getCell(docRow, documents.col('docTitle')).value = 'عکس پرسنلی';
      documents.sheet.getCell(docRow, documents.col('docRequired')).value = 'بله';
      documents.sheet.getCell(docRow, documents.col('docType')).value = 'عکس پرسنلی';
      for (const r of docRows.slice(1).reverse()) documents.sheet.spliceRows(r, 1);
      // workflow — one step of another kind
      const stepRows: number[] = [];
      for (let r = 4; r <= workflow.sheet.rowCount; r += 1) {
        if (String(workflow.sheet.getRow(r).getCell(1).value ?? '').trim() === testSlug) stepRows.push(r);
      }
      const stepRow = stepRows[0];
      workflow.sheet.getCell(stepRow, workflow.col('stepTitle')).value = 'ارسال به سازمان';
      workflow.sheet.getCell(stepRow, workflow.col('stepKind')).value = 'انتظار از سازمان';
      workflow.sheet.getCell(stepRow, workflow.col('stepRole')).value = 'کارشناس ارشد';
      workflow.sheet.getCell(stepRow, workflow.col('stepRequiresDocument')).value = 'بله';
      for (const r of stepRows.slice(1).reverse()) workflow.sheet.spliceRows(r, 1);
      // seo
      const seoRow = seo.rowBySlug.get(testSlug)!;
      seo.sheet.getCell(seoRow, seo.col('seoMetaTitle')).value = 'عنوان متای آزمون';
      seo.sheet.getCell(seoRow, seo.col('seoMetaDescription')).value = 'توضیح متای آزمون';
      seo.sheet.getCell(seoRow, seo.col('seoKeywords')).value = 'کلید یک، کلید دو';
      seo.sheet.getCell(seoRow, seo.col('seoRobotsIndex')).value = 'خیر';
      seo.sheet.getCell(seoRow, seo.col('seoAiSummary')).value = 'خلاصهٔ آزمون برای هوش مصنوعی';
      // faq — add one row (existing export has a placeholder row with only the slug)
      const faqRow = faq.rowBySlug.get(testSlug);
      const faqRows: number[] = [];
      for (let r = 4; r <= faq.sheet.rowCount; r += 1) {
        if (String(faq.sheet.getRow(r).getCell(1).value ?? '').trim() === testSlug) faqRows.push(r);
      }
      const targetRow = faqRows[0] ?? faq.sheet.rowCount + 1;
      if (faqRow) {
        faq.sheet.getCell(targetRow, faq.col('slug')).value = testSlug;
      }
      faq.sheet.getCell(targetRow, faq.col('faqQuestion')).value = 'چه ساعتی کار می‌کنید؟';
      faq.sheet.getCell(targetRow, faq.col('faqAnswer')).value = 'همه روزه ۸ تا ۱۶';
      // guide — a partial edit (only four of the nine columns), patched over
      // whatever the row already carries
      const guideRow = guide.rowBySlug.get(testSlug)!;
      guide.sheet.getCell(guideRow, guide.col('guideIntro')).value = 'راهنمای آزمون از اکسل';
      guide.sheet.getCell(guideRow, guide.col('guideWhoCanApply')).value = 'اشخاص حقیقی\nاشخاص حقوقی';
      guide.sheet.getCell(guideRow, guide.col('guideSteps')).value = 'ثبت درخواست | بارگذاری مدارک\nبررسی کارشناس';
      guide.sheet.getCell(guideRow, guide.col('guideWarnings')).value = 'مدارک ناخوانا پذیرفته نمی‌شود.';
    });

    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', file, 'services-full.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    const change = dry.body.data.changes.find((c: any) => c.slug === testSlug);
    expect(change).toBeTruthy();
    const fields = change.fields.map((f: any) => f.field);
    for (const field of ['summary', 'tags', 'sortOrder', 'baseFee', 'urgentEnabled', 'urgentPercent', 'coverage', 'cityIds',
      'paymentMethods', 'contactNotice', 'hasExternalCosts', 'externalCostItems', 'requiresManagerApproval', 'requiresVerificationCode', 'needsReview',
      'form', 'documents', 'workflow', 'seo', 'guide']) {
      if (['urgentEnabled', 'urgentPercent'].includes(field)) continue;
      expect(fields, `expected change in ${field}`).toContain(field);
    }

    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'services-full.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBeGreaterThanOrEqual(1);
    expect(applied.body.data.backupId).toBeTruthy();

    const detailRow = await one<any>('SELECT * FROM services WHERE id = ?', [testServiceId]);
    const detail = {
      summary: detailRow.summary,
      tags: JSON.parse(detailRow.tags),
      sortOrder: Number(detailRow.sort_order),
      baseFee: Number(detailRow.base_fee),
      urgentEnabled: Boolean(detailRow.urgent_enabled),
      urgentPercent: Number(detailRow.urgent_percent),
      urgentMinutes: Number(detailRow.urgent_minutes),
      urgentCapacity: Number(detailRow.urgent_capacity),
      coverage: detailRow.coverage,
      cityIds: (await q<any>('SELECT city_id FROM service_cities WHERE service_id = ?', [testServiceId])).map((r: any) => r.city_id),
      paymentMethods: JSON.parse(detailRow.payment_methods),
      contactNotice: detailRow.contact_notice,
      hasExternalCosts: Boolean(detailRow.has_external_costs),
      externalCostItems: JSON.parse(detailRow.external_cost_items),
      requiresManagerApproval: Boolean(detailRow.requires_manager_approval),
      requiresVerificationCode: Boolean(detailRow.requires_verification_code),
      needsReview: Boolean(detailRow.needs_review),
      form: JSON.parse(detailRow.form_schema),
      documents: JSON.parse(detailRow.documents),
      workflow: JSON.parse(detailRow.workflow_steps),
      seo: JSON.parse(detailRow.seo_json),
      guide: JSON.parse(detailRow.guide_json),
    };
    expect(detail.summary).toBe('خلاصهٔ ویرایش‌شده');
    expect(detail.tags).toEqual(['برچسب‌یک', 'برچسب‌دو']);
    expect(detail.sortOrder).toBe(77);
    expect(detail.baseFee).toBe(4_200_000);
    expect(detail.urgentEnabled).toBe(true);
    expect(detail.urgentPercent).toBe(30);
    expect(detail.urgentMinutes).toBe(25);
    expect(detail.urgentCapacity).toBe(5);
    expect(detail.coverage).toBe('cities');
    expect(detail.cityIds.sort()).toEqual(['mashhad', 'tehran']);
    expect(detail.paymentMethods.sort()).toEqual(['online', 'wallet']);
    expect(detail.contactNotice).toBe('لطفاً اصل مدارک را همراه داشته باشید.');
    expect(detail.hasExternalCosts).toBe(true);
    expect(detail.externalCostItems).toEqual([{ title: 'دفترچه', amount: 150000 }, { title: 'عوارض', amount: 50000 }]);
    expect(detail.requiresManagerApproval).toBe(true);
    expect(detail.requiresVerificationCode).toBe(true);
    expect(detail.needsReview).toBe(false);
    expect(detail.form).toEqual([expect.objectContaining({ key: 'birth_date', label: 'تاریخ تولد', type: 'date', required: true })]);
    expect(detail.documents).toEqual([expect.objectContaining({ key: 'photo', title: 'عکس پرسنلی', required: true, documentType: 'personal_photo' })]);
    expect(detail.workflow).toEqual([expect.objectContaining({ title: 'ارسال به سازمان', kind: 'waiting_organization', role: 'کارشناس ارشد', requiresDocument: true })]);
    expect(detail.seo.metaTitle).toBe('عنوان متای آزمون');
    expect(detail.seo.metaDescription).toBe('توضیح متای آزمون');
    expect(detail.seo.keywords).toEqual(['کلید یک', 'کلید دو']);
    expect(detail.seo.robotsIndex).toBe(false);
    expect(detail.seo.aiSummary).toBe('خلاصهٔ آزمون برای هوش مصنوعی');
    expect(detail.seo.faq).toEqual([{ question: 'چه ساعتی کار می‌کنید؟', answer: 'همه روزه ۸ تا ۱۶' }]);
    expect(detail.guide.intro).toBe('راهنمای آزمون از اکسل');
    expect(detail.guide.whoCanApply).toEqual(['اشخاص حقیقی', 'اشخاص حقوقی']);
    expect(detail.guide.steps).toEqual([
      { title: 'ثبت درخواست', description: 'بارگذاری مدارک' },
      { title: 'بررسی کارشناس' },
    ]);
    expect(detail.guide.warnings).toEqual(['مدارک ناخوانا پذیرفته نمی‌شود.']);
  });

  it('creates a brand-new service with all parameters from one file', async () => {
    const newSlug = `full-excel-new-${Date.now().toString(36)}`;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await buildFullServicesWorkbook(['base', 'pricing', 'policy', 'form', 'documents', 'workflow', 'seo', 'faq', 'guide'])) as any);
    const byName = new Map(workbook.worksheets.map((sheet) => [sheet.name, sheet]));
    const append = (sheetName: string, values: (string | number)[]) => {
      const sheet = byName.get(sheetName)!;
      const row = sheet.rowCount + 1;
      values.forEach((value, index) => {
        if (value !== '' && value !== null && value !== undefined) sheet.getCell(row, index + 1).value = value;
      });
    };
    // base columns: slug, title, category, summary, description, image, icon, tags, sortOrder, titleReadonly
    append(SECTION_META.base.sheet, [newSlug, 'خدمت تازه از اکسل', '', 'خلاصهٔ تازه', 'توضیح کامل تازه', '', '', 'تازه، اکسل', 501, '']);
    // pricing: slug, titleReadonly, baseFee, discount, final, estimatedMinutes, urgentEnabled, urgentPercent, urgentMinutes, urgentCapacity, status
    append(SECTION_META.pricing.sheet, [newSlug, '', 2_500_000, 10, '', 90, 'بله', 30, 30, 5, '']);
    // policy: slug, titleReadonly, coverage, cityIds, paymentMethods, contactNotice, hasExternalCosts, externalCostsNote, externalCostItems, requiresManagerApproval, isPublished, acceptingRequests, needsReview
    append(SECTION_META.policy.sheet, [newSlug, '', 'سراسری', '', 'online', '', 'خیر', '', '', 'خیر', 'بله', 'بله', 'خیر']);
    // form: slug, fieldOrder, fieldKey, fieldLabel, fieldType, fieldRequired, options, placeholder, help, maxLength
    append(SECTION_META.form.sheet, [newSlug, 1, 'full_name', 'نام کامل', 'متن', 'بله', '', '', '', '']);
    append(SECTION_META.form.sheet, [newSlug, 2, 'plan', 'طرح', 'انتخاب از فهرست', 'بله', 'عادی|فوری', '', '', '']);
    // documents: slug, docOrder, docKey, docTitle, docRequired, docType, docNote
    append(SECTION_META.documents.sheet, [newSlug, 1, 'id_card', 'کارت ملی', 'بله', 'کارت ملی', 'پشت و رو']);
    // workflow: slug, stepOrder, stepTitle, stepKind, stepRole, stepDescription, stepRequiresDocument
    append(SECTION_META.workflow.sheet, [newSlug, 1, 'ثبت درخواست', 'اقدام کارمند', 'کارشناس', 'بررسی اولیه', 'خیر']);
    // seo: slug, titleReadonly, metaTitle, metaDescription, keywords, focusKeyword, h1Title, canonical, robotsIndex, robotsFollow, ogTitle, ogDesc, ogImage, twitterCard, aiSummary
    append(SECTION_META.seo.sheet, [newSlug, '', 'متای خدمت تازه', 'توضیح متای تازه', 'تازه', 'خدمت تازه', '', '', 'بله', 'بله', '', '', '', '', '']);
    // faq: slug, titleReadonly, faqOrder, faqQuestion, faqAnswer
    append(SECTION_META.faq.sheet, [newSlug, '', 1, 'چقدر طول می‌کشد؟', 'حدود یک روز']);
    // guide: slug, titleReadonly, intro, whoCanApply, prepare, steps, tips, warnings, durationNote, costNote
    append(SECTION_META.guide.sheet, [newSlug, '', 'معرفی خدمت تازه', 'همهٔ شهروندان', 'کارت ملی\nعکس پرسنلی', 'اقدام اول | توضیح اقدام اول\nتحویل نتیجه', '', 'پیش از ثبت مطمئن شوید.', 'حدود یک روز کاری', 'هزینه پس از بررسی نهایی می‌شود.']);
    const out = await workbook.xlsx.writeBuffer();

    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', Buffer.from(out), 'new-service.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors).toEqual([]);
    expect(dry.body.data.created).toBe(1);
    expect(dry.body.data.creates.some((item: any) => item.slug === newSlug)).toBe(true);

    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', Buffer.from(out), 'new-service.xlsx');
    expect(applied.status).toBe(200);
    expect(applied.body.data.created).toBe(1);

    const created = await one<any>('SELECT * FROM services WHERE slug = ?', [newSlug]);
    expect(created).toBeTruthy();
    expect(created.title).toBe('خدمت تازه از اکسل');
    expect(created.summary).toBe('خلاصهٔ تازه');
    expect(Number(created.base_fee)).toBe(2_500_000);
    expect(Number(created.discount_percent)).toBe(10);
    expect(Number(created.estimated_minutes)).toBe(90);
    expect(Number(created.urgent_enabled)).toBe(1);
    expect(Number(created.urgent_percent)).toBe(30);
    expect(Number(created.urgent_minutes)).toBe(30);
    expect(Number(created.urgent_capacity)).toBe(5);
    expect(created.is_published).toBe(1);
    expect(JSON.parse(created.form_schema)).toEqual([
      expect.objectContaining({ key: 'full_name', label: 'نام کامل', type: 'text', required: true }),
      expect.objectContaining({ key: 'plan', label: 'طرح', type: 'select', required: true, options: ['عادی', 'فوری'] }),
    ]);
    expect(JSON.parse(created.documents)).toEqual([expect.objectContaining({ key: 'id_card', title: 'کارت ملی', required: true, documentType: 'national_card' })]);
    expect(JSON.parse(created.workflow_steps)).toEqual([expect.objectContaining({ title: 'ثبت درخواست', kind: 'action', requiresDocument: false })]);
    const seo = JSON.parse(created.seo_json);
    expect(seo.metaTitle).toBe('متای خدمت تازه');
    expect(seo.faq).toEqual([{ question: 'چقدر طول می‌کشد؟', answer: 'حدود یک روز' }]);
    const createdGuide = JSON.parse(created.guide_json);
    expect(createdGuide.intro).toBe('معرفی خدمت تازه');
    expect(createdGuide.whoCanApply).toEqual(['همهٔ شهروندان']);
    expect(createdGuide.prepare).toEqual(['کارت ملی', 'عکس پرسنلی']);
    expect(createdGuide.steps).toEqual([
      { title: 'اقدام اول', description: 'توضیح اقدام اول' },
      { title: 'تحویل نتیجه' },
    ]);
    expect(createdGuide.warnings).toEqual(['پیش از ثبت مطمئن شوید.']);
    expect(createdGuide.durationNote).toBe('حدود یک روز کاری');
    expect(createdGuide.costNote).toBe('هزینه پس از بررسی نهایی می‌شود.');
    expect(JSON.parse(created.payment_methods)).toEqual(['online']);

    // cleanup
    await request(server).delete(`/api/catalog/services/${created.id}`).set('Cookie', admin.cookie);
  });

  it('aborts the whole apply atomically when a row is broken, and reports errors', async () => {
    const before = await one<any>('SELECT summary, base_fee FROM services WHERE id = ?', [testServiceId]);
    const file = await editWorkbook(['base', 'pricing'], ({ base, pricing }) => {
      const baseRow = base.rowBySlug.get(testSlug)!;
      base.sheet.getCell(baseRow, base.col('summary')).value = 'این تغییر نباید اعمال شود';
      const pricingRow = pricing.rowBySlug.get(testSlug)!;
      pricing.sheet.getCell(pricingRow, pricing.col('baseFee')).value = 123;
      const insertAt = pricing.sheet.rowCount + 1;
      pricing.sheet.getRow(insertAt).getCell(1).value = 'slug-does-not-exist-at-all';
      pricing.sheet.getRow(insertAt).getCell(pricing.col('baseFee')).value = 1000;
    });
    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', file, 'broken.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.data.errors.length).toBeGreaterThan(0);

    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'broken.xlsx');
    expect(applied.status).toBe(400);
    const after = await one<any>('SELECT summary, base_fee FROM services WHERE id = ?', [testServiceId]);
    expect(after.summary).toBe(before.summary);
    expect(Number(after.base_fee)).toBe(Number(before.base_fee));
  });

  it('rejects out-of-range values with a clear message', async () => {
    const file = await editWorkbook(['pricing', 'form'], ({ pricing, form }) => {
      const pricingRow = pricing.rowBySlug.get(testSlug)!;
      pricing.sheet.getCell(pricingRow, pricing.col('discountPercent')).value = 150; // discount > 100
      const formRow = form.rowBySlug.get(testSlug)!;
      form.sheet.getCell(formRow, form.col('fieldType')).value = 'نوع نامعتبر';
    });
    const dry = await request(server).post('/api/catalog/admin/services/full-import').set('Cookie', admin.cookie)
      .attach('file', file, 'invalid.xlsx');
    expect(dry.status).toBe(200);
    const messages = dry.body.data.errors.map((error: any) => error.message).join('\n');
    expect(messages).toMatch(/تخفیف/);
    expect(messages).toMatch(/نوع فیلد/);
    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'invalid.xlsx');
    expect(applied.status).toBe(400);
  });

  it('treats a blank cell as «بدون تغییر» and accepts Persian digits', async () => {
    const before = await one<any>('SELECT base_fee, discount_percent, estimated_minutes FROM services WHERE id = ?', [testServiceId]);
    const file = await editWorkbook(['pricing'], ({ pricing }) => {
      const row = pricing.rowBySlug.get(testSlug)!;
      pricing.sheet.getCell(row, pricing.col('baseFee')).value = '۷٬۶۵۴٬۳۲۱'; // Persian digits + separator
      pricing.sheet.getCell(row, pricing.col('discountPercent')).value = '';           // blank = unchanged
    });
    const applied = await request(server).post('/api/catalog/admin/services/full-import?mode=apply').set('Cookie', admin.cookie)
      .attach('file', file, 'persian.xlsx');
    expect(applied.status).toBe(200);
    const after = await one<any>('SELECT base_fee, discount_percent, estimated_minutes FROM services WHERE id = ?', [testServiceId]);
    expect(Number(after.base_fee)).toBe(7_654_321);
    expect(Number(after.discount_percent)).toBe(Number(before.discount_percent));
    expect(Number(after.estimated_minutes)).toBe(Number(before.estimated_minutes));
  });
});
