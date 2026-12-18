import { INDIVIDUAL_SERVICE_ARTWORK } from './default-artwork.js';
import { one, q, run, nowIso, jsonStringify, jsonParse } from '../../db/index.js';
import { id, hashPassword, verifyPassword } from '../../lib/crypto.js';
import { DEFAULT_ROLES, allPermissions } from '../../lib/permissions.js';
import { ensureSettingDefaults } from '../settings/service.js';
import { SEED_CATEGORIES, SEED_SERVICES, SEED_EXPENSE_CATEGORIES } from './seed-data.js';
import { SEED_SERVICE_SEO } from './seo/index.js';
import { announceTimedServiceCreated, statusFor } from './timed-services.js';
import { TIMED_DEADLINE_WINDOWS } from './seed-new/timed-deadline-services.js';
import { normalizeServiceGuide, type ServiceGuide } from './service.js';
import { DEFAULT_SERVICE_ICONS } from './default-icons.js';

export interface SeedOptions {
  withDemo?: boolean;
  admin?: { username: string; password: string; fullName?: string; mobile?: string };
  log?: (msg: string) => void;
}

async function upsertRoles(log: (m: string) => void) {
  const ts = nowIso();
  let created = 0;
  for (const role of DEFAULT_ROLES) {
    const existing = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', [role.code]);
    const permissions = jsonStringify(role.permissions === '*' ? '*' : allPermissions().filter((p) => (role.permissions as string[]).includes(p)));
    if (existing) {
      // keep administrator edits, only refresh name/description for system roles
      await run('UPDATE roles SET name = ?, description = ?, is_system = 1 WHERE id = ?', [role.name, role.description, existing.id]);
      continue;
    }
    await run(
      'INSERT INTO roles (id, code, name, description, is_system, permissions, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      [id('role'), role.code, role.name, role.description, permissions, ts, ts],
    );
    created += 1;
  }
  if (created) log(`roles: ${created} created`);
}

async function buildSearchText(title: string, summary: string, description: string, tags: string[], seo?: any) {
  const seoKeywords = Array.isArray(seo?.keywords) ? seo.keywords : [];
  const faqQuestions = Array.isArray(seo?.faq) ? seo.faq.map((f: any) => f?.question || '') : [];
  return [title, summary, description, ...tags, seo?.focusKeyword || '', seo?.metaTitle || '', seo?.metaDescription || '', seo?.aiSummary || '', ...seoKeywords, ...faqQuestions].filter(Boolean).join(' ').toLowerCase();
}

/**
 * The seeded «راهنمای خدمت» of a service, derived from facts the catalogue
 * already holds. Every word is grounded: the title, the documents the office
 * listed, the workflow it runs and the fee it charges. A service whose manager
 * later edits the guide keeps their text — seeding never rewrites a row.
 */
export function seedGuideFor(svc: (typeof SEED_SERVICES)[number]): ServiceGuide {
  const documents = Array.isArray(svc.documents) ? svc.documents : [];
  const requiredDocs = documents.filter((doc: any) => doc.required).map((doc: any) => String(doc.title));
  const optionalDocs = documents.filter((doc: any) => !doc.required).map((doc: any) => String(doc.title));
  const prepare = [
    ...(requiredDocs.length ? [`مدارک الزامی: ${requiredDocs.join('، ')}`] : []),
    ...(optionalDocs.length ? [`مدارک کمکی (اختیاری): ${optionalDocs.join('، ')}`] : []),
    'تصویر یا اسکن مدارک باید خوانا و کامل باشد؛ در صورت نیاز از پشت و روی کارت عکس بگیرید.',
  ];
  const steps = (Array.isArray(svc.workflow) ? svc.workflow : [])
    .map((step: any) => ({ title: String(step.title ?? '').trim(), ...(step.description ? { description: String(step.description).trim() } : {}) }))
    .filter((step) => step.title);
  const feeNote = svc.baseFee > 0
    ? 'هزینهٔ اعلام‌شده حق‌الزحمهٔ دفتر است.'
    : 'هزینهٔ این خدمت توافقی است و پیش از شروع کار توسط کارشناس اعلام می‌شود.';
  const days = Number(svc.estimatedDays) > 0 ? Number(svc.estimatedDays) : 1;
  return normalizeServiceGuide({
    intro: `${svc.title}: ${svc.summary}\n\n${svc.description}`,
    whoCanApply: [],
    prepare,
    steps,
    tips: [
      'پیش از ثبت، شمارهٔ تماس و اطلاعات هویتی خود را در پروفایل کامل کنید تا کمبود اطلاعات روند کار را کند نکند.',
      'پس از ثبت، وضعیت پرونده و هر درخواست مدرک را در بخش «درخواست‌های من» پیگیری کنید.',
    ],
    warnings: [],
    durationNote: `زمان تقریبی انجام این خدمت حدود ${days} روز کاری است و با انتخاب «انجام فوری» می‌توانید مدت آن را کوتاه‌تر کنید.`,
    costNote: feeNote,
  });
}

/**
 * Attach the «مهلت‌های مهم» rail windows to their catalogue services.
 *
 * Insert-only: once a window exists it belongs to the administrator, so a
 * re-seed never clobbers dates the office moved. A window that is still open
 * (or yet to start) announces itself to every customer on first install —
 * that is the whole point of a limited opportunity — while windows that are
 * already over are kept silent and only display in the rail's history.
 */
async function syncTimedDeadlineServices(log: (m: string) => void = () => undefined) {
  const ts = nowIso();
  let windows = 0;
  for (const window of TIMED_DEADLINE_WINDOWS) {
    const service = await one<{ id: string }>('SELECT id FROM services WHERE slug = ?', [window.slug]);
    if (!service) continue;
    const existing = await one('SELECT service_id FROM timed_services WHERE service_id = ?', [service.id]);
    if (existing) continue;
    await run(
      `INSERT INTO timed_services (service_id, enabled, display_title, short_description, full_description,
        starts_at, ends_at, display_order, priority, show_web, show_app, show_before_start, show_after_end,
        image_url, icon_url, action_label, status_text, timer_format, appearance_json,
        web_image_url, app_image_url, source_url, source_title, verified_at, verification_status,
        is_test_data, created_at, updated_at)
       VALUES (?, 1, ?, ?, '', ?, ?, ?, ?, 1, 1, 1, 1, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 0, ?, ?)
       ON CONFLICT(service_id) DO NOTHING`,
      [
        service.id, window.title, window.shortDescription, window.startsAt, window.endsAt, window.order, window.priority,
        window.image, window.actionLabel, window.statusText, window.timerFormat, JSON.stringify(window.appearance),
        window.image, window.image, window.sourceUrl, window.sourceTitle, ts, ts, ts,
      ],
    );
    windows += 1;
    const status = statusFor({ starts_at: window.startsAt, ends_at: window.endsAt });
    if (status === 'active' || status === 'scheduled') {
      await announceTimedServiceCreated({
        serviceId: service.id, slug: window.slug, title: window.title,
        startsAt: window.startsAt, endsAt: window.endsAt, status,
      });
    }
  }
  if (windows) log(`catalogue: ${windows} timed deadline windows attached`);
}

export async function seedCatalog(log: (m: string) => void = () => undefined) {
  const ts = nowIso();
  let categories = 0;
  let services = 0;
  const categoryIds = new Map<string, string>();

  for (const [index, cat] of SEED_CATEGORIES.entries()) {
    const existing = await one<{ id: string }>('SELECT id FROM service_categories WHERE slug = ?', [cat.slug]);
    if (existing) {
      // Existing categories belong to the administrator: never overwrite them.
      categoryIds.set(cat.slug, existing.id);
      continue;
    }
    const cid = id('cat');
    await run(
      `INSERT INTO service_categories (id, slug, title, description, icon, color, image, sort_order, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [cid, cat.slug, cat.title, cat.description, cat.icon, cat.color, cat.image, index, ts, ts],
    );
    categoryIds.set(cat.slug, cid);
    categories += 1;
  }

  for (const [index, svc] of SEED_SERVICES.entries()) {
    const categoryId = categoryIds.get(svc.category) ?? null;
    // The authored SEO blocks in catalog/seo/ are the single source of truth;
    // the three inline objects in seed-data.ts are legacy defaults kept only as
    // a fingerprint for `backfillServiceSeo` to recognise untouched installs.
    const seo: unknown = SEED_SERVICE_SEO[svc.slug] ?? svc.seo ?? {};
    const existing = await one<{ id: string; seo_json?: string | null }>('SELECT id, seo_json FROM services WHERE slug = ?', [svc.slug]);
    if (existing) {
      // Never overwrite admin edits; only refresh the search index so new tags
      // are findable. A row that already carries its own SEO block (authored at
      // seeding or edited in the admin panel) is indexed from that block, not
      // from the seed, so custom keywords keep matching after a restart.
      const storedSeo = jsonParse<Record<string, unknown> | null>(existing.seo_json, null);
      const indexSeo = storedSeo && typeof storedSeo === 'object' && !Array.isArray(storedSeo) && Object.keys(storedSeo).length > 0
        ? storedSeo
        : seo;
      const searchText = await buildSearchText(svc.title, svc.summary, svc.description, svc.tags, indexSeo);
      await run('UPDATE services SET search_text = ? WHERE id = ?', [searchText, existing.id]);
      continue;
    }
    const searchText = await buildSearchText(svc.title, svc.summary, svc.description, svc.tags, seo);
    // Services whose real-world flow typically includes a per-person
    // organization fee (insurance premium, tax, duties, fines…) start with
    // the external-costs warning on; managers can toggle it per service.
    const externalCostKeywords = ['بیمه', 'مالیات', 'عوارض', 'خلافی', 'پلاک', 'گذرنامه', 'ویزا'];
    const hasExternalCosts = externalCostKeywords.some((word) => svc.title.includes(word)) ? 1 : 0;
    await run(
      `INSERT INTO services (id, category_id, slug, title, summary, description, icon, image, form_schema, documents,
        workflow_steps, base_fee, discount_percent, estimated_days, estimated_minutes, urgent_enabled, urgent_percent, urgent_days, urgent_minutes, urgent_capacity, payment_methods, tags, search_text,
        contact_notice, is_published, accepting_requests, is_custom, sort_order, needs_review, created_at, updated_at, has_external_costs, seo_json, guide_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id('svc'), categoryId, svc.slug, svc.title, svc.summary, svc.description, DEFAULT_SERVICE_ICONS[svc.slug] ?? svc.icon,
        INDIVIDUAL_SERVICE_ARTWORK[svc.slug]?.image ?? SEED_CATEGORIES.find((category) => category.slug === svc.category)?.image?.replace('/images/categories/', '/images/services/').replace(/\.svg$/, '.png') ?? null,
        jsonStringify(svc.form), jsonStringify(svc.documents), jsonStringify(svc.workflow),
        svc.baseFee, 0, svc.estimatedDays, Math.min(200, 60 + Math.max(0, Number(svc.estimatedDays) - 1) * 5), 1, 30, 1, Math.round(15 + ((Math.min(200, 60 + Math.max(0, Number(svc.estimatedDays) - 1) * 5) - 60) / 140) * 15), 5, jsonStringify(svc.paymentMethods ?? ['online', 'wallet']),
        jsonStringify(svc.tags), searchText,
        svc.contactNotice ?? '',
        1, 1, 0, index, 0, ts, ts, hasExternalCosts, jsonStringify(seo), jsonStringify(seedGuideFor(svc)),
      ],
    );
    services += 1;
  }

  const expenseCount = await one<{ c: number }>('SELECT COUNT(*) AS c FROM expense_categories');
  if (Number(expenseCount?.c ?? 0) === 0) {
    for (const [index, title] of SEED_EXPENSE_CATEGORIES.entries()) {
      await run('INSERT INTO expense_categories (id, title, sort_order, is_active, created_at) VALUES (?, ?, ?, 1, ?)', [id('exc'), title, index, ts]);
    }
  }

  for (const svc of SEED_SERVICES) {
    const row = await one<{ id: string }>('SELECT id FROM services WHERE slug = ?', [svc.slug]);
    if (!row) continue;
    const rule = await one<{ id: string }>('SELECT id FROM assignment_rules WHERE service_id = ?', [row.id]);
    if (!rule) {
      await run(
        `INSERT INTO assignment_rules (id, service_id, strategy, staff_ids, max_load, fallback, is_active, created_at, updated_at)
         VALUES (?, ?, 'least_loaded', '[]', 0, 'queue', 1, ?, ?)`,
        [id('rule'), row.id, ts, ts],
      );
    }
  }

  log(`catalogue: ${categories} categories, ${services} services created`);
  await syncTimedDeadlineServices(log);
  return { categories, services };
}

/** Creates the first super admin if no admin account exists. */
export async function ensureAdmin(admin: SeedOptions['admin'] = undefined, log: (m: string) => void = () => undefined) {
  if (!admin?.username || !admin?.password) return null;
  const existing = await one<{ id: string }>('SELECT id FROM users WHERE kind = ?', ['admin']);
  if (existing) return null;

  let role = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['super_admin']);
  if (!role) {
    await upsertRoles(log);
    role = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['super_admin']);
  }
  if (!role) throw new Error('super_admin role is missing; run the role seed first');

  const ts = nowIso();
  const userId = id('usr');
  await run(
    `INSERT INTO users (id, kind, role_id, mobile, email, username, password_hash, full_name, status, must_change_password, created_at, updated_at)
     VALUES (?, 'admin', ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`,
    [
      userId, role.id, admin.mobile ?? null, null, admin.username.toLowerCase(),
      await hashPassword(admin.password), admin.fullName ?? 'مدیر سامانه', ts, ts,
    ],
  );
  log('admin: initial account created');
  return userId;
}

export type InstallerAdminStatus = 'created' | 'updated' | 'verified' | 'conflict';

/**
 * Installer-grade admin provisioning (used by `create-admin --upsert`).
 *
 * Unlike ensureAdmin — which only ever creates the very first admin — this
 * guarantees that the exact account the installer operator typed can log in
 * when the installation finishes:
 *   - no account with that username → create it as super_admin (even when
 *     another admin already exists);
 *   - account exists and the supplied password already matches → 'verified'
 *     (role/active state normalized, password untouched);
 *   - account exists with a different password → reset the password to the
 *     supplied one, reactivate, clear lockout, revoke sessions ('updated').
 *     Safe because the only callers are installer CLIs run by the machine
 *     owner, who already has full database access;
 *   - username belongs to a non-admin account → 'conflict' (a staff/customer
 *     account is never silently promoted to super admin).
 */
export async function upsertInstallerAdmin(
  admin: { username: string; password: string; fullName?: string; mobile?: string },
  log: (m: string) => void = () => undefined,
): Promise<{ status: InstallerAdminStatus; userId: string | null }> {
  const role = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['super_admin']);
  if (!role) throw new Error('super_admin role is missing; run the role seed first');
  const username = admin.username.toLowerCase();
  const existing = await one<{
    id: string; kind: string; status: string; role_id: string | null; password_hash: string | null;
  }>(
    'SELECT id, kind, status, role_id, password_hash FROM users WHERE LOWER(username) = ?',
    [username],
  );
  const ts = nowIso();
  if (existing) {
    if (existing.kind !== 'admin') return { status: 'conflict', userId: existing.id };
    if (await verifyPassword(admin.password, existing.password_hash)) {
      if (existing.status !== 'active' || existing.role_id !== role.id) {
        await run(
          "UPDATE users SET status = 'active', role_id = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
          [role.id, ts, existing.id],
        );
      }
      log('admin: existing account verified');
      return { status: 'verified', userId: existing.id };
    }
    await run(
      `UPDATE users SET password_hash = ?, role_id = ?, status = 'active', must_change_password = 0,
       failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?`,
      [await hashPassword(admin.password), role.id, ts, existing.id],
    );
    await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [ts, existing.id]);
    log('admin: existing account password reset by installer');
    return { status: 'updated', userId: existing.id };
  }

  const userId = id('usr');
  const passwordHash = await hashPassword(admin.password);
  const insert = (mobile: string | null) => run(
    `INSERT INTO users (id, kind, role_id, mobile, email, username, password_hash, full_name, status, must_change_password, created_at, updated_at)
     VALUES (?, 'admin', ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)`,
    [userId, role.id, mobile, null, username, passwordHash, admin.fullName ?? 'مدیر سامانه', ts, ts],
  );
  try {
    await insert(admin.mobile ?? null);
  } catch (error) {
    const message = String((error as Error)?.message ?? error);
    if (!admin.mobile || !/unique|duplicate/i.test(message)) throw error;
    // (kind, mobile) is unique: another admin already owns this mobile.
    log('admin: mobile already belongs to another admin; creating without mobile');
    await insert(null);
  }
  log('admin: initial account created');
  return { status: 'created', userId };
}

/** Demo data for local evaluation and screenshots. Never enabled in production by default. */
export async function seedDemo(log: (m: string) => void = () => undefined) {
  const existing = await one<{ c: number }>('SELECT COUNT(*) AS c FROM requests');
  if (Number(existing?.c ?? 0) > 0) {
    log('demo: data already present, skipped');
    return;
  }
  const ts = nowIso();
  const adminRole = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['super_admin']);
  const staffRole = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['service_expert']);
  const opsRole = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['operator']);
  const accountantRole = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['accountant']);

  const demoUsers = [
    { key: 'staff1', kind: 'staff', role: staffRole?.id, name: 'سارا محمدی', mobile: '09120000001', username: 'sara', code: 'EMP-1001', specialty: 'insurance-health' },
    { key: 'staff2', kind: 'staff', role: staffRole?.id, name: 'رضا کریمی', mobile: '09120000002', username: 'reza', code: 'EMP-1002', specialty: 'companies-institutions' },
    { key: 'staff3', kind: 'staff', role: opsRole?.id, name: 'مریم احمدی', mobile: '09120000003', username: 'maryam', code: 'EMP-1003', specialty: 'subsidy-welfare' },
    { key: 'acc', kind: 'staff', role: accountantRole?.id, name: 'حسین نوری', mobile: '09120000004', username: 'hesam', code: 'EMP-1004', specialty: '' },
  ] as const;

  const staffIds: Record<string, string> = {};
  for (const user of demoUsers) {
    const uid = id('usr');
    await run(
      `INSERT INTO users (id, kind, role_id, mobile, username, password_hash, full_name, status, created_at, updated_at)
       VALUES (?, 'staff', ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [uid, user.role ?? null, user.mobile, user.username, await hashPassword('Demo@12345'), user.name, ts, ts],
    );
    await run(
      `INSERT INTO staff_profiles (user_id, employee_code, position, specialties, max_active_cases, accepts_new_cases, created_at, updated_at)
       VALUES (?, ?, 'کارشناس خدمات', ?, 20, 1, ?, ?)`,
      [uid, user.code, jsonStringify(user.specialty ? [user.specialty] : []), ts, ts],
    );
    staffIds[user.key] = uid;
  }

  const customers = [
    { name: 'علی رضایی', mobile: '09121000001' },
    { name: 'زهرا کاظمی', mobile: '09121000002' },
    { name: 'محمد حسینی', mobile: '09121000003' },
  ];
  const customerIds: string[] = [];
  for (const c of customers) {
    const uid = id('usr');
    await run(
      `INSERT INTO users (id, kind, mobile, mobile_verified, full_name, status, created_at, updated_at)
       VALUES (?, 'customer', ?, 1, ?, 'active', ?, ?)`,
      [uid, c.mobile, c.name, ts, ts],
    );
    await run('INSERT INTO customer_profiles (user_id, city, extra, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [uid, 'تهران', '{}', ts, ts]);
    customerIds.push(uid);
  }

  const services = await q<{ id: string; title: string; base_fee: number; workflow_steps: string }>('SELECT id, title, base_fee, workflow_steps FROM services ORDER BY sort_order LIMIT 6');
  const statuses = ['new', 'in_progress', 'waiting_customer', 'in_progress', 'completed'];

  for (let i = 0; i < 12; i += 1) {
    const svc = services[i % services.length];
    if (!svc) break;
    const customer = customerIds[i % customerIds.length];
    const staffId = staffIds[['staff1', 'staff2', 'staff3'][i % 3] as keyof typeof staffIds];
    const status = statuses[i % statuses.length];
    const requestId = id('req');
    const total = Number(svc.base_fee);
    const paid = status === 'completed' ? total : 0;
    const createdAt = new Date(Date.now() - i * 36_00_000).toISOString();
    await run(
      `INSERT INTO requests (id, tracking_code, customer_id, service_id, assigned_to, status, priority, form_data, snapshot,
        fee, discount, total, payment_method, payment_status, current_step, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'online', ?, 1, ?, ?)`,
      [
        requestId, `PK-${1400 + i}`, customer, svc.id, staffId, status, i % 4 === 0 ? 'high' : 'normal',
        jsonStringify({ full_name: customers[i % customers.length].name }), jsonStringify({ serviceTitle: svc.title }),
        total, total, paid > 0 ? 'paid' : 'unpaid', createdAt, createdAt,
      ],
    );
    await run(
      `INSERT INTO request_events (id, request_id, type, message, to_status, created_at) VALUES (?, ?, 'created', 'درخواست ثبت شد.', 'new', ?)`,
      [id('evt'), requestId, createdAt],
    );
    if (status !== 'new') {
      await run(
        `INSERT INTO request_events (id, request_id, type, message, from_status, to_status, created_at)
         VALUES (?, ?, 'status', 'وضعیت پرونده به‌روزرسانی شد.', 'new', ?, ?)`,
        [id('evt'), requestId, status, new Date(Date.now() - i * 1800_000).toISOString()],
      );
    }
  }

  // demo shifts for the current week
  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  for (const key of ['staff1', 'staff2', 'staff3']) {
    for (let d = 0; d < 5; d += 1) {
      const day = new Date(weekStart.getTime() + d * 86_400_000);
      const date = day.toISOString().slice(0, 10);
      await run(
        `INSERT INTO shifts (id, user_id, shift_date, start_time, end_time, status, created_at, updated_at)
         VALUES (?, ?, ?, '08:00', '16:00', 'scheduled', ?, ?)`,
        [id('shf'), staffIds[key], date, ts, ts],
      );
    }
  }

  log('demo: staff, customers, requests and shifts created');
}

export async function runSeed(options: SeedOptions = {}) {
  const log = options.log ?? (() => undefined);
  await ensureSettingDefaults();
  await upsertRoles(log);
  await seedCatalog(log);
  // Same one-shot repair the production boot runs: rows seeded before the
  // authored SEO blocks existed receive them here too.
  const { backfillServiceSeo, backfillServiceGuide } = await import('./service.js');
  await backfillServiceSeo(log);
  await backfillServiceGuide(log);
  const adminId = await ensureAdmin(options.admin, log);
  if (options.withDemo) await seedDemo(log);
  return { adminId };
}

export { upsertRolesOnly, adminRoleId, syncSystemRolePermissions };

/**
 * New permission sets are merged into the system roles once, guarded by a
 * version marker, so existing installs keep their edited roles:
 *   v2 → wallet / monitoring / logs / alerts  (1.3.0)
 *   v3 → payroll.withdraw / payroll.approve   (1.4.0)
 *   v4 → support / discounts / backup.restore (1.5.0)
 *   v5 → app.manage on the manager role   (1.13.0)
 * Permissions an administrator removed earlier are not re-created.
 *
 * v5 exists because the Android-app screen was reachable only by super admins:
 * its endpoints require `app.manage`, which no other shipped role granted. An
 * office whose day-to-day account is the manager saw the banners tab, opened
 * the editor and watched «ذخیره» do nothing — the list and the targets had both
 * been swallowed by a `.catch()` that turned the 403 into an empty array, so
 * the service picker was empty and the save button stayed disabled with no
 * explanation. The permission belongs with the role that already runs
 * services, content and reports.
 */
const PERMISSIONS_VERSION = 6;
async function syncSystemRolePermissions() {
  const marker = await one<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['system.permissions_version']);
  const current = Number(marker?.value ?? 1);
  if (current >= PERMISSIONS_VERSION) return 0;
  const roles = await q<any>('SELECT * FROM roles WHERE is_system = 1');
  const defaults = new Map(DEFAULT_ROLES.map((role) => [role.code, role]));
  const available = allPermissions();
  let changed = 0;
  for (const role of roles) {
    if (role.permissions === '*' || !role.permissions) continue;
    const target = defaults.get(role.code);
    if (!target || target.permissions === '*') continue;
    const currentPermissions = jsonParse<string[]>(role.permissions, []);
    const additions = (target.permissions as string[]).filter((p) => !currentPermissions.includes(p));
    const merged = [...new Set([...currentPermissions, ...additions])].filter((p) => (available as string[]).includes(p));
    if (merged.length === currentPermissions.length && !additions.length) continue;
    await run('UPDATE roles SET permissions = ?, updated_at = ? WHERE id = ?', [jsonStringify(merged), nowIso(), role.id]);
    changed += 1;
  }
  const ts = nowIso();
  await run(
    `INSERT INTO settings (key, value, group_name, is_secret, updated_at) VALUES (?, ?, 'maintenance', 0, ?)
     ON CONFLICT(key) DO UPDATE SET value = ?, updated_at = ?`,
    ['system.permissions_version', String(PERMISSIONS_VERSION), ts, String(PERMISSIONS_VERSION), ts],
  );
  return changed;
}
async function upsertRolesOnly() { await upsertRoles(() => undefined); }
async function adminRoleId(): Promise<string | null> {
  const row = await one<{ id: string }>('SELECT id FROM roles WHERE code = ?', ['super_admin']);
  return row?.id ?? null;
}
