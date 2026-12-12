import { technicalCase, technicalStats } from '../lib/technical-privacy.js';
import { officeScope } from '../lib/scope.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { created, ok, pagination } from '../http/respond.js';
import { one, q, run, nowIso } from '../db/index.js';
import { hashPassword, id } from '../lib/crypto.js';
import { hasPermission } from '../lib/permissions.js';
import { writeAudit } from '../modules/audit/service.js';
import { listRequests, requestStats } from '../modules/requests/service.js';
import { listInvoices } from '../modules/accounting/service.js';
import { normalizeMobile } from '../modules/sms/provider.js';
import { validatePasswordAgainstPolicy } from '../modules/auth/service.js';
import { listNotifications, markRead } from '../modules/notifications/service.js';
import { param } from '../http/params.js';
import { listCustomerDocuments } from '../modules/documents/service.js';
import { splitFullName } from '../modules/profiles/service.js';

export const customersRouter = Router();
customersRouter.use(requireAuth);

/* --------------------------- customer self service -------------------------- */

/** Notifications for the logged-in user (customer or staff). */
customersRouter.get('/me/notifications', asyncRoute(async (req, res) => {
  const result = await listNotifications(req.auth!.user.id, {
    unreadOnly: req.query.unread === 'true',
    limit: Number(req.query.limit ?? 30),
  });
  ok(res, result.items, { unread: result.unread });
}));

customersRouter.post('/me/notifications/read', asyncRoute(async (req, res) => {
  const body = z.object({ id: z.string().optional() }).parse(req.body ?? {});
  await markRead(req.auth!.user.id, body.id);
  ok(res, { message: 'اعلان‌ها خوانده شد.' });
}));

/** Reusable profile records (kept separately from submitted requests). */
/* --------------------------------- avatar --------------------------------- */

/**
 * The customer's face.
 *
 * The app shipped a picker that PUT a preset here, but these routes never
 * existed: every tap hit the 404 handler and showed "مسیر درخواستی وجود
 * ندارد", and nothing was stored. Both halves are needed -- `photoUrl` from an
 * uploaded image and `preset` for the 24 illustrations.
 */
const PRESET_COUNT = 24;

function avatarState(row: { avatar_preset: number | null; avatar_file_id: string | null } | null) {
  return {
    preset: Number(row?.avatar_preset ?? 0),
    photoUrl: row?.avatar_file_id ? `/api/files/${row.avatar_file_id}` : '',
    presetCount: PRESET_COUNT,
  };
}

async function readAvatar(userId: string) {
  return one<{ avatar_preset: number | null; avatar_file_id: string | null }>(
    'SELECT avatar_preset, avatar_file_id FROM users WHERE id = ?',
    [userId],
  );
}

customersRouter.get('/me/avatar', asyncRoute(async (req, res) => {
  ok(res, avatarState(await readAvatar(req.auth!.user.id)));
}));

customersRouter.put('/me/avatar/preset', asyncRoute(async (req, res) => {
  const body = z.object({
    preset: z.number().int().min(1).max(PRESET_COUNT),
    // Accepted so the client can say which set it is picking from, but not
    // stored: the account's gender belongs to the profile, not the avatar, and
    // a second copy here would be the one that goes stale.
    gender: z.enum(['male', 'female', '']).optional(),
  }).parse(req.body);

  const userId = req.auth!.user.id;
  // Choosing a preset clears any uploaded photo, otherwise the photo would keep
  // winning and the tap would look like it did nothing.
  await run('UPDATE users SET avatar_preset = ?, avatar_file_id = NULL, updated_at = ? WHERE id = ?',
    [body.preset, nowIso(), userId]);

  await writeAudit({
    actorId: userId, action: 'customer.avatar.preset', entityType: 'user', entityId: userId,
    after: { preset: body.preset },
  }).catch(() => undefined);
  ok(res, avatarState(await readAvatar(userId)));
}));

customersRouter.put('/me/avatar/photo', asyncRoute(async (req, res) => {
  const body = z.object({ fileId: z.string().min(4).max(80) }).parse(req.body);
  const userId = req.auth!.user.id;

  // Only a file this customer uploaded may become their face.
  const file = await one<{ id: string; owner_id: string | null }>(
    'SELECT id, owner_id FROM files WHERE id = ?', [body.fileId],
  ).catch(() => null);
  if (!file) throw notFound('فایل انتخاب‌شده پیدا نشد.');
  if (file.owner_id && file.owner_id !== userId) throw forbidden('این فایل متعلق به شما نیست.');

  await run('UPDATE users SET avatar_file_id = ?, updated_at = ? WHERE id = ?', [file.id, nowIso(), userId]);
  await writeAudit({
    actorId: userId, action: 'customer.avatar.photo', entityType: 'user', entityId: userId,
    after: { fileId: file.id },
  }).catch(() => undefined);
  ok(res, avatarState(await readAvatar(userId)));
}));

customersRouter.delete('/me/avatar/photo', asyncRoute(async (req, res) => {
  const userId = req.auth!.user.id;
  await run('UPDATE users SET avatar_file_id = NULL, updated_at = ? WHERE id = ?', [nowIso(), userId]);
  ok(res, avatarState(await readAvatar(userId)));
}));

customersRouter.get('/me/records', asyncRoute(async (req, res) => {
  const rows = await q<any>('SELECT * FROM customer_records WHERE customer_id = ? ORDER BY updated_at DESC', [req.auth!.user.id]);
  ok(res, rows.map((r) => ({ id: r.id, key: r.key, label: r.label, value: r.value, updatedAt: r.updated_at })));
}));

customersRouter.put('/me/records', asyncRoute(async (req, res) => {
  const body = z.object({
    records: z.array(z.object({
      key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/),
      label: z.string().max(120).optional(),
      value: z.string().max(2000),
    })).max(50),
  }).parse(req.body);

  for (const record of body.records) {
    const existing = await one<{ id: string }>('SELECT id FROM customer_records WHERE customer_id = ? AND key = ?', [req.auth!.user.id, record.key]);
    if (existing) {
      await run('UPDATE customer_records SET value = ?, label = ?, updated_at = ? WHERE id = ?', [record.value, record.label ?? null, nowIso(), existing.id]);
    } else {
      await run(
        'INSERT INTO customer_records (id, customer_id, key, label, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id('crec'), req.auth!.user.id, record.key, record.label ?? null, record.value, nowIso(), nowIso()],
      );
    }
  }
  ok(res, { message: 'اطلاعات ذخیره شد.' });
}));

/** Customer's own overview: requests, invoices, totals. */
customersRouter.get('/me/overview', asyncRoute(async (req, res) => {
  const customerId = req.auth!.user.id;
  const [requests, invoices, stats, notifications] = await Promise.all([
    listRequests({ customerId, pageSize: 5 }),
    listInvoices({ customerId, pageSize: 5 }),
    requestStats({ customerId }),
    listNotifications(customerId, { limit: 5 }),
  ]);
  const payments = await q<any>(
    `SELECT * FROM payments WHERE customer_id = ? ORDER BY created_at DESC LIMIT 5`, [customerId],
  );
  ok(res, {
    stats,
    recentRequests: requests.items,
    recentInvoices: invoices.items,
    recentPayments: payments.map((p) => ({
      id: p.id, amount: Number(p.amount), method: p.method, status: p.status, createdAt: p.created_at,
    })),
    notifications: notifications.items,
    unreadNotifications: notifications.unread,
  });
}));

/* ------------------------------ staff / admin ----------------------------- */

customersRouter.get('/', requirePermission('customers.view'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pagination(req, { pageSize: 25 });
  const where: string[] = [`u.kind = 'customer'`, `(u.is_anonymous IS NULL OR u.is_anonymous = 0)`];
  const args: any[] = [];
  if(!officeScope(req.auth!)){where.push('EXISTS(SELECT 1 FROM requests r WHERE r.customer_id=u.id AND r.assigned_to=?)');args.push(req.auth!.user.id)}
  if (typeof req.query.search === 'string' && req.query.search.trim()) {
    where.push('(u.full_name LIKE ? OR u.mobile LIKE ? OR u.national_id LIKE ?)');
    const s = `%${req.query.search.trim()}%`;
    args.push(s, s, s);
  }
  if (req.query.status === 'active' || req.query.status === 'pending' || req.query.status === 'suspended') {
    where.push('u.status = ?'); args.push(req.query.status);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const total = await one<{ c: number }>(`SELECT COUNT(*) AS c FROM users u ${clause}`, args);
  const rows = await q<any>(
    `SELECT u.*, p.city, p.province,
       (SELECT COUNT(*) FROM requests r WHERE r.customer_id = u.id) AS request_count,
       (SELECT COALESCE(SUM(i.total - i.paid_amount),0) FROM invoices i WHERE i.customer_id = u.id AND i.status IN ('issued','partially_paid')) AS outstanding
     FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id
     ${clause} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize],
  );
  ok(res, rows.map((r) => ({
    id: r.id, fullName: r.full_name, mobile: r.mobile, email: r.email,
    nationalId: officeScope(req.auth!) ? r.national_id : null,
    status: r.status, city: r.city, province: r.province, mobileVerified: Boolean(r.mobile_verified),
    requestCount: Number(r.request_count), outstanding: officeScope(req.auth!)?Number(r.outstanding):null, createdAt: r.created_at,
  })), { total: Number(total?.c ?? 0), page, pageSize });
}));

customersRouter.post('/', requirePermission('customers.create'), asyncRoute(async (req, res) => {
  const body = z.object({
    fullName: z.string().min(3).max(120),
    mobile: z.string().min(10).max(20),
    email: z.string().email().optional().or(z.literal('')),
    nationalId: z.string().length(10).optional().or(z.literal('')),
    address: z.string().max(500).optional(),
    city: z.string().max(60).optional(),
    province: z.string().max(60).optional(),
    password: z.string().min(8).max(200).optional(),
  }).parse(req.body);

  const mobile = normalizeMobile(body.mobile);
  if (await one('SELECT id FROM users WHERE mobile = ?', [mobile])) throw conflict('کاربری با این شماره موبایل وجود دارد.');
  if (body.password) await validatePasswordAgainstPolicy(body.password);

  const userId = id('usr');
  const ts = nowIso();
  await run(
    `INSERT INTO users (id, kind, mobile, mobile_verified, email, password_hash, full_name, national_id, status, created_at, updated_at)
     VALUES (?, 'customer', ?, 1, ?, ?, ?, ?, 'active', ?, ?)`,
    [userId, mobile, body.email || null, body.password ? await hashPassword(body.password) : null,
      body.fullName, body.nationalId || null, ts, ts],
  );
  const names = splitFullName(body.fullName);
  await run(
    `INSERT INTO customer_profiles (user_id, first_name, last_name, address, province, city, extra, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
    [userId, names.firstName || null, names.lastName || null, body.address ?? null, body.province ?? null, body.city ?? null, ts, ts],
  );
  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'customer.create',
    entityType: 'user', entityId: userId, after: { fullName: body.fullName, mobile }, ip: req.ip,
  });
  created(res, { id: userId, fullName: body.fullName, mobile });
}));

customersRouter.get('/:id', requirePermission('customers.view'), asyncRoute(async (req, res) => {
  const user = await one<any>(`SELECT * FROM users WHERE id = ? AND kind = 'customer' AND (is_anonymous IS NULL OR is_anonymous = 0)`, [param(req, 'id')]);
  if (!user) throw notFound('مشتری یافت نشد.');
  const office=officeScope(req.auth!);
  if(!office&&!await one('SELECT id FROM requests WHERE customer_id=? AND assigned_to=?',[user.id,req.auth!.user.id]))throw forbidden();
  const profile = await one<any>('SELECT * FROM customer_profiles WHERE user_id = ?', [user.id]);
  const [requests, invoices] = await Promise.all([
    listRequests({ customerId: user.id, assignedTo:office?undefined:req.auth!.user.id,pageSize: 10 }),
    office?listInvoices({ customerId: user.id, pageSize: 10 }):Promise.resolve({items:[]}),
  ]);
  const canViewDocuments = hasPermission(req.auth!.permissions, 'documents.view');
  const documents = canViewDocuments ? await q<any>(
    `SELECT d.id, d.title, d.status, d.created_at, d.document_type, f.id AS file_id, f.name AS file_name,
            f.mime, f.size, f.processing_status, f.savings_percent, f.width, f.height
     FROM request_documents d
     JOIN files f ON f.id = d.file_id JOIN requests r ON r.id = d.request_id
     WHERE r.customer_id = ? AND (?=1 OR r.assigned_to=?) ORDER BY d.created_at DESC`, [user.id,Number(office),req.auth!.user.id],
  ) : [];
  const profileDocuments = canViewDocuments ? await listCustomerDocuments(user.id) : [];
  ok(res, {
    id: user.id,
    fullName: user.full_name,
    mobile: user.mobile,
    email: user.email,
    nationalId: user.national_id,
    status: user.status,
    mobileVerified: Boolean(user.mobile_verified),
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
    profile: profile ? {
      address: profile.address, postalCode: profile.postal_code, birthDate: profile.birth_date,
      jobTitle: profile.job_title, province: profile.province, city: profile.city,
    } : null,
    stats: await requestStats({ customerId: user.id,assignedTo:office?undefined:req.auth!.user.id }).then(s => req.auth!.user.roleCode === 'technical_lead' ? technicalStats(s) : s),
    requests: req.auth!.user.roleCode === 'technical_lead' ? requests.items.map(technicalCase) : requests.items,
    invoices: invoices.items,
    documents: documents.map((d) => ({
      id: d.id, title: d.title, status: d.status, createdAt: d.created_at,
      documentType: d.document_type ?? null,
      file: {
        id: d.file_id, name: d.file_name, mime: d.mime, size: Number(d.size),
        width: d.width ?? null, height: d.height ?? null,
        savingsPercent: Number(d.savings_percent ?? 0),
        processing: { status: d.processing_status ?? 'none' },
        displayUrl: `/api/files/${d.file_id}`,
      },
    })),
    profileDocuments,
  });
}));

customersRouter.patch('/:id', requirePermission('customers.edit'), asyncRoute(async (req, res) => {
  if(!officeScope(req.auth!))throw forbidden('تغییر هویت و وضعیت مشتری فقط توسط مدیریت مجاز است.');
  // Null-tolerant for the same reason as the staff edit route: the dialog
  // round-trips the loaded record, so unfilled fields come back as JSON null.
  const body = z.object({
    fullName: z.string().trim().min(3).max(120).optional(),
    email: z.string().trim().email().or(z.literal('')).nullish(),
    nationalId: z.string().length(10).or(z.literal('')).nullish(),
    status: z.enum(['active', 'pending', 'suspended']).nullish(),
    address: z.string().max(500).nullish(),
    city: z.string().max(60).nullish(),
    province: z.string().max(60).nullish(),
    notes: z.string().max(2000).nullish(),
  }).parse(req.body);

  const user = await one<any>('SELECT * FROM users WHERE id = ? AND kind = ?', [param(req, 'id'), 'customer']);
  if (!user) throw notFound('مشتری یافت نشد.');
  if (body.email && body.email.toLowerCase() !== String(user.email ?? '').toLowerCase()) {
    const dupe = await one('SELECT id FROM users WHERE LOWER(email) = ? AND id <> ?', [body.email.toLowerCase(), user.id]);
    if (dupe) throw conflict('این ایمیل قبلاً برای کاربر دیگری ثبت شده است.', [{ field: 'email', message: 'ایمیل تکراری است.' }]);
  }

  await run(
    `UPDATE users SET full_name = ?, email = ?, national_id = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?`,
    [
      body.fullName ?? user.full_name,
      body.email !== undefined ? (body.email || null) : user.email,
      body.nationalId !== undefined ? (body.nationalId || null) : user.national_id,
      body.status ?? user.status,
      body.notes ?? user.notes,
      nowIso(), user.id,
    ],
  );
  const profile = await one<any>('SELECT * FROM customer_profiles WHERE user_id = ?', [user.id]);
  if (profile) {
    await run(
      'UPDATE customer_profiles SET address = ?, city = ?, province = ?, updated_at = ? WHERE user_id = ?',
      [body.address ?? profile.address, body.city ?? profile.city, body.province ?? profile.province, nowIso(), user.id],
    );
  }

  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'customer.update',
    entityType: 'user', entityId: user.id,
    before: { status: user.status, fullName: user.full_name },
    after: { status: body.status ?? user.status, fullName: body.fullName ?? user.full_name }, ip: req.ip,
  });
  ok(res, { message: 'اطلاعات مشتری ذخیره شد.' });
}));

customersRouter.post('/:id/reset-password', requirePermission('customers.edit'), asyncRoute(async (req, res) => {
  if(!officeScope(req.auth!))throw forbidden();
  const body = z.object({ password: z.string().min(8).max(200) }).parse(req.body);
  await validatePasswordAgainstPolicy(body.password);
  const user = await one<any>('SELECT id FROM users WHERE id = ? AND kind = ?', [param(req, 'id'), 'customer']);
  if (!user) throw notFound('مشتری یافت نشد.');
  await run('UPDATE users SET password_hash = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?', [await hashPassword(body.password), nowIso(), user.id]);
  await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [nowIso(), user.id]);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'customer.reset_password', entityType: 'user', entityId: user.id, ip: req.ip });
  ok(res, { message: 'رمز عبور بازنشانی شد و نشست‌های قبلی بسته شدند.' });
}));

customersRouter.delete('/:id', requirePermission('customers.delete'), asyncRoute(async (req, res) => {
  const user = await one<any>('SELECT id FROM users WHERE id = ? AND kind = ?', [param(req, 'id'), 'customer']);
  if (!user) throw notFound('مشتری یافت نشد.');
  const requests = await one<{ c: number }>('SELECT COUNT(*) AS c FROM requests WHERE customer_id = ?', [user.id]);
  if (Number(requests?.c ?? 0) > 0) {
    throw conflict('این مشتری سابقه درخواست دارد و حذف نمی‌شود؛ به‌جای حذف، حساب را غیرفعال کنید.');
  }
  await run('DELETE FROM users WHERE id = ?', [user.id]);
  await writeAudit({ actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'customer.delete', entityType: 'user', entityId: user.id, ip: req.ip });
  ok(res, { message: 'مشتری حذف شد.' });
}));

/** Access control sanity check used by the UI to hide forbidden actions. */
export async function canCustomerAccess(userId: string, customerId: string) {
  return userId === customerId || hasPermission([], 'customers.view');
}
