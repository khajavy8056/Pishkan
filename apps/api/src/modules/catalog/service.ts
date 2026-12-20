import { one, q, run, nowIso, jsonParse, jsonStringify, tx } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { normalizePersian, scoreDocument, slugify } from '../../lib/text.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { getBool, getString } from '../settings/service.js';
import { writeAudit } from '../audit/service.js';
import { resolveServiceArtwork } from './default-artwork.js';
import { registerFieldsFromService } from './presets.js';
import { DOCUMENT_TYPES, inferDocumentType } from '../documents/service.js';
import type { FormField, WorkflowStep } from './seed-data.js';

export interface ServiceRow {
  id: string;
  category_id: string | null;
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  image: string | null;
  icon: string | null;
  form_schema: string;
  documents: string;
  workflow_steps: string;
  base_fee: number;
  discount_percent: number;
  estimated_days: number;
  payment_methods: string;
  tags: string;
  search_text: string;
  contact_notice: string | null;
  is_published: number;
  accepting_requests: number;
  is_custom: number;
  owner_customer_id: string | null;
  created_by: string | null;
  sort_order: number;
  needs_review: number;
  requires_verification_code?: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  seo_json?: string | null;
  guide_json?: string | null;
}

export interface ServiceDocumentRequirement {
  key: string;
  title: string;
  required: boolean;
  note?: string;
  documentType?: string;
}

/** A known-in-advance organization fee shown separately from our own fee. */
export interface ExternalCostItem {
  title: string;
  amount: number;
}

/** Default wording shown to customers when a service may incur org fees. */
export const DEFAULT_EXTERNAL_COSTS_NOTE =
  'در حین انجام این خدمت ممکن است مبالغی بابت هزینهٔ سازمان مربوطه (مانند حق بیمه، عوارض یا هزینهٔ صدور) لازم باشد که جزو حق‌الزحمهٔ دفتر نیست و مبلغ آن برای هر شخص متفاوت است. مبلغ دقیق پس از بررسی کارشناس، با فاکتور جداگانه در همین پرونده اعلام می‌شود و همان‌جا می‌توانید آن را پرداخت کنید.';

export interface ServiceFaqItem { question: string; answer: string; }

export interface ServiceSeo {
  metaTitle: string;
  metaDescription: string;
  keywords: string[];
  focusKeyword: string;
  h1Title: string;
  canonicalUrl: string;
  robotsIndex: boolean;
  robotsFollow: boolean;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  twitterCard: 'summary' | 'summary_large_image';
  aiSummary: string;
  faq: ServiceFaqItem[];
}

export const DEFAULT_SERVICE_SEO: ServiceSeo = {
  metaTitle: '',
  metaDescription: '',
  keywords: [],
  focusKeyword: '',
  h1Title: '',
  canonicalUrl: '',
  robotsIndex: true,
  robotsFollow: true,
  ogTitle: '',
  ogDescription: '',
  ogImage: '',
  twitterCard: 'summary_large_image',
  aiSummary: '',
  faq: [],
};

function trimSeoText(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

export function normalizeServiceSeo(input: unknown): ServiceSeo {
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? (input as Record<string, unknown>) : {};
  const keywordsRaw = raw.keywords ?? raw.seoKeywords ?? raw.metaKeywords;
  const keywords = Array.isArray(keywordsRaw)
    ? keywordsRaw.map((k) => trimSeoText(k, 60)).filter(Boolean).slice(0, 30)
    : typeof keywordsRaw === 'string'
      ? keywordsRaw.split(/[،,\n]/).map((k) => trimSeoText(k, 60)).filter(Boolean).slice(0, 30)
      : [];
  const faqRaw = Array.isArray(raw.faq) ? raw.faq : [];
  const faq = faqRaw.slice(0, 20).flatMap((item) => {
    const question = trimSeoText((item as any)?.question, 300);
    const answer = trimSeoText((item as any)?.answer, 2000);
    return question && answer ? [{ question, answer }] : [];
  });
  const twitterCard = raw.twitterCard === 'summary' ? 'summary' : 'summary_large_image';
  const canonicalRaw = trimSeoText(raw.canonicalUrl ?? raw.canonical, 500);
  const canonicalUrl = !canonicalRaw
    ? ''
    : /^https?:\/\/[^\s]+$/i.test(canonicalRaw)
      ? canonicalRaw
      : '';
  const ogImage = trimSeoText(raw.ogImage ?? raw.socialImage, 1000);
  return {
    metaTitle: trimSeoText(raw.metaTitle ?? raw.seoTitle, 120),
    metaDescription: trimSeoText(raw.metaDescription ?? raw.seoDescription, 320),
    keywords,
    focusKeyword: trimSeoText(raw.focusKeyword, 80),
    h1Title: trimSeoText(raw.h1Title ?? raw.seoH1, 140),
    canonicalUrl,
    robotsIndex: raw.robotsIndex === false || raw.noindex === true ? false : true,
    robotsFollow: raw.robotsFollow === false || raw.nofollow === true ? false : true,
    ogTitle: trimSeoText(raw.ogTitle, 120),
    ogDescription: trimSeoText(raw.ogDescription, 320),
    ogImage,
    twitterCard,
    aiSummary: trimSeoText(raw.aiSummary, 1200),
    faq,
  };
}

/* ---------------------------------- guide --------------------------------- */

/** One customer-facing step of a service's «راهنمای خدمت». */
export interface ServiceGuideStep {
  title: string;
  description?: string;
}

/**
 * The authored, customer-facing guide of a service — parallel to `ServiceSeo`
 * but written for people, not crawlers: what the service is for, who can use
 * it, what to prepare, how it proceeds and what to watch out for. Shown on the
 * public service page, in the app's guide tab and in the staff case panel.
 */
export interface ServiceGuide {
  intro: string;
  whoCanApply: string[];
  prepare: string[];
  steps: ServiceGuideStep[];
  tips: string[];
  warnings: string[];
  durationNote: string;
  costNote: string;
}

export const DEFAULT_SERVICE_GUIDE: ServiceGuide = {
  intro: '',
  whoCanApply: [],
  prepare: [],
  steps: [],
  tips: [],
  warnings: [],
  durationNote: '',
  costNote: '',
};

function trimGuideText(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

function guideList(value: unknown, maxItems: number, maxLength: number): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/\n|،/)
      : [];
  return raw.map((item) => trimGuideText(item, maxLength)).filter(Boolean).slice(0, maxItems);
}

export function normalizeServiceGuide(input: unknown): ServiceGuide {
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? (input as Record<string, unknown>) : {};
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : [];
  const steps = stepsRaw.slice(0, 20).flatMap((item): ServiceGuideStep[] => {
    if (typeof item === 'string') {
      const title = trimGuideText(item, 200);
      return title ? [{ title }] : [];
    }
    const title = trimGuideText((item as any)?.title, 200);
    const description = trimGuideText((item as any)?.description, 1000);
    return title ? [{ title, ...(description ? { description } : {}) }] : [];
  });
  return {
    intro: trimGuideText(raw.intro ?? raw.description, 6000),
    whoCanApply: guideList(raw.whoCanApply ?? raw.eligibility, 15, 300),
    prepare: guideList(raw.prepare ?? raw.preparation, 15, 300),
    steps,
    tips: guideList(raw.tips, 20, 400),
    warnings: guideList(raw.warnings ?? raw.warning, 10, 400),
    durationNote: trimGuideText(raw.durationNote, 500),
    costNote: trimGuideText(raw.costNote, 500),
  };
}

/** True when a guide has any authored content worth rendering. */
export function guideHasContent(guide: ServiceGuide | null | undefined): boolean {
  if (!guide) return false;
  return Boolean(
    guide.intro || guide.whoCanApply.length || guide.prepare.length || guide.steps.length
    || guide.tips.length || guide.warnings.length || guide.durationNote || guide.costNote,
  );
}

export function validateExternalCostItems(items: unknown): ExternalCostItem[] {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) throw badRequest('اقلام هزینهٔ سازمانی باید آرایه باشد.');
  if (items.length > 20) throw badRequest('حداکثر ۲۰ قلم هزینهٔ سازمانی برای هر خدمت مجاز است.');
  return items.map((raw, index) => {
    const item = raw as ExternalCostItem;
    const title = String(item?.title ?? '').trim();
    const amount = Math.round(Number(item?.amount ?? 0));
    if (title.length < 2) throw badRequest(`عنوان قلم هزینهٔ سازمانی شماره ${index + 1} نامعتبر است.`);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000_000) {
      throw badRequest(`مبلغ قلم هزینهٔ سازمانی شماره ${index + 1} نامعتبر است.`);
    }
    return { title: title.slice(0, 200), amount };
  });
}

const MIN_SERVICE_MINUTES = 60;
const MAX_SERVICE_MINUTES = 200;
const MIN_URGENT_MINUTES = 15;
const MAX_URGENT_MINUTES = 30;

function durationMinutes(minutes: number | undefined, days: number | undefined, fallback: number, min = MIN_SERVICE_MINUTES, max = MAX_SERVICE_MINUTES, label = 'مدت خدمت'): number {
  const value = minutes !== undefined ? Number(minutes)
    : days !== undefined ? Number(days) * 1440 : fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${label} باید بین ${min} تا ${max} دقیقه باشد.`);
  }
  return value;
}

/** Estimate hands-on expert time from the amount of form, document and workflow work. */
export function estimateServiceWorkMinutes(input: { form?: unknown; documents?: unknown; workflow?: unknown }): number {
  const count = (value: unknown) => Array.isArray(value) ? value.length : 0;
  const formCount = count(input.form);
  const documentCount = count(input.documents);
  const stepCount = count(input.workflow);
  return Math.min(MAX_SERVICE_MINUTES, Math.max(MIN_SERVICE_MINUTES, 60 + formCount * 3 + documentCount * 8 + stepCount * 10));
}

export function urgentDurationFor(estimatedMinutes: number): number {
  return Math.round(MIN_URGENT_MINUTES + ((estimatedMinutes - MIN_SERVICE_MINUTES) / (MAX_SERVICE_MINUTES - MIN_SERVICE_MINUTES)) * (MAX_URGENT_MINUTES - MIN_URGENT_MINUTES));
}

function durationDays(minutes: number): number {
  return Math.max(1, Math.ceil(minutes / 1440));
}

function normalizedDocuments(value: unknown): ServiceDocumentRequirement[] {
  const parsed = Array.isArray(value) ? value : [];
  return parsed.map((item: any, index) => ({
    key: typeof item?.key === 'string' && item.key.trim() ? item.key.trim() : `document_${index + 1}`,
    title: String(item?.title ?? ''),
    required: Boolean(item?.required),
    ...(item?.note ? { note: String(item.note) } : {}),
    ...(typeof item?.documentType === 'string' && item.documentType !== 'other' && DOCUMENT_TYPES.some(type => type.code === item.documentType) ? { documentType: item.documentType } : {}),
  }));
}

export interface ServiceDTO {
  id: string;
  slug: string;
  title: string;
  summary: string;
  description: string;
  image: string | null;
  icon: string | null;
  categoryId: string | null;
  categoryTitle?: string | null;
  categorySlug?: string | null;
  coverage: string;
  cityIds: string[];
  urgentEnabled: boolean;
  urgentPercent: number;
  urgentMinutes: number;
  urgentDays: number;
  urgentCapacity: number;
  baseFee: number;
  discountPercent: number;
  finalFee: number;
  estimatedMinutes: number;
  estimatedDays: number;
  paymentMethods: string[];
  tags: string[];
  form: FormField[];
  documents: ServiceDocumentRequirement[];
  workflow: WorkflowStep[];
  contactNotice: string | null;
  /** Organization fees may arise mid-process; they are never office revenue. */
  hasExternalCosts: boolean;
  /** Special services only: executor delivery must be approved by a manager before the customer sees the result. */
  requiresManagerApproval: boolean;
  /** Explicit, service-specific opt-in for a customer-entered verification code during case work. */
  requiresVerificationCode: boolean;
  externalCostsNote: string | null;
  externalCostItems: ExternalCostItem[];
  isPublished: boolean;
  acceptingRequests: boolean;
  isCustom: boolean;
  ownerCustomerId: string | null;
  needsReview: boolean;
  archivedAt: string | null;
  sortOrder: number;
  seo: ServiceSeo;
  guide: ServiceGuide;
  createdAt: string;
  updatedAt: string;
}

export function finalFee(baseFee: number, discountPercent: number): number {
  const discount = Math.round((Number(baseFee) * Number(discountPercent || 0)) / 100);
  return Math.max(0, Number(baseFee) - discount);
}

export function mapService(row: ServiceRow & { category_title?: string | null; category_slug?: string | null }): ServiceDTO {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary ?? '',
    description: row.description ?? '',
    image: resolveServiceArtwork(row.slug, row.image),
    icon: row.icon,
    categoryId: row.category_id,
    categoryTitle: row.category_title ?? null,
    categorySlug: row.category_slug ?? null,
    coverage: (row as any).coverage ?? 'nationwide',
    cityIds: jsonParse((row as any).city_ids, []),
    urgentEnabled: Boolean((row as any).urgent_enabled), urgentPercent: Number((row as any).urgent_percent ?? 0),
    urgentMinutes: Number((row as any).urgent_minutes ?? Number((row as any).urgent_days ?? 1) * 1440),
    urgentDays: durationDays(Number((row as any).urgent_minutes ?? Number((row as any).urgent_days ?? 1) * 1440)),
    urgentCapacity: Number((row as any).urgent_capacity ?? 0),
    baseFee: Number(row.base_fee),
    discountPercent: Number(row.discount_percent),
    finalFee: finalFee(row.base_fee, row.discount_percent),
    estimatedMinutes: Number((row as any).estimated_minutes ?? Number(row.estimated_days) * 1440),
    estimatedDays: durationDays(Number((row as any).estimated_minutes ?? Number(row.estimated_days) * 1440)),

    paymentMethods: normalizePaymentMethods(jsonParse<string[]>(row.payment_methods, [...ALLOWED_PAYMENT_METHODS])),
    tags: jsonParse<string[]>(row.tags, []),
    form: jsonParse<FormField[]>(row.form_schema, []),
    documents: normalizedDocuments(jsonParse(row.documents, [])),
    workflow: jsonParse<WorkflowStep[]>(row.workflow_steps, []),
    contactNotice: row.contact_notice,
    hasExternalCosts: Boolean((row as any).has_external_costs),
    requiresManagerApproval: Boolean((row as any).requires_manager_approval),
    requiresVerificationCode: Boolean((row as any).requires_verification_code),
    externalCostsNote: (row as any).has_external_costs
      ? ((row as any).external_costs_note || DEFAULT_EXTERNAL_COSTS_NOTE)
      : ((row as any).external_costs_note ?? null),
    externalCostItems: validateExternalCostItems(jsonParse((row as any).external_cost_items, [])),
    isPublished: Boolean(row.is_published),
    acceptingRequests: Boolean(row.accepting_requests),
    isCustom: Boolean(row.is_custom),
    ownerCustomerId: row.owner_customer_id,
    needsReview: Boolean(row.needs_review),
    archivedAt: row.archived_at,
    sortOrder: Number(row.sort_order),
    seo: normalizeServiceSeo(jsonParse((row as any).seo_json, {})),
    guide: normalizeServiceGuide(jsonParse((row as any).guide_json, {})),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_WITH_CATEGORY = `
  SELECT s.*, c.title AS category_title, c.slug AS category_slug
  FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
`;

export async function getServiceById(serviceId: string): Promise<ServiceDTO | null> {
  const row = await one<ServiceRow & { category_title: string | null; category_slug: string | null }>(
    `${SELECT_WITH_CATEGORY} WHERE s.id = ?`, [serviceId],
  );
  if (!row) return null;
  const result = mapService(row);
  result.cityIds = (await q<any>('SELECT city_id FROM service_cities WHERE service_id=?',[row.id])).map(c=>c.city_id);
  return result;
}

export async function getServiceBySlug(slug: string): Promise<ServiceDTO | null> {
  const row = await one<ServiceRow & { category_title: string | null; category_slug: string | null }>(
    `${SELECT_WITH_CATEGORY} WHERE s.slug = ?`, [slug],
  );
  if (!row) return null;
  const result = mapService(row);
  result.cityIds = (await q<any>('SELECT city_id FROM service_cities WHERE service_id=?',[row.id])).map(c=>c.city_id);
  return result;
}

export interface ListServicesOptions {
  categoryId?: string;
  categorySlug?: string;
  includeUnpublished?: boolean;
  onlyPublic?: boolean;
  customerId?: string;
  page?: number;
  pageSize?: number;
  search?: string;
  sort?: 'order' | 'newest' | 'price_asc' | 'price_desc';
}

export async function listServices(opts: ListServicesOptions = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 24));
  const where: string[] = [];
  const args: any[] = [];

  if (opts.onlyPublic) {
    where.push('s.is_published = 1', 's.archived_at IS NULL');
    where.push("(s.coverage='nationwide' OR EXISTS(SELECT 1 FROM service_cities sc JOIN customer_profiles cp ON cp.city_id=sc.city_id WHERE sc.service_id=s.id AND cp.user_id=?))");
    args.push(opts.customerId ?? '__none__');
    where.push('(s.is_custom = 0 OR s.owner_customer_id = ?)');
    args.push(opts.customerId ?? '__none__');
  }
  if (opts.categoryId) { where.push('s.category_id = ?'); args.push(opts.categoryId); }
  if (opts.categorySlug) { where.push('c.slug = ?'); args.push(opts.categorySlug); }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = opts.sort === 'newest' ? 's.created_at DESC'
    : opts.sort === 'price_asc' ? 's.base_fee ASC'
      : opts.sort === 'price_desc' ? 's.base_fee DESC'
        : 's.sort_order ASC, s.title ASC';

  const totalRow = await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM services s LEFT JOIN service_categories c ON c.id = s.category_id ${clause}`, args,
  );
  const rows = await q<ServiceRow & { category_title: string | null; category_slug: string | null }>(
    `${SELECT_WITH_CATEGORY} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize],
  );

  let items = rows.map(mapService);
  let total = Number(totalRow?.c ?? 0);

  if (opts.search && opts.search.trim()) {
    // rank in-process so colloquial synonyms and typos work the same everywhere
    const ranked = items
      .map((item) => ({ item, score: scoreDocument(opts.search!, { title: item.title, summary: item.summary, tags: item.tags, description: item.description }) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
    items = ranked.map((r) => r.item);
    total = items.length;
  }

  return { items, total, page, pageSize };
}

/** Cross-catalogue search used by the customer portal and the assistant. */
export async function searchServices(query: string, options: { limit?: number; customerId?: string } = {}) {
  const limit = Math.min(20, options.limit ?? 6);
  const normalized = normalizePersian(query);
  if (normalized.length < 2) return [];

  const rows = await q<ServiceRow & { category_title: string | null; category_slug: string | null }>(
    `${SELECT_WITH_CATEGORY}
     WHERE s.is_published = 1 AND s.archived_at IS NULL
       AND (s.is_custom = 0 OR s.owner_customer_id = ?)
       AND (s.coverage='nationwide' OR EXISTS(SELECT 1 FROM service_cities sc JOIN customer_profiles cp ON cp.city_id=sc.city_id WHERE sc.service_id=s.id AND cp.user_id=?))`,
    [options.customerId ?? '__none__', options.customerId ?? '__none__'],
  );

  return rows
    .map(mapService)
    .map((item) => ({
      ...item,
      score: scoreDocument(query, {
        title: item.title, summary: item.summary, tags: item.tags,
        description: item.description, searchText: String((rows.find((r) => r.id === item.id)?.search_text) ?? ''),
      }),
    }))
    .filter((r) => r.score > 4)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Every service a customer may see, in one query.
 *
 * The assistant must reason over the *whole* live catalogue: a service the
 * office publishes a minute ago has to be discoverable immediately, and a
 * paginated list would silently hide everything past page one. This is the
 * same visibility rule as `searchServices` (published, not archived, own
 * custom services, coverage matches the customer's city), without a limit.
 */
export async function publishedCatalogue(options: { customerId?: string } = {}): Promise<ServiceDTO[]> {
  const rows = await q<ServiceRow & { category_title: string | null; category_slug: string | null }>(
    `${SELECT_WITH_CATEGORY}
     WHERE s.is_published = 1 AND s.archived_at IS NULL
       AND (s.is_custom = 0 OR s.owner_customer_id = ?)
       AND (s.coverage='nationwide' OR EXISTS(SELECT 1 FROM service_cities sc JOIN customer_profiles cp ON cp.city_id=sc.city_id WHERE sc.service_id=s.id AND cp.user_id=?))
     ORDER BY s.sort_order ASC, s.title ASC`,
    [options.customerId ?? '__none__', options.customerId ?? '__none__'],
  );
  const items = rows.map(mapService);
  if (!items.length) return items;
  const cityRows = await q<{ service_id: string; city_id: string }>(
    `SELECT service_id, city_id FROM service_cities WHERE service_id IN (${items.map(() => '?').join(',')})`,
    items.map((item) => item.id),
  );
  const cities = new Map<string, string[]>();
  for (const row of cityRows) {
    const list = cities.get(row.service_id) ?? [];
    list.push(row.city_id);
    cities.set(row.service_id, list);
  }
  for (const item of items) item.cityIds = cities.get(item.id) ?? [];
  return items;
}

/* ------------------------------- categories ------------------------------- */

export async function listCategories(options: { includeInactive?: boolean } = {}) {
  const clause = options.includeInactive ? '' : 'WHERE is_active = 1';
  const rows = await q(
    `SELECT * FROM service_categories ${clause} ORDER BY sort_order ASC, title ASC`,
  );
  const counts = await q<{ category_id: string; c: number }>(
    `SELECT category_id, COUNT(*) AS c FROM services WHERE is_published = 1 AND is_custom = 0 AND archived_at IS NULL GROUP BY category_id`,
  );
  const countMap = new Map(counts.map((r) => [r.category_id, Number(r.c)]));
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    icon: r.icon,
    color: r.color,
    image: r.image,
    sortOrder: Number(r.sort_order),
    isActive: Boolean(r.is_active),
    serviceCount: countMap.get(r.id) ?? 0,
  }));
}

/* --------------------------- SSR catalogue cache -------------------------- */

/**
 * Public catalogue snapshot for the server-rendered SEO pages (ZERO-02/06):
 * every published, non-custom service with its indexability flags plus the
 * active categories, cached for 120 seconds. Every mutation below calls
 * invalidateSsrCatalogue(), so an edit in the panel is visible on the next
 * request instead of up to two minutes later.
 */
export interface SsrCatalogueService {
  slug: string;
  title: string;
  categorySlug: string;
  categoryTitle: string;
  h1Title: string;
  robotsIndex: boolean;
  noindex: boolean;
}

let ssrCache: { at: number; services: SsrCatalogueService[]; categories: Awaited<ReturnType<typeof listCategories>> } | null = null;
const SSR_TTL_MS = 120_000;

export function invalidateSsrCatalogue(): void {
  ssrCache = null;
}

export async function ssrCatalogue() {
  if (ssrCache && Date.now() - ssrCache.at < SSR_TTL_MS) return ssrCache;
  const rows = await q<{ slug: string; title: string; seo_json?: string | null; category_slug?: string | null; category_title?: string | null }>(
    `SELECT s.slug, s.title, s.seo_json, c.slug AS category_slug, c.title AS category_title
       FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
      WHERE s.is_published = 1 AND s.is_custom = 0 AND s.archived_at IS NULL
      ORDER BY s.sort_order ASC, s.title ASC`,
  );
  const services: SsrCatalogueService[] = rows.map((row) => {
    let seo: any = {};
    try { seo = row.seo_json ? JSON.parse(String(row.seo_json)) : {}; } catch { seo = {}; }
    return {
      slug: String(row.slug || ''),
      title: String(row.title || ''),
      categorySlug: String(row.category_slug || ''),
      categoryTitle: String(row.category_title || ''),
      h1Title: String(seo?.h1Title || '').trim(),
      robotsIndex: seo?.robotsIndex !== false,
      noindex: seo?.noindex === true,
    };
  });
  const categories = await listCategories();
  ssrCache = { at: Date.now(), services, categories };
  return ssrCache;
}

/* ------------------------------ admin mutation ---------------------------- */

export interface ServiceInput {
  title?: string;
  slug?: string;
  categoryId?: string | null;
  summary?: string;
  description?: string;
  image?: string | null;
  icon?: string | null;
  form?: FormField[];
  documents?: ServiceDocumentRequirement[];
  workflow?: WorkflowStep[];
  coverage?: 'nationwide' | 'cities'; cityIds?: string[];
  urgentEnabled?: boolean; urgentPercent?: number; urgentMinutes?: number; urgentDays?: number; urgentCapacity?: number;
  baseFee?: number;
  discountPercent?: number;
  estimatedMinutes?: number;
  estimatedDays?: number;
  paymentMethods?: string[];
  tags?: string[];
  contactNotice?: string | null;
  hasExternalCosts?: boolean;
  requiresManagerApproval?: boolean;
  requiresVerificationCode?: boolean;
  externalCostsNote?: string | null;
  externalCostItems?: ExternalCostItem[];
  isPublished?: boolean;
  acceptingRequests?: boolean;
  needsReview?: boolean;
  sortOrder?: number;
  seo?: unknown;
  guide?: unknown;
}

/**
 * Customer payment methods. The workflow only supports the online gateway and
 * the wallet; legacy values are filtered out so the API can never offer them.
 */
export const ALLOWED_PAYMENT_METHODS = ['online', 'wallet'] as const;
export function normalizePaymentMethods(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map(String) : [];
  const filtered = list.filter((method) => (ALLOWED_PAYMENT_METHODS as readonly string[]).includes(method));
  return filtered.length ? [...new Set(filtered)] : [...ALLOWED_PAYMENT_METHODS];
}

const ALLOWED_FIELD_TYPES = new Set([
  'text', 'tel', 'number', 'national_id', 'date', 'textarea', 'select', 'radio', 'checkbox', 'file', 'money', 'iban', 'postal_code',
]);

export function validateFormSchema(form: unknown): FormField[] {
  if (form === undefined) return [];
  if (!Array.isArray(form)) throw badRequest('ساختار فرم خدمت باید آرایه‌ای از فیلدها باشد.');
  const seen = new Set<string>();
  return form.map((raw, index) => {
    const field = raw as FormField;
    if (!field || typeof field !== 'object') throw badRequest(`فیلد شماره ${index + 1} نامعتبر است.`);
    const key = String(field.key ?? '').trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/.test(key)) {
      throw badRequest(`کلید فیلد شماره ${index + 1} باید با حرف شروع شود و فقط شامل حروف انگلیسی، رقم و _ باشد.`);
    }
    if (seen.has(key)) throw badRequest(`کلید فیلد «${key}» تکراری است.`);
    seen.add(key);
    if (!field.label || String(field.label).trim().length < 2) throw badRequest(`عنوان فیلد «${key}» الزامی است.`);
    if (!ALLOWED_FIELD_TYPES.has(field.type)) throw badRequest(`نوع فیلد «${key}» پشتیبانی نمی‌شود.`);
    if ((field.type === 'select' || field.type === 'radio') && (!Array.isArray(field.options) || field.options.length === 0)) {
      throw badRequest(`فیلد «${field.label}» از نوع انتخابی باید حداقل یک گزینه داشته باشد.`);
    }
    const maxLength = Number(field.maxLength ?? 0);
    if (maxLength < 0 || maxLength > 500) throw badRequest(`حداکثر طول فیلد «${key}» باید عددی بین ۱ تا ۵۰۰ باشد.`);
    return {
      key,
      label: String(field.label).trim(),
      type: field.type,
      required: Boolean(field.required),
      options: field.options,
      placeholder: field.placeholder,
      help: field.help,
      // The app has enforced this since the first release and the API dropped it,
      // so nothing could ever set it: a preset without a length cap is advice, not
      // a standard. Kept as `undefined` rather than 0 so an unchanged field stores
      // the same JSON it used to.
      ...(Number.isFinite(maxLength) && maxLength > 0 ? { maxLength } : {}),
    };
  });
}

export function validateWorkflow(steps: unknown): WorkflowStep[] {
  if (steps === undefined) return [];
  if (!Array.isArray(steps)) throw badRequest('مراحل گردش کار باید آرایه باشند.');
  return steps.map((raw, i) => {
    const step = raw as WorkflowStep;
    if (!step?.title || String(step.title).trim().length < 2) throw badRequest(`عنوان مرحله ${i + 1} الزامی است.`);
    const kind = (step as any).kind;
    return {
      title: String(step.title).trim(),
      description: step.description ? String(step.description) : undefined,
      role: step.role ? String(step.role) : undefined,
      requiresDocument: Boolean(step.requiresDocument),
      requiresVerificationCode: Boolean(step.requiresVerificationCode),
      kind: ['action', 'waiting_customer', 'waiting_organization', 'followup', 'delivery'].includes(kind)
        ? kind : 'action',
    };
  });
}

export function validateDocuments(docs: unknown): ServiceDocumentRequirement[] {
  if (docs === undefined) return [];
  if (!Array.isArray(docs)) throw badRequest('فهرست مدارک باید آرایه باشد.');
  const seen = new Set<string>();
  return docs.map((raw, i) => {
    const doc = raw as { key?: string; title?: string; required?: boolean; note?: string; documentType?: string };
    if (!doc?.title || String(doc.title).trim().length < 2) throw badRequest(`عنوان مدرک ${i + 1} الزامی است.`);
    const key = String(doc.key ?? `document_${i + 1}`).trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/.test(key)) throw badRequest(`شناسه مدرک شماره ${i + 1} نامعتبر است.`);
    if (seen.has(key)) throw badRequest(`شناسه مدرک «${key}» تکراری است.`);
    seen.add(key);
    const documentType = doc.documentType || undefined;
    if (documentType && (documentType === 'other' || !DOCUMENT_TYPES.some(type => type.code === documentType))) throw badRequest(`نوع مدرک پروفایل شماره ${i + 1} نامعتبر است.`);
    return { key, title: String(doc.title).trim(), required: Boolean(doc.required), note: doc.note ? String(doc.note).trim().slice(0, 300) : undefined, ...(documentType ? { documentType } : {}) };
  });
}

/**
 * Give already-seeded services the `documentType` their titles imply.
 *
 * The catalogue seed only creates a service the first time it sees the slug
 * (`seed.ts` then refreshes search text and nothing else), so adding
 * `documentType` to `docs` fixes new installs and no existing one. On an
 * existing install every requirement stayed title-only, which is precisely why
 * «ذخیره مدارک» produced an archive that could never be matched back to a
 * requirement — the reuse feature had nothing to compare.
 *
 * Idempotent and non-destructive: a requirement that already has a type keeps
 * it (the office may have corrected it by hand), and a title the inferrer does
 * not recognise is left alone rather than mis-filed.
 */
export async function backfillServiceDocumentTypes(log?: (message: string) => void): Promise<number> {
  const marker = await one<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'internal.service_document_types_v1'",
  );
  if (marker) return 0;
  const rows = await q<{ id: string; slug: string; documents: string }>(
    'SELECT id, slug, documents FROM services',
  );
  let changed = 0;
  for (const row of rows) {
    const documents = jsonParse<any[]>(row.documents, []);
    if (!Array.isArray(documents) || documents.length === 0) continue;
    let touched = false;
    const next = documents.map((document) => {
      if (document?.documentType && document.documentType !== 'other') return document;
      const inferred = inferDocumentType(document?.title);
      if (!inferred) return document;
      touched = true;
      return { ...document, documentType: inferred };
    });
    if (!touched) continue;
    await run('UPDATE services SET documents = ?, updated_at = ? WHERE id = ?', [
      jsonStringify(next), nowIso(), row.id,
    ]);
    changed += 1;
  }
  await run(
    `INSERT INTO settings (key, value, group_name, is_secret, updated_at)
     VALUES ('internal.service_document_types_v1', 'true', 'internal', 0, ?)`,
    [nowIso()],
  );
  if (changed) log?.(`filed document types for ${changed} service(s) that predated the tagging`);
  return changed;
}

/**
 * Give already-seeded services the SEO block authored in `catalog/seo/`.
 *
 * `seedCatalog` only inserts a row the first time it sees the slug, so
 * populating the catalogue seed with real SEO metadata fixes new installs and
 * no existing one. On an existing install every service carried either `{}`
 * (the old default) or one of the three short inline blocks that used to sit
 * in seed-data.ts, and no H1/FAQ worth the name. This copies the authored block
 * into every row whose stored JSON still matches one of those stale defaults.
 *
 * Idempotent and non-destructive: a row whose stored metadata differs from the
 * stale fingerprints was edited in the admin panel and is left alone. The
 * one-shot marker keeps a deliberate later reset from being undone on the next
 * boot, and `search_text` is rebuilt here exactly as `updateService` would.
 */
const STALE_SEO_FINGERPRINTS = new Set<string>([jsonStringify(normalizeServiceSeo({}))]);
let normalizedStaleFingerprints = false;
export async function backfillServiceSeo(log?: (message: string) => void): Promise<number> {
  const marker = await one<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'internal.service_seo_v1'",
  );
  if (marker) return 0;
  if (!normalizedStaleFingerprints) {
    normalizedStaleFingerprints = true;
    const { SEED_SERVICES } = await import('./seed-data.js');
    for (const svc of SEED_SERVICES) {
      if (svc.seo && typeof svc.seo === 'object') STALE_SEO_FINGERPRINTS.add(jsonStringify(normalizeServiceSeo(svc.seo)));
    }
  }
  const { SEED_SERVICE_SEO } = await import('./seo/index.js');
  const rows = await q<{ id: string; slug: string; title: string; summary: string | null; description: string | null; tags: string; seo_json: string | null }>(
    'SELECT id, slug, title, summary, description, tags, seo_json FROM services',
  );
  let changed = 0;
  for (const row of rows) {
    const authored = SEED_SERVICE_SEO[row.slug];
    if (!authored) continue;
    const currentRaw = String(row.seo_json ?? '').trim() || '{}';
    let currentKey: string;
    try {
      currentKey = jsonStringify(normalizeServiceSeo(JSON.parse(currentRaw)));
    } catch {
      // Unreadable JSON is treated like the empty default and replaced.
      currentKey = jsonStringify(normalizeServiceSeo({}));
    }
    if (!STALE_SEO_FINGERPRINTS.has(currentKey)) continue;
    const seo = normalizeServiceSeo(authored);
    const tags = jsonParse<string[]>(row.tags, []);
    const searchText = normalizePersian([row.title, row.summary ?? '', row.description ?? '', ...tags, seo.metaTitle, seo.h1Title, seo.focusKeyword, ...seo.keywords, seo.aiSummary, ...seo.faq.map((f) => f.question)].filter(Boolean).join(' '));
    await run('UPDATE services SET seo_json = ?, search_text = ?, updated_at = ? WHERE id = ?', [
      jsonStringify(seo), searchText, nowIso(), row.id,
    ]);
    changed += 1;
  }
  await run(
    `INSERT INTO settings (key, value, group_name, is_secret, updated_at)
     VALUES ('internal.service_seo_v1', 'true', 'internal', 0, ?)`,
    [nowIso()],
  );
  if (changed) log?.(`filed authored SEO metadata for ${changed} service(s) that predated it`);
  return changed;
}

/**
 * Rows seeded before `guide_json` (migration 079) existed carry the empty
 * default. Fill the derived guide once, at boot, for rows that still hold
 * that empty default — a guide the office has written or cleared later is
 * never touched, and the one-shot marker keeps a deliberate reset intact.
 */
export async function backfillServiceGuide(log?: (message: string) => void): Promise<number> {
  const marker = await one<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'internal.service_guide_v1'",
  );
  if (marker) return 0;
  const { SEED_SERVICES } = await import('./seed-data.js');
  const { seedGuideFor } = await import('./seed.js');
  const rows = await q<{ id: string; slug: string; guide_json: string | null }>(
    'SELECT id, slug, guide_json FROM services',
  );
  let changed = 0;
  for (const row of rows) {
    const svc = SEED_SERVICES.find((item) => item.slug === row.slug);
    if (!svc) continue;
    if (guideHasContent(normalizeServiceGuide(jsonParse(row.guide_json, {})))) continue;
    await run('UPDATE services SET guide_json = ?, updated_at = ? WHERE id = ?', [
      jsonStringify(seedGuideFor(svc)), nowIso(), row.id,
    ]);
    changed += 1;
  }
  await run(
    `INSERT INTO settings (key, value, group_name, is_secret, updated_at)
     VALUES ('internal.service_guide_v1', 'true', 'internal', 0, ?)`,
    [nowIso()],
  );
  if (changed) log?.(`filed the service guide for ${changed} service(s) that predated it`);
  return changed;
}

export async function createService(input: ServiceInput, actor: { id: string; name: string; ip?: string }) {
 return tx(async()=>{
  const title = String(input.title ?? '').trim();
  if (title.length < 3) throw badRequest('عنوان خدمت باید حداقل ۳ کاراکتر باشد.');
  let slug = (input.slug ? slugify(input.slug) : slugify(title));
  if (await one('SELECT id FROM services WHERE slug = ?', [slug])) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;

  if (input.categoryId) {
    const cat = await one('SELECT id FROM service_categories WHERE id = ?', [input.categoryId]);
    if (!cat) throw badRequest('دسته‌بندی انتخابی وجود ندارد.');
  }

  const seo = normalizeServiceSeo(input.seo);
  const guide = normalizeServiceGuide(input.guide);
  const tags = Array.isArray(input.tags) ? input.tags.map(String).filter(Boolean) : [];
  const searchText = normalizePersian([title, input.summary ?? '', input.description ?? '', ...tags, seo.metaTitle, seo.h1Title, seo.focusKeyword, ...seo.keywords, seo.aiSummary, ...seo.faq.map((f) => f.question)].filter(Boolean).join(' '));
  const estimatedMinutes = durationMinutes(input.estimatedMinutes, input.estimatedDays, estimateServiceWorkMinutes({ form: input.form, documents: input.documents, workflow: input.workflow }));
  const ts = nowIso();
  const serviceId = id('svc');

  await run(
    `INSERT INTO services (id, category_id, slug, title, summary, description, image, icon, form_schema, documents,
      workflow_steps, base_fee, discount_percent, estimated_days, estimated_minutes, payment_methods, tags, search_text, contact_notice,
      is_published, accepting_requests, is_custom, owner_customer_id, created_by, sort_order, needs_review, created_at, updated_at,
      has_external_costs, external_costs_note, external_cost_items, requires_manager_approval, seo_json, guide_json, requires_verification_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      serviceId, input.categoryId ?? null, slug, title, input.summary ?? null, input.description ?? null,
      input.image ?? null, input.icon ?? null, jsonStringify(validateFormSchema(input.form)),
      jsonStringify(validateDocuments(input.documents)), jsonStringify(validateWorkflow(input.workflow)),
      Math.max(0, Math.round(Number(input.baseFee ?? 0))), Math.min(100, Math.max(0, Number(input.discountPercent ?? 0))),
      durationDays(estimatedMinutes), estimatedMinutes,
      jsonStringify(normalizePaymentMethods(input.paymentMethods)), jsonStringify(tags), searchText,
      input.contactNotice ?? null,
      input.isPublished === false ? 0 : 1, input.acceptingRequests === false ? 0 : 1,
      actor.id, Number(input.sortOrder ?? 1000), input.needsReview === false ? 0 : 1, ts, ts,
      input.hasExternalCosts ? 1 : 0, input.externalCostsNote?.trim() || null,
      jsonStringify(validateExternalCostItems(input.externalCostItems)),
      input.requiresManagerApproval ? 1 : 0,
      jsonStringify(seo),
      jsonStringify(guide),
      input.requiresVerificationCode ? 1 : 0,
    ],
  );

  await run(
    `INSERT INTO assignment_rules (id, service_id, strategy, staff_ids, max_load, fallback, is_active, created_at, updated_at)
     VALUES (?, ?, ?, '[]', 0, 'queue', 1, ?, ?)`,
    [id('rule'), serviceId, (await getString('services.auto_assign_strategy')) || 'least_loaded', ts, ts],
  ).catch(() => undefined);

  await updateServicePolicy(serviceId, input);
  // Every field this service defines becomes reusable from the next service on —
  // the catalogue is the list, so nothing has to be maintained twice.
  await registerFieldsFromService(jsonParse<unknown[]>(jsonStringify(input.form ?? []), []), actor);
  await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'service.create', entityType: 'service', entityId: serviceId, after: { title, slug }, ip: actor.ip });
  invalidateSsrCatalogue();
  return (await getServiceById(serviceId))!;
 });
}

export async function updateService(serviceId: string, input: ServiceInput, actor: { id: string; name: string; ip?: string }) {
 return tx(async()=>{
  const existing = await getServiceById(serviceId);
  if (!existing) throw notFound('خدمت یافت نشد.');

  if (input.categoryId) {
    const cat = await one('SELECT id FROM service_categories WHERE id = ?', [input.categoryId]);
    if (!cat) throw badRequest('دسته‌بندی انتخابی وجود ندارد.');
  }

  const title = input.title !== undefined ? String(input.title).trim() : existing.title;
  const summary = input.summary !== undefined ? String(input.summary) : existing.summary;
  const description = input.description !== undefined ? String(input.description) : existing.description;
  const tags = input.tags !== undefined ? input.tags.map(String).filter(Boolean) : existing.tags;
  const seo = input.seo !== undefined ? normalizeServiceSeo(input.seo) : (existing.seo ?? DEFAULT_SERVICE_SEO);
  const guide = input.guide !== undefined ? normalizeServiceGuide(input.guide) : (existing.guide ?? DEFAULT_SERVICE_GUIDE);
  const searchText = normalizePersian([title, summary, description, ...tags, seo.metaTitle, seo.h1Title, seo.focusKeyword, ...seo.keywords, seo.aiSummary, ...seo.faq.map((f) => f.question)].filter(Boolean).join(' '));
  const estimatedMinutes = durationMinutes(input.estimatedMinutes, input.estimatedDays, existing.estimatedMinutes);

  await run(
    `UPDATE services SET
      category_id = ?, title = ?, summary = ?, description = ?, image = ?, icon = ?,
      form_schema = ?, documents = ?, workflow_steps = ?, base_fee = ?, discount_percent = ?,
      estimated_days = ?, estimated_minutes = ?, payment_methods = ?, tags = ?, search_text = ?, contact_notice = ?,
      is_published = ?, accepting_requests = ?, sort_order = ?, needs_review = ?, updated_at = ?,
      has_external_costs = ?, external_costs_note = ?, external_cost_items = ?, requires_manager_approval = ?,
      seo_json = ?, guide_json = ?, requires_verification_code = ?
     WHERE id = ?`,
    [
      input.categoryId !== undefined ? input.categoryId : existing.categoryId,
      title, summary, description,
      input.image !== undefined ? input.image : existing.image,
      input.icon !== undefined ? input.icon : existing.icon,
      jsonStringify(input.form !== undefined ? validateFormSchema(input.form) : existing.form),
      jsonStringify(input.documents !== undefined ? validateDocuments(input.documents) : existing.documents),
      jsonStringify(input.workflow !== undefined ? validateWorkflow(input.workflow) : existing.workflow),
      input.baseFee !== undefined ? Math.max(0, Math.round(Number(input.baseFee))) : existing.baseFee,
      input.discountPercent !== undefined ? Math.min(100, Math.max(0, Number(input.discountPercent))) : existing.discountPercent,
      durationDays(estimatedMinutes), estimatedMinutes,
      jsonStringify(input.paymentMethods !== undefined ? normalizePaymentMethods(input.paymentMethods) : existing.paymentMethods),
      jsonStringify(tags), searchText,
      input.contactNotice !== undefined ? input.contactNotice : existing.contactNotice,
      input.isPublished !== undefined ? (input.isPublished ? 1 : 0) : (existing.isPublished ? 1 : 0),
      input.acceptingRequests !== undefined ? (input.acceptingRequests ? 1 : 0) : (existing.acceptingRequests ? 1 : 0),
      input.sortOrder !== undefined ? Number(input.sortOrder) : existing.sortOrder,
      input.needsReview !== undefined ? (input.needsReview ? 1 : 0) : (existing.needsReview ? 1 : 0),
      nowIso(),
      input.hasExternalCosts !== undefined ? (input.hasExternalCosts ? 1 : 0) : (existing.hasExternalCosts ? 1 : 0),
      input.externalCostsNote !== undefined ? (input.externalCostsNote?.trim() || null) : existing.externalCostsNote,
      jsonStringify(input.externalCostItems !== undefined ? validateExternalCostItems(input.externalCostItems) : existing.externalCostItems),
      input.requiresManagerApproval !== undefined ? (input.requiresManagerApproval ? 1 : 0) : (existing.requiresManagerApproval ? 1 : 0),
      jsonStringify(seo),
      jsonStringify(guide),
      input.requiresVerificationCode !== undefined ? (input.requiresVerificationCode ? 1 : 0) : (existing.requiresVerificationCode ? 1 : 0),
      serviceId,
    ],
  );

  await updateServicePolicy(serviceId, input);
  await registerFieldsFromService(
    input.form !== undefined ? validateFormSchema(input.form) : existing.form,
    actor,
  );
  await writeAudit({
    actorId: actor.id, actorName: actor.name, action: 'service.update', entityType: 'service', entityId: serviceId,
    before: { title: existing.title, baseFee: existing.baseFee, isPublished: existing.isPublished },
    after: { title, baseFee: input.baseFee ?? existing.baseFee, isPublished: input.isPublished ?? existing.isPublished },
    ip: actor.ip,
  });
  invalidateSsrCatalogue();
  return (await getServiceById(serviceId))!;
 });
}

export async function archiveService(serviceId: string, actor: { id: string; name: string }) {
  const existing = await getServiceById(serviceId);
  if (!existing) throw notFound('خدمت یافت نشد.');
  const activeRequests = await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM requests WHERE service_id = ? AND status NOT IN ('completed','cancelled','rejected')`, [serviceId],
  );
  if (Number(activeRequests?.c ?? 0) > 0) {
    throw conflict('این خدمت دارای پرونده فعال است. ابتدا پرونده‌ها را تعیین تکلیف کنید.');
  }
  await run('UPDATE services SET archived_at = ?, is_published = 0, accepting_requests = 0, updated_at = ? WHERE id = ?', [nowIso(), nowIso(), serviceId]);
  await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'service.archive', entityType: 'service', entityId: serviceId });
  invalidateSsrCatalogue();
}

export async function serviceStaffIds(serviceId: string): Promise<string[]> {
  const rows = await q<{ user_id: string }>('SELECT user_id FROM service_staff WHERE service_id = ? ORDER BY priority ASC', [serviceId]);
  return rows.map((r) => r.user_id);
}

/* --------------------------- categories mutation -------------------------- */

export async function createCategory(input: { title: string; description?: string; icon?: string; color?: string; image?: string; sortOrder?: number }, actor: { id: string; name: string }) {
  const title = String(input.title ?? '').trim();
  if (title.length < 2) throw badRequest('عنوان دسته‌بندی الزامی است.');
  let slug = slugify(title);
  if (await one('SELECT id FROM service_categories WHERE slug = ?', [slug])) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
  const categoryId = id('cat');
  const ts = nowIso();
  await run(
    `INSERT INTO service_categories (id, slug, title, description, icon, color, image, sort_order, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [categoryId, slug, title, input.description ?? null, input.icon ?? 'folder', input.color ?? '#1d4ed8', input.image ?? null, Number(input.sortOrder ?? 999), ts, ts],
  );
  await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'category.create', entityType: 'category', entityId: categoryId, after: { title } });
  invalidateSsrCatalogue();
  return categoryId;
}

export async function updateCategory(categoryId: string, input: Record<string, unknown>, actor: { id: string; name: string }) {
  const existing = await one('SELECT * FROM service_categories WHERE id = ?', [categoryId]);
  if (!existing) throw notFound('دسته‌بندی یافت نشد.');
  await run(
    `UPDATE service_categories SET title = ?, description = ?, icon = ?, color = ?, image = ?, sort_order = ?, is_active = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.title !== undefined ? String(input.title) : existing.title,
      input.description !== undefined ? String(input.description) : existing.description,
      input.icon !== undefined ? String(input.icon) : existing.icon,
      input.color !== undefined ? String(input.color) : existing.color,
      input.image !== undefined ? String(input.image) : existing.image,
      input.sortOrder !== undefined ? Number(input.sortOrder) : existing.sort_order,
      input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active,
      nowIso(), categoryId,
    ],
  );
  await writeAudit({ actorId: actor.id, actorName: actor.name, action: 'category.update', entityType: 'category', entityId: categoryId });
  invalidateSsrCatalogue();
}

/* ------------------------------ custom services --------------------------- */

export interface CustomServiceInput {
  customerId: string;
  title: string;
  description: string;
  summary?: string;
  coverage?: string;
  cityIds?: string[];
  urgentEnabled?: boolean;
  urgentPercent?: number;
  urgentDays?: number;
  urgentCapacity?: number;
  baseFee: number;
  discountPercent?: number;
  documents?: { key?: string; title: string; required: boolean; note?: string }[];
  workflow?: WorkflowStep[];
  form?: FormField[];
  estimatedMinutes?: number;
  estimatedDays?: number;
  createInvoice?: boolean;
  hasExternalCosts?: boolean;
  requiresManagerApproval?: boolean;
  requiresVerificationCode?: boolean;
  externalCostsNote?: string | null;
  externalCostItems?: ExternalCostItem[];
}

export async function createCustomService(input: CustomServiceInput, actor: { id: string; name: string; ip?: string }) {
  if (!(await getBool('services.allow_custom_services'))) {
    throw badRequest('ایجاد خدمت اختصاصی در تنظیمات سامانه غیرفعال است.');
  }
  const customer = await one('SELECT id, full_name FROM users WHERE id = ? AND kind = ?', [input.customerId, 'customer']);
  if (!customer) throw badRequest('مشتری انتخابی وجود ندارد.');

  const title = String(input.title ?? '').trim();
  if (title.length < 3) throw badRequest('عنوان خدمت اختصاصی الزامی است.');
  if (!input.description || String(input.description).trim().length < 10) {
    throw badRequest('شرح خدمت اختصاصی باید کامل باشد.');
  }
  const fee = Math.max(0, Math.round(Number(input.baseFee ?? 0)));
  const discount = Math.min(100, Math.max(0, Number(input.discountPercent ?? 0)));
  const estimatedMinutes = durationMinutes(input.estimatedMinutes, input.estimatedDays, 60);
  const ts = nowIso();
  const serviceId = id('svc');
  const slug = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  await run(
    `INSERT INTO services (id, category_id, slug, title, summary, description, image, icon, form_schema, documents,
      workflow_steps, base_fee, discount_percent, estimated_days, estimated_minutes, payment_methods, tags, search_text, contact_notice,
      is_published, accepting_requests, is_custom, owner_customer_id, created_by, sort_order, needs_review, created_at, updated_at,
      has_external_costs, external_costs_note, external_cost_items, requires_manager_approval, requires_verification_code)
     VALUES (?, NULL, ?, ?, ?, ?, NULL, 'sparkles', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 0, 1, 1, ?, ?, 9999, 0, ?, ?, ?, ?, ?, ?, ?)`,
    [
      serviceId, slug, title, input.summary ?? title.slice(0, 120), input.description,
      jsonStringify(validateFormSchema(input.form)), jsonStringify(validateDocuments(input.documents)),
      jsonStringify(validateWorkflow(input.workflow)), fee, discount,
      durationDays(estimatedMinutes), estimatedMinutes, jsonStringify(normalizePaymentMethods(null)),
      normalizePersian([title, input.description].join(' ')),
      'این خدمت اختصاصی برای شما تعریف شده است.', input.customerId, actor.id, ts, ts,
      input.hasExternalCosts ? 1 : 0, input.externalCostsNote?.trim() || null,
      jsonStringify(validateExternalCostItems(input.externalCostItems)),
      input.requiresManagerApproval ? 1 : 0,
      input.requiresVerificationCode ? 1 : 0,
    ],
  );

  const urgentMinutes = urgentDurationFor(estimatedMinutes);
  await run('UPDATE services SET urgent_enabled=1, urgent_percent=30, urgent_days=1, urgent_minutes=?, urgent_capacity=5 WHERE id=?', [urgentMinutes, serviceId]);

  await writeAudit({
    actorId: actor.id, actorName: actor.name, action: 'service.create_custom', entityType: 'service',
    entityId: serviceId, after: { title, customerId: input.customerId, fee }, ip: actor.ip,
  });

  return (await getServiceById(serviceId))!;
}

async function updateServicePolicy(serviceId: string, input: ServiceInput) {
 const current = await one<any>('SELECT * FROM services WHERE id=?',[serviceId]);
 const cityIds = input.cityIds ?? (await q<any>('SELECT city_id FROM service_cities WHERE service_id=?',[serviceId])).map(r=>r.city_id);
 if ((input.coverage ?? current.coverage) === 'cities' && !cityIds.length) throw badRequest('حداقل یک شهر مجاز انتخاب کنید.');
 for (const city of cityIds) if (!await one('SELECT id FROM cities WHERE id=? AND is_active=1',[city])) throw badRequest('شهر نامعتبر است.');
 const service = await one<{ estimated_minutes: number }>('SELECT estimated_minutes FROM services WHERE id = ?', [serviceId]);
 const urgentMinutes = durationMinutes(input.urgentMinutes, undefined, urgentDurationFor(Number(service?.estimated_minutes ?? 60)), MIN_URGENT_MINUTES, MAX_URGENT_MINUTES, 'مدت فوری');
 await run('UPDATE services SET coverage=?, urgent_enabled=1,urgent_percent=30,urgent_days=1,urgent_minutes=?,urgent_capacity=5 WHERE id=?',[
 input.coverage ?? current.coverage,urgentMinutes,serviceId]);
 if(input.cityIds) {
  await run('DELETE FROM service_cities WHERE service_id=?',[serviceId]);
  for(const city of cityIds) await run('INSERT INTO service_cities(service_id,city_id) VALUES(?,?)',[serviceId,city]);
 }
}
