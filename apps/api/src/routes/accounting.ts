import { csvCell } from '../lib/csv.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, forbidden, notFound } from '../http/errors.js';
import { created, dateRange, ok, pagination } from '../http/respond.js';
import { one, q, run, nowIso } from '../db/index.js';
import { hasPermission } from '../lib/permissions.js';
import {
  confirmPayment, createExpense, createInvoice, createPayment, expenseCategories, financeSummary,
  getInvoice, listExpenses, listInvoices, listPayments, reconciliation, refundPayment,
  revenueByService, revenueByStaff, voidInvoice,
} from '../modules/accounting/service.js';
import { accountingAnalytics, listOrganizationDisbursements, recordOrganizationDisbursement, reportBounds, reportReceipts, reverseOrganizationDisbursement, staffCompensationReport } from '../modules/accounting/analytics.js';
import { getBool, getNumber, getString } from '../modules/settings/service.js';
import { writeAudit } from '../modules/audit/service.js';
import { notifyUser } from '../modules/notifications/service.js';
import { notifyPaymentStatus } from '../modules/notifications/events.js';
import { param } from '../http/params.js';

import { verifyZarinpal } from '../modules/accounting/zarinpal.js';
import { startInvoicePayment } from '../modules/payments/service.js';
import { availableProviders, selectionMode } from '../modules/payments/providers.js';
import { ALLOWED_PAYMENT_METHODS } from '../modules/requests/service.js';

export const accountingRouter = Router();
/**
 * Legacy callback URL kept so that payments already started before the upgrade
 * still settle. New payments use `/api/payments/callback/zarinpal`.
 */
accountingRouter.get('/gateway/zarinpal', asyncRoute(async (req,res) => {
 const result = await verifyZarinpal(String(req.query.paymentId ?? ''),String(req.query.Authority ?? ''),String(req.query.Status ?? ''));
 res.redirect(303,`/app/invoices?payment=${result.confirmed ? 'confirmed':'unconfirmed'}`);
}));
accountingRouter.use(requireAuth);

/* ------------------------- customer self-service -------------------------- */

accountingRouter.get('/my/invoices', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden('این مسیر مخصوص مشتریان است.');
  const result = await listInvoices({ customerId: req.auth!.user.id, ...pagination(req) });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

accountingRouter.get('/my/payments', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden('این مسیر مخصوص مشتریان است.');
  const result = await listPayments({ customerId: req.auth!.user.id, ...pagination(req) });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

accountingRouter.get('/my/payments/:id', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden('این مسیر مخصوص مشتریان است.');
  const payment = await one<any>(
    'SELECT id, status, purpose, amount, updated_at FROM payments WHERE id=? AND customer_id=?',
    [param(req, 'id'), req.auth!.user.id],
  );
  if (!payment) throw notFound('پرداخت یافت نشد.');
  ok(res, payment);
}));

/**
 * Start an online payment for an invoice. The amount always comes from the
 * invoice row; nothing about the money is accepted from the browser.
 */
accountingRouter.post('/my/invoices/:id/pay', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const body = z.object({
    provider: z.enum(['zarinpal', 'zibal', 'sandbox']).optional(),
    clientPlatform: z.enum(['web', 'android']).optional(),
  }).parse(req.body ?? {});
  const started = await startInvoicePayment(param(req, 'id'), req.auth!.user.id, {
    id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip,
  }, body);
  ok(res, started);
}));

/** Payment policy for the customer UI (no secrets). */
accountingRouter.get('/payment-policy', asyncRoute(async (_req, res) => {
  ok(res, {
    allowedMethods: [...ALLOWED_PAYMENT_METHODS],
    onlineEnabled: await getBool('payments.enabled') && (await availableProviders()).length > 0,
    walletEnabled: await getBool('wallet.enabled') && await getBool('wallet.allow_wallet_payment'),
    providers: await availableProviders(),
    selectionMode: await selectionMode(),
    currency: 'IRR',
    retiredMethods: ['cash', 'pos', 'transfer'],
  });
}));

// Office accounting is distinct from personal compensation. A permission to
// work on cases never grants access to the full office ledger.
accountingRouter.use((req, _res, next) => {
  if (req.auth!.permissions === '*' || ['super_admin', 'manager', 'accountant'].includes(req.auth!.user.roleCode ?? '')) return next();
  next(forbidden('حسابداری کل دفتر فقط برای نقش‌های مدیریتی و مالی مجاز است.'));
});

/* -------------------------------- invoices -------------------------------- */

accountingRouter.get('/invoices', requirePermission('invoices.view'), asyncRoute(async (req, res) => {
  const result = await listInvoices({
    ...pagination(req, { pageSize: 25 }),
    customerId: typeof req.query.customerId === 'string' ? req.query.customerId : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    ...dateRange(req),
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

accountingRouter.get('/invoices/:id', requirePermission('invoices.view'), asyncRoute(async (req, res) => {
  const invoice = await getInvoice(param(req, 'id'));
  if (!invoice) throw notFound('فاکتور یافت نشد.');
  const customer = await one<any>('SELECT full_name, mobile, national_id FROM users WHERE id = ?', [invoice.customerId]);
  ok(res, { ...invoice, customer });
}));

accountingRouter.post('/invoices', requirePermission('invoices.create'), asyncRoute(async (req, res) => {
  const body = z.object({
    customerId: z.string().min(3),
    requestId: z.string().optional(),
    serviceId: z.string().optional(),
    title: z.string().min(2).max(200),
    items: z.array(z.object({
      title: z.string().min(1).max(200),
      qty: z.number().positive().optional(),
      unitPrice: z.number().min(0),
    })).optional(),
    subtotal: z.number().min(0).optional(),
    discount: z.number().min(0).optional(),
    taxPercent: z.number().min(0).max(50).optional(),
    dueAt: z.string().optional(),
    notes: z.string().max(2000).optional(),
    issue: z.boolean().optional(),
  }).parse(req.body);

  const customer = await one('SELECT id FROM users WHERE id = ? AND kind = ?', [body.customerId, 'customer']);
  if (!customer) throw badRequest('مشتری انتخابی معتبر نیست.');

  const invoice = await createInvoice({
    ...body,
    kind: body.requestId ? 'public' : 'custom',
    items: body.items?.map((i) => ({ title: i.title, qty: i.qty ?? 1, unitPrice: i.unitPrice, amount: (i.qty ?? 1) * i.unitPrice })),
  }, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  if (invoice?.status === 'issued') {
    await notifyUser(invoice.customerId, {
      title: 'فاکتور جدید برای شما صادر شد', body: `فاکتور ${invoice.number} — ${invoice.total.toLocaleString('fa-IR')} ریال`,
      kind: 'info', link: '/app/invoices', idempotencyKey: `invoice:${invoice.id}:issued`,
      sms: { eventCode: 'invoice_created', variables: { invoice_number: invoice.number, amount: String(invoice.total) } },
    }).catch(() => undefined);
  }
  created(res, invoice);
}));

accountingRouter.post('/invoices/:id/void', requirePermission('invoices.cancel'), asyncRoute(async (req, res) => {
  const body = z.object({ reason: z.string().min(3).max(500) }).parse(req.body);
  await voidInvoice(param(req, 'id'), body.reason, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  ok(res, { message: 'فاکتور لغو شد.' });
}));

/* -------------------------------- payments -------------------------------- */

accountingRouter.get('/payments', requirePermission('payments.view'), asyncRoute(async (req, res) => {
  const result = await listPayments({
    ...pagination(req, { pageSize: 25 }),
    customerId: typeof req.query.customerId === 'string' ? req.query.customerId : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    method: typeof req.query.method === 'string' ? req.query.method : undefined,
    purpose: typeof req.query.purpose === 'string' ? req.query.purpose : undefined,
    ...dateRange(req),
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

/**
 * Manual cash/POS/transfer registration is retired. Customer money can
 * only arrive through a verified gateway callback or the customer wallet, so no
 * endpoint exists that would create revenue from a staff-entered amount.
 * Historical rows stay readable through GET /payments.
 */
accountingRouter.post('/payments', asyncRoute(async (_req, _res) => {
  throw badRequest('ثبت دستی پرداخت حذف شده است؛ پرداخت فقط از درگاه آنلاین یا کیف پول مشتری انجام می‌شود.');
}));

accountingRouter.post('/payments/:id/confirm', asyncRoute(async (_req, _res) => {
  throw badRequest('تأیید دستی پرداخت حذف شده است؛ تأیید فقط با استعلام سروری درگاه انجام می‌شود.');
}));

accountingRouter.post('/payments/:id/refund', requirePermission('payments.cancel'), asyncRoute(async (req, res) => {
  const body = z.object({ reason: z.string().min(3).max(500) }).parse(req.body);
  await refundPayment(param(req, 'id'), body.reason, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  ok(res, { message: 'بازپرداخت ثبت شد.' });
}));

/* -------------------------------- expenses -------------------------------- */

accountingRouter.get('/expenses', requirePermission('expenses.view'), asyncRoute(async (req, res) => {
  const result = await listExpenses({
    ...pagination(req, { pageSize: 25 }),
    from: typeof req.query.from === 'string' ? req.query.from : undefined,
    to: typeof req.query.to === 'string' ? req.query.to : undefined,
    categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
  });
  ok(res, result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

accountingRouter.get('/expenses/categories', requirePermission('expenses.view'), asyncRoute(async (_req, res) => {
  ok(res, await expenseCategories());
}));

accountingRouter.post('/expenses', requirePermission('expenses.create'), asyncRoute(async (req, res) => {
  const body = z.object({
    title: z.string().min(2).max(200),
    amount: z.number().positive(),
    categoryId: z.string().optional(),
    spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    method: z.enum(['cash', 'pos', 'transfer']).optional(),
    reference: z.string().max(120).optional(),
    note: z.string().max(1000).optional(),
  }).parse(req.body);
  const expenseId = await createExpense(body, { id: req.auth!.user.id, name: req.auth!.user.fullName });
  created(res, { id: expenseId });
}));

/* --------------------------------- reports -------------------------------- */

accountingRouter.get('/reports/analytics', requirePermission('reports.view'), asyncRoute(async (req,res) => {
  ok(res, await accountingAnalytics(dateRange(req)));
}));
accountingRouter.get('/reports/receipts', requirePermission('reports.view'), asyncRoute(async (req,res) => {
  const {page,pageSize}=pagination(req,{pageSize:25});
  const result=await reportReceipts(dateRange(req),page,pageSize);
  ok(res,result.items,{total:result.total,page,pageSize});
}));
accountingRouter.get('/reports/staff-compensation', requirePermission('reports.view'), requirePermission('payroll.reports.view'), asyncRoute(async (req,res) => {
  ok(res,await staffCompensationReport(dateRange(req)));
}));
accountingRouter.get('/organization-disbursements', requirePermission('reports.view'), asyncRoute(async (req,res) => {
  const {page,pageSize}=pagination(req,{pageSize:25});
  const result=await listOrganizationDisbursements(dateRange(req),page,pageSize);
  ok(res,result.items,{total:result.total,page,pageSize});
}));
accountingRouter.post('/organization-disbursements', requirePermission('expenses.create'), asyncRoute(async (req,res) => {
  const body=z.object({operationKey:z.string().regex(/^[0-9a-f]{48}$/),invoiceId:z.string().min(1).max(120),amount:z.number().int().positive().max(1_000_000_000_000),date:z.string(),recipient:z.string().trim().min(2).max(200),method:z.enum(['cash','pos','transfer','online','other']),reference:z.string().trim().min(1).max(120),note:z.string().trim().max(1000).optional()}).parse(req.body);
  created(res,await recordOrganizationDisbursement(body,{id:req.auth!.user.id,name:req.auth!.user.fullName,ip:req.ip}));
}));
accountingRouter.post('/organization-disbursements/:id/reverse', requirePermission('expenses.create'), asyncRoute(async (req,res) => {
  const body=z.object({reason:z.string().trim().min(3).max(1000)}).parse(req.body);
  ok(res,await reverseOrganizationDisbursement(param(req,'id'),body.reason,{id:req.auth!.user.id,name:req.auth!.user.fullName,ip:req.ip}));
}));

accountingRouter.get('/reports/summary', requirePermission('reports.view'), asyncRoute(async (req, res) => {
  const range = dateRange(req);
  const [summary, byService, byStaff] = await Promise.all([
    financeSummary(range),
    revenueByService(range),
    revenueByStaff(range),
  ]);
  const monthly = await q<any>(
    `SELECT substr(p.created_at, 1, 7) AS month, SUM(p.amount) AS total, COUNT(*) AS c
     FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE p.status='confirmed' AND p.purpose <> 'wallet_topup' AND COALESCE(i.purpose,'service')='service' AND p.created_at>=? AND p.created_at<=? GROUP BY substr(p.created_at, 1, 7) ORDER BY month DESC LIMIT 12`,
    [range.from ?? '1970-01-01', `${range.to ?? '2999-12-31'}T23:59:59.999Z`],
  );
  ok(res, {
    summary,
    byService,
    byStaff,
    monthly: monthly.reverse().map((m) => ({ month: m.month, total: Number(m.total), count: Number(m.c) })),
  });
}));

accountingRouter.get('/reports/reconciliation', requirePermission('reports.view'), asyncRoute(async (_req, res) => {
  ok(res, await reconciliation());
}));

accountingRouter.get('/reports/transactions', requirePermission('reports.view'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pagination(req, { pageSize: 50 });
  const limit = pageSize;
  const offset = (page - 1) * pageSize;
  const {from,end}=reportBounds(dateRange(req));
  const rows = await q<any>(
    `SELECT l.* FROM ledger_entries l WHERE l.entry_date>=? AND l.entry_date<=? ORDER BY l.entry_date DESC,l.id DESC LIMIT ? OFFSET ?`, [from,end,limit,offset],
  );
  const total = await one<{ c: number }>('SELECT COUNT(*) AS c FROM ledger_entries WHERE entry_date>=? AND entry_date<=?', [from,end]);
  ok(res, rows.map((r) => ({
    id: r.id, date: r.entry_date, account: r.account, direction: r.direction,
    amount: Number(r.amount), refType: r.ref_type, refId: r.ref_id, description: r.description,
  })), { total: Number(total?.c ?? 0), page, pageSize });
}));

/** CSV export (Excel-friendly, UTF-8 with BOM added by the client if needed). */
accountingRouter.get('/reports/export', requirePermission('reports.export', 'invoices.export'), asyncRoute(async (req, res) => {
  const type = String(req.query.type ?? 'invoices');
  const range = dateRange(req);
  const from = range.from ?? '1970-01-01';
  const to = range.to ?? '2999-12-31';

  let rows: any[] = [];
  let header: string[] = [];
  if (type === 'invoices') {
    header = ['شماره فاکتور', 'مشتری', 'عنوان', 'مبلغ کل', 'پرداخت‌شده', 'وضعیت', 'تاریخ'];
    rows = await q<any>(
      `SELECT i.number, u.full_name, i.title, i.total, i.paid_amount, i.status, i.created_at
       FROM invoices i JOIN users u ON u.id = i.customer_id
       WHERE i.created_at >= ? AND i.created_at <= ? ORDER BY i.created_at DESC`, [from, `${to}T23:59:59.999Z`],
    );
  } else if (type === 'payments') {
    header = ['مشتری', 'مبلغ', 'روش', 'وضعیت', 'شماره پیگیری', 'تاریخ'];
    rows = await q<any>(
      `SELECT u.full_name, p.amount, p.method, p.status, p.reference, p.created_at
       FROM payments p JOIN users u ON u.id = p.customer_id
       WHERE p.created_at >= ? AND p.created_at <= ? ORDER BY p.created_at DESC`, [from, `${to}T23:59:59.999Z`],
    );
  } else if (type === 'receipts') {
    const checked=reportBounds(range);
    header = ['تاریخ ایجاد', 'مشتری', 'شماره فاکتور', 'کد پرونده', 'خدمت', 'نوع فاکتور', 'مبلغ', 'روش', 'کد پیگیری'];
    rows = await q<any>(`SELECT p.created_at,u.full_name,i.number,r.tracking_code,s.title,
      CASE WHEN i.purpose='external_cost' THEN 'سازمانی' ELSE 'خدمت' END AS purpose,
      p.amount,p.method,COALESCE(p.provider_reference,p.reference) AS reference
      FROM payments p JOIN users u ON u.id=p.customer_id LEFT JOIN invoices i ON i.id=p.invoice_id
      LEFT JOIN requests r ON r.id=COALESCE(p.request_id,i.request_id)
      LEFT JOIN services s ON s.id=COALESCE(i.service_id,r.service_id)
      WHERE p.status='confirmed' AND p.purpose <> 'wallet_topup' AND p.created_at>=? AND p.created_at<=?
      ORDER BY p.created_at DESC,p.id DESC`, [checked.from,checked.end]);
  } else if (type === 'organization') {
    const checked=reportBounds(range);
    header = ['تاریخ پرداخت', 'فاکتور', 'گیرنده', 'روش', 'مرجع', 'مبلغ', 'ثبت کننده', 'شناسه اصلاح', 'توضیح'];
    rows = await q<any>(`SELECT d.paid_on,i.number,d.recipient,d.method,d.reference,d.amount,u.full_name,d.reversal_of,d.note
      FROM organization_disbursements d JOIN invoices i ON i.id=d.invoice_id JOIN users u ON u.id=d.created_by
      WHERE d.paid_on>=? AND d.paid_on<=? ORDER BY d.paid_on DESC,d.created_at DESC,d.id DESC`, [checked.from,checked.to]);
  } else if (type === 'expenses') {
    header = ['عنوان', 'دسته', 'مبلغ', 'تاریخ'];
    rows = await q<any>(
      `SELECT e.title, c.title AS category, e.amount, e.spent_on
       FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
       WHERE e.spent_on >= ? AND e.spent_on <= ? ORDER BY e.spent_on DESC`, [from, to],
    );
  } else {
    throw badRequest('نوع گزارش پشتیبانی نمی‌شود.');
  }

  await writeAudit({
    actorId: req.auth!.user.id, actorName: req.auth!.user.fullName, action: 'report.export',
    entityType: 'report', entityId: type, after: { from, to, rows: rows.length }, ip: req.ip,
  });

  const csv = [header.map(csvCell).join(','), ...rows.map((r) => Object.values(r).map(csvCell).join(','))].join('\r\n');
  res.setHeader('content-type', 'text/csv; charset=utf-8');
  res.setHeader('content-disposition', `attachment; filename="pishkan-${type}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\uFEFF${csv}`);
}));

/** Accounting policy for the UI. */
accountingRouter.get('/meta/settings', asyncRoute(async (req, res) => {
  if (!hasPermission(req.auth!.permissions, 'invoices.view') && req.auth!.user.kind === 'customer') throw forbidden();
  ok(res, {
    onlineEnabled: await getBool('payments.enabled') && (await availableProviders()).length > 0,
    cashEnabled: false,
    walletEnabled: await getBool('wallet.enabled'),
    allowedMethods: [...ALLOWED_PAYMENT_METHODS],
    retiredMethods: ['cash', 'pos', 'transfer'],
    gateway: (await availableProviders())[0]?.code ?? 'none',
    gateways: await availableProviders(),
    selectionMode: await selectionMode(),
    taxPercent: await getNumber('accounting.tax_percent'),
    allowRefund: await getBool('accounting.allow_refund'),
    invoicePrefix: await getString('accounting.invoice_prefix'),
    currencyLabel: await getString('site.currency_label'),
    revenueRecognition: await getString('accounting.revenue_recognition'),
  });
}));
