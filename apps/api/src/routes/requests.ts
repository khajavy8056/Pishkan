import { technicalCase, technicalStats } from '../lib/technical-privacy.js';
import { handoff,deliver,handoffsForCase } from '../modules/automation/service.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth, requirePermission } from '../http/middleware.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { created, dateRange, ok, pagination } from '../http/respond.js';
import { hasPermission } from '../lib/permissions.js';
import { officeScope } from '../lib/scope.js';
import {
  nextStatuses,STATUSES, STATUS_LABELS, addNote, assignRequest, attachDocument, autoAssign, candidatesForService, createExternalCostInvoice, moveStep,
  eligibleQueue,claimRequest,claimAttempts,declineRequest,forceAssignSweep,quoteRequest, changeStatus, createRequest, customerCancel, getRequest, listRequests, requestStats, reviewDocument, setRequestDeadline,
} from '../modules/requests/service.js';
import { getServiceById } from '../modules/catalog/service.js';
import { one, q } from '../db/index.js';
import { archiveRequestDocument, documentTypeLabel, reuseDocumentInRequest } from '../modules/documents/service.js';
import { notifyDocumentApproval, notifyUser } from '../modules/notifications/service.js';
import { param } from '../http/params.js';
import { writeAudit } from '../modules/audit/service.js';
import { learnFromSubmission } from '../modules/profiles/autofill.js';
import {
  completeRequestVerificationCode, createRequestVerificationCode, getRequestVerificationCodeState,
  revealRequestVerificationCode, submitRequestVerificationCode,
} from '../modules/requests/verification-code.js';

export const requestsRouter = Router();
requestsRouter.use(requireAuth);
requestsRouter.post('/quote',asyncRoute(async(req,res)=>{
 if(req.auth!.user.kind!=='customer') throw forbidden();
 const body=z.object({serviceId:z.string(),priority:z.enum(['normal','high']).default('normal'),discountCode:z.string().max(40).optional()}).parse(req.body);
 ok(res,await quoteRequest(body.serviceId,req.auth!.user.id,body.priority,body.discountCode));
}));
const requestViewer = (req: any) => ({
  actorId: req.auth.user.id,
  isCustomer: req.auth.user.kind === 'customer',
  canViewDocuments: req.auth.user.kind === 'customer' || hasPermission(req.auth.permissions, 'documents.view'),
  canViewEarnings: !managerExecutor(req.auth) && req.auth.user.roleCode !== 'technical_lead',
});
const safeRequest = async (req: any, requestId: string) => {
  const result = await getRequest(requestId, requestViewer(req));
  return req.auth.user.roleCode === 'technical_lead' ? technicalCase(result) : result;
};
const managerExecutor = (auth: any) => ['super_admin', 'manager'].includes(auth?.user?.roleCode);

/** A manager may inspect or reassign any case, but must explicitly claim it before doing the work. */
async function requireManagerClaim(reqId: string, req: any) {
  const current = await loadAuthorized(reqId, req);
  if (managerExecutor(req.auth) && current.assignedTo !== req.auth.user.id) {
    throw conflict(current.assignedTo
      ? `این پرونده به ${current.assigneeName ?? 'کارمند دیگری'} سپرده شده است؛ برای انجام کار باید ابتدا از مدیر درخواست ارجاع شود.`
      : 'برای شروع کار، ابتدا «پذیرش و انجام درخواست» را بزنید یا پرونده را به کارمند واجد شرایط ارجاع دهید.');
  }
  return current;
}

async function requireVerificationCodeExecutor(reqId: string, req: any, allowAuthorizedManager = false) {
  if (req.auth!.user.kind === 'customer') throw forbidden();
  const authorizedManager = managerExecutor(req.auth) && officeScope(req.auth!)
    && hasPermission(req.auth!.permissions, 'requests.approve');
  const current = allowAuthorizedManager && authorizedManager
    ? await loadAuthorized(reqId, req)
    : managerExecutor(req.auth) ? await requireManagerClaim(reqId, req) : await loadAuthorized(reqId, req);
  if (!current.currentStepRequiresVerificationCode) throw conflict('برای مرحلهٔ فعلی درخواست کد تأیید فعال نشده است.');
  if (current.preRegistration) throw conflict('تا شروع خدمت امکان درخواست کد حین انجام وجود ندارد.');
  if (current.assignedTo !== req.auth!.user.id && !(allowAuthorizedManager && authorizedManager)) {
    throw conflict('فقط کارشناس مسئول یا مدیرِ مجاز پرونده می‌تواند درخواست یا مشاهدهٔ کد را انجام دهد.');
  }
  if (!['assigned', 'in_progress', 'waiting_documents', 'waiting_customer', 'under_review'].includes(current.status)) {
    throw conflict('در وضعیت فعلی پرونده امکان درخواست یا مشاهدهٔ کد تأیید وجود ندارد.');
  }
  return current;
}

/** Load a request and enforce object-level access control. */
async function loadAuthorized(reqId: string, req: any) {
  const request = await safeRequest(req, reqId);
  if (!request) throw notFound('درخواست یافت نشد.');
  const auth = req.auth;
  if (auth.user.kind === 'customer') {
    if (request.customerId !== auth.user.id) throw notFound('درخواست یافت نشد.');
    return request;
  }
  if (!hasPermission(auth.permissions, 'requests.view')) throw forbidden();
  if (!officeScope(auth) && request.assignedTo !== auth.user.id) throw forbidden('این پرونده در محدوده مسئولیت شما نیست.');
  return request;
}

requestsRouter.get('/meta/statuses', asyncRoute(async (_req, res) => {
  ok(res, STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })));
}));

requestsRouter.get('/', asyncRoute(async (req, res) => {
  const { page, pageSize } = pagination(req);
  const auth = req.auth!;
  const isCustomer = auth.user.kind === 'customer';

  if (!isCustomer && !hasPermission(auth.permissions, 'requests.view')) throw forbidden();

  const result = await listRequests({
    page, pageSize,
    // Staff cards carry the viewer's own share (percentage staff only —
    // the helper returns nothing for fixed-salary contracts).
    viewerId: isCustomer || managerExecutor(auth) || auth.user.roleCode === 'technical_lead' ? undefined : auth.user.id,
    customerId: isCustomer ? auth.user.id : (typeof req.query.customerId === 'string' ? req.query.customerId : undefined),
    assignedTo: !isCustomer && !officeScope(auth) ? auth.user.id : typeof req.query.assignedTo === 'string'
      ? req.query.assignedTo
      : (req.query.mine === 'true' ? auth.user.id : undefined),
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    statusGroup: (req.query.group as 'open' | 'closed' | 'all' | undefined) ?? undefined,
    bucket: typeof req.query.bucket === 'string' ? req.query.bucket : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    unassigned: req.query.unassigned === 'true',
    ...dateRange(req),
  });
  ok(res, auth.user.roleCode === 'technical_lead' ? result.items.map(technicalCase) : result.items, { total: result.total, page: result.page, pageSize: result.pageSize });
}));

requestsRouter.get('/queue/eligible', requirePermission('requests.view'), asyncRoute(async (req, res) => {
  if (!hasPermission(req.auth!.permissions, 'requests.edit')) throw forbidden('دسترسی به صف پذیرش برای شما فعال نیست.');
  const managerMode = managerExecutor(req.auth);
  ok(res, await eligibleQueue(req.auth!.user.id, { managerMode, hideEarnings: req.auth!.user.roleCode === 'technical_lead' }));
}));
requestsRouter.post('/:id/claim', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const managerMode = managerExecutor(req.auth);
  ok(res, await claimRequest(param(req, 'id'), req.auth!.user.id, req.auth!.user.fullName, { managerMode }));
}));
requestsRouter.post('/:id/decline', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  ok(res, await declineRequest(param(req, 'id'), req.auth!.user.id));
}));
/** Evidence of who tried to accept a request first (manager view). */
requestsRouter.get('/:id/claim-attempts',requirePermission('requests.view'),asyncRoute(async(req,res)=>{ok(res,await claimAttempts(param(req,'id')))}));
/**
 * Run the forced-assignment sweep now instead of waiting for the scheduler.
 * Guarded by `requests.edit`; it only touches requests nobody accepted.
 */
requestsRouter.post('/force-assign/sweep',requirePermission('requests.edit'),asyncRoute(async(req,res)=>{ok(res,await forceAssignSweep())}));
requestsRouter.get('/force-assign/state',requirePermission('requests.view'),asyncRoute(async(_req,res)=>{ok(res,await import('../modules/requests/scheduler.js').then(m=>m.assignmentSchedulerState()))}));

requestsRouter.get('/stats', asyncRoute(async (req, res) => {
  const auth = req.auth!;
  if (auth.user.kind !== 'customer' && !hasPermission(auth.permissions, 'requests.view')) throw forbidden();
  const scope = auth.user.kind === 'customer'
    ? { customerId: auth.user.id }
    : { assignedTo: !officeScope(auth) || req.query.mine === 'true' ? auth.user.id : undefined };
  const stats = await requestStats(scope);
  ok(res, auth.user.roleCode === 'technical_lead' ? technicalStats(stats) : stats);
}));

/** Review queue: every document still waiting for a decision. */
requestsRouter.get('/pending-documents', requirePermission('documents.view'), asyncRoute(async (req, res) => {
  const { page, pageSize } = pagination(req, { pageSize: 30 });
  const auth = req.auth!;
  const broadQueue = officeScope(auth);
  const mine = req.query.mine === 'true';
  const restrictToAssigned = !broadQueue || mine;
  const requestScope = restrictToAssigned ? 'AND r.assigned_to = ?' : '';
  const profileScope = restrictToAssigned
    ? 'AND EXISTS (SELECT 1 FROM requests assigned_case WHERE assigned_case.customer_id=d.customer_id AND assigned_case.assigned_to=?)'
    : '';
  const requestKindScope = officeScope(auth) ? '' : "AND d.kind='customer'";
  const commonColumns = `d.id, d.title, d.kind, d.created_at, d.file_id, f.name AS file_name, f.mime, f.size,
    f.processing_status, f.processing_mode, f.savings_percent, f.preview_storage_key, f.width, f.height, f.processing_error`;
  const requestRows = `SELECT 'request' AS record_type, ${commonColumns}, r.id AS request_id, r.tracking_code,
      r.status AS request_status, s.title AS service_title, u.full_name AS customer_name, r.customer_id, NULL AS doc_type
    FROM request_documents d JOIN requests r ON r.id=d.request_id JOIN services s ON s.id=r.service_id
    JOIN users u ON u.id=r.customer_id JOIN files f ON f.id=d.file_id
    WHERE d.status='pending' ${requestKindScope} ${requestScope}`;
  const profileRows = `SELECT 'profile' AS record_type, d.id, COALESCE(d.title, d.doc_type) AS title, 'profile' AS kind, d.created_at, d.file_id,
      f.name AS file_name, f.mime, f.size, f.processing_status, f.processing_mode, f.savings_percent, f.preview_storage_key,
      f.width, f.height, f.processing_error, NULL AS request_id, NULL AS tracking_code, NULL AS request_status,
      'مدرک پروفایل' AS service_title, u.full_name AS customer_name, d.customer_id, d.doc_type
    FROM customer_documents d JOIN users u ON u.id=d.customer_id JOIN files f ON f.id=d.file_id
    WHERE d.status='pending' ${profileScope}`;
  const query = `${requestRows} UNION ALL ${profileRows}`;
  const args = restrictToAssigned ? [auth.user.id, auth.user.id] : [];
  const total = await one<{ c: number }>(`SELECT COUNT(*) AS c FROM (${query}) review_queue`, args);
  const rows = await q<any>(`SELECT * FROM (${query}) review_queue ORDER BY created_at ASC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]);
  ok(res, rows.map((r: any) => ({
    id: r.id, recordType: r.record_type, title: r.title, kind: r.kind, docType: r.doc_type ?? null, docTypeLabel: r.doc_type ? documentTypeLabel(r.doc_type) : null, createdAt: r.created_at,
    file: {
      id: r.file_id, name: r.file_name, mime: r.mime, size: Number(r.size),
      width: r.width ?? null, height: r.height ?? null,
      savingsPercent: Number(r.savings_percent ?? 0),
      previewUrl: r.preview_storage_key ? `/api/files/${r.file_id}?variant=preview` : null,
      originalUrl: `/api/files/${r.file_id}?variant=original`,
      displayUrl: `/api/files/${r.file_id}`,
      processing: { status: r.processing_status ?? 'none', mode: r.processing_mode ?? null, error: r.processing_error ?? null },
    },
    requestId: r.request_id, trackingCode: r.tracking_code, requestStatus: r.request_status,
    serviceTitle: r.service_title, customerName: r.customer_name, customerId: r.customer_id,
  })), { total: Number(total?.c ?? 0), page, pageSize });
}));

requestsRouter.get('/verification-code/pending', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const customerId = req.auth!.user.id;
  const rows = await q<{ request_id: string }>(
    `SELECT c.request_id FROM request_verification_codes c
     JOIN requests r ON r.id=c.request_id
     WHERE r.customer_id=? AND c.status='requested'
     ORDER BY c.requested_at ASC`, [customerId],
  );
  const pending = [];
  for (const row of rows) {
    const state = await getRequestVerificationCodeState(row.request_id);
    if (!state || state.status !== 'requested') continue;
    const request = await getRequest(row.request_id, { actorId: customerId, isCustomer: true });
    if (!request) continue;
    pending.push({
      id: state.id,
      requestId: request.id,
      serviceTitle: request.serviceTitle,
      trackingCode: request.trackingCode,
      stageTitle: state.stageTitle,
      requestedAt: state.requestedAt,
      expiresAt: state.expiresAt,
    });
  }
  ok(res, pending);
}));

requestsRouter.get('/:id', asyncRoute(async (req, res) => {
  const request = await loadAuthorized(param(req, 'id'), req);
  const verificationCode = request.serviceRequiresVerificationCode
    ? await getRequestVerificationCodeState(request.id)
    : null;
  ok(res, {
    ...request,
    verificationCode,
    canManage: req.auth!.user.kind !== 'customer' && hasPermission(req.auth!.permissions, 'requests.edit'),
    canApprove: officeScope(req.auth!) && hasPermission(req.auth!.permissions, 'requests.approve'),
    allowedStatuses:nextStatuses(request.status).filter(s=>!['completed','ready'].includes(s)||(officeScope(req.auth!)&&hasPermission(req.auth!.permissions,'requests.approve'))),
  });
}));

requestsRouter.post('/:id/verification-code/request', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const current = await requireVerificationCodeExecutor(param(req, 'id'), req, true);
  const authorizedManager = managerExecutor(req.auth) && officeScope(req.auth!)
    && hasPermission(req.auth!.permissions, 'requests.approve');
  const state = await createRequestVerificationCode({
    requestId: current.id,
    currentStep: current.currentStep,
    requestStatus: current.status,
    stageTitle: current.currentStepTitle || 'مرحلهٔ جاری',
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    allowAuthorizedManager: authorizedManager,
    ip: req.ip,
  });
  // The code itself is never sent. Both the persistent in-app notice and SMS
  // point the customer to this authenticated case and explain how to record
  // the code obtained from the third-party service.
  await notifyUser(current.customerId, {
    title: 'برای ادامهٔ خدمت کد تأیید لازم است',
    body: `برای «${current.serviceTitle}» در مرحلهٔ «${state.stageTitle}»، کد را از سامانهٔ مقصد بگیرید و فقط در صفحهٔ همین پرونده در اپ تک‌پیشخوان ثبت کنید. کد در پیامک یا اعلان فرستاده نمی‌شود.`,
    kind: 'warning', link: `/app/requests/${current.id}`,
    eventType: 'request_verification_code',
    idempotencyKey: `request-verification-code:${current.id}:${state.id}`,
    sms: { eventCode: 'request_verification_code', variables: {
      service_title: current.serviceTitle,
      tracking_code: current.trackingCode,
      stage_title: state.stageTitle,
    } },
  }).catch(() => undefined);
  ok(res, state);
}));

requestsRouter.post('/:id/verification-code/:challengeId/submit', asyncRoute(async (req, res) => {
  if (req.auth!.user.kind !== 'customer') throw forbidden();
  const body = z.object({ code: z.string().min(4).max(12), consent: z.literal(true) }).parse(req.body);
  const current = await loadAuthorized(param(req, 'id'), req);
  if (!current.serviceRequiresVerificationCode) throw conflict('برای این خدمت ثبت کد تأیید فعال نشده است.');
  const state = await submitRequestVerificationCode({
    requestId: current.id,
    challengeId: param(req, 'challengeId'),
    customerId: req.auth!.user.id,
    value: body.code,
  });
  ok(res, state);
}));

requestsRouter.post('/:id/verification-code/:challengeId/reveal', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const current = await requireVerificationCodeExecutor(param(req, 'id'), req, true);
  const result = await revealRequestVerificationCode({
    requestId: current.id,
    challengeId: param(req, 'challengeId'),
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    ip: req.ip,
  });
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  ok(res, result);
}));

requestsRouter.post('/:id/verification-code/:challengeId/complete', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ outcome: z.enum(['used', 'invalidated', 'cancelled']) }).parse(req.body);
  const current = await requireVerificationCodeExecutor(param(req, 'id'), req, true);
  const state = await completeRequestVerificationCode({
    requestId: current.id,
    challengeId: param(req, 'challengeId'),
    actorId: req.auth!.user.id,
    actorName: req.auth!.user.fullName,
    outcome: body.outcome,
    ip: req.ip,
  });
  ok(res, state);
}));

requestsRouter.post('/',
  asyncRoute(async (req, res) => {
    const body = z.object({
      serviceId: z.string().min(3),
      customerId: z.string().optional(),
      formData: z.record(z.string(), z.any()).default({}),
      paymentMethod: z.string().optional(),
      priority: z.enum(['normal', 'high']).optional(),
      discountCode: z.string().max(40).optional(),
      documentIds: z.array(z.object({ fileId: z.string().min(3).optional(), customerDocumentId: z.string().min(3).optional(), confirmReuse: z.boolean().optional(), title: z.string().optional(), requirementKey: z.string().min(2).max(80).optional() }).refine(d => Boolean(d.fileId) !== Boolean(d.customerDocumentId), 'یک فایل یا مدرک پروفایل انتخاب کنید.')).optional(),
    }).parse(req.body);

    const auth = req.auth!;
    const idempotencyKey = req.get('Idempotency-Key')?.trim();
    if (idempotencyKey && (idempotencyKey.length < 8 || idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey))) {
      throw badRequest('کلید جلوگیری از ثبت تکراری معتبر نیست.');
    }
    let customerId = auth.user.id;
    if (auth.user.kind !== 'customer') {
      if (body.documentIds?.some(document => document.customerDocumentId)) throw forbidden('انتخاب مدرک پروفایل و تأیید استفاده فقط توسط خود مشتری مجاز است.');
      if (!hasPermission(auth.permissions, 'requests.create')) throw forbidden();
      if (!body.customerId) throw badRequest('برای ثبت درخواست از طرف مشتری، شناسه مشتری را مشخص کنید.');
      customerId = body.customerId;
    }

    const request = await createRequest({
      serviceId: body.serviceId,
      customerId,
      formData: body.formData,
      paymentMethod: body.paymentMethod,
      priority: body.priority,
      discountCode: body.discountCode,
      documentIds: body.documentIds,
      idempotencyKey,
    }, { id: auth.user.id, name: auth.user.fullName, ip: req.ip });

    /**
     * The profile learns from what this person just typed.
     *
     * Only when the customer submitted their own case: a staff member typing on
     * someone's behalf is not the person's own declaration, and the office should
     * not be able to fill a customer's profile by guessing in another's form.
     * Best-effort by design — a request must never fail because a convenience
     * write did. `profileLearned` rides along in the response so the client can
     * say «این هم در پروفایل شما ذخیره شد», which is the half that makes the
     * behaviour discoverable instead of mysterious.
     */
    let profileLearned: string[] = [];
    if (request && auth.user.kind === 'customer' && customerId === auth.user.id) {
      try {
        profileLearned = (await learnFromSubmission(customerId, body.formData ?? {})).learned;
      } catch {
        profileLearned = [];
      }
    }

    if (request) {
      const issuedInvoice = request.invoices?.find((invoice: any) => ['issued', 'partially_paid'].includes(invoice.status));
      await notifyUser(customerId, {
        title: request.preRegistration ? 'پیش‌ثبت‌نام شما ثبت شد' : 'درخواست شما ثبت شد',
        body: request.preRegistration
          ? `پیش‌ثبت‌نام «${request.serviceTitle}» با شماره پیگیری ${request.trackingCode} ثبت شد. پرونده تا زمان شروع و تکمیل پرداخت در صف اجرا قرار نمی‌گیرد.`
          : `شماره پیگیری ${request.trackingCode} — ${request.serviceTitle}`,
        kind: 'success',
        link: `/app/requests/${request.id}`,
        idempotencyKey: `request:${request.id}:created`,
        sms: { eventCode: 'request_created', variables: { tracking_code: request.trackingCode, service_title: request.serviceTitle } },
        smsAdditional: issuedInvoice ? [{ eventCode: 'invoice_created', variables: {
          invoice_number: String(issuedInvoice.number), amount: String(issuedInvoice.total),
        } }] : [],
      }).catch(() => undefined);
    }
    created(res, profileLearned.length ? { ...request, profileLearned } : request);
  }));

requestsRouter.get('/:id/handoffs',asyncRoute(async(req,res)=>{ok(res,await handoffsForCase(param(req,'id'),req.auth!))}));
requestsRouter.post('/:id/handoffs', asyncRoute(async (req, res) => {
  const body = z.object({ department: z.enum(['management', 'accounting']), reason: z.string().trim().min(5).max(2000) }).parse(req.body);
  await requireManagerClaim(param(req, 'id'), req);
  created(res, await handoff(param(req, 'id'), body.department, body.reason, req.auth!));
}));
requestsRouter.post('/:id/deliver', asyncRoute(async (req, res) => {
  const body = z.object({
    files: z.array(z.object({ fileId: z.string(), title: z.string().trim().min(2).max(200), replacesDocumentId: z.string().min(3).max(80).optional() })).max(10).default([]),
    summary: z.string().trim().min(5).max(2000),
  }).parse(req.body);
  await requireManagerClaim(param(req, 'id'), req);
  ok(res, await deliver(param(req, 'id'), body.files, body.summary, req.auth!));
}));

requestsRouter.patch('/:id/status', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    status: z.enum(STATUSES),
    note: z.string().max(2000).optional(),
    sendStatusSms: z.boolean().optional(),
  }).parse(req.body);
  const request = await requireManagerClaim(param(req, 'id'), req);
  if (['completed', 'ready'].includes(body.status) && (!officeScope(req.auth!) || !hasPermission(req.auth!.permissions, 'requests.approve'))) {
    throw forbidden('برای این تغییر وضعیت دسترسی تأیید لازم است.');
  }
  await changeStatus(param(req, 'id'), body.status, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip }, body.note, body.sendStatusSms);
  ok(res, await safeRequest(req, param(req, 'id')));
}));

// Workflow-step engine: the assignee moves the case one step at a time. The
// step kind drives the work bucket (and therefore capacity) automatically.
const stepBody = z.object({ note: z.string().max(2000).optional() });
for (const [path, direction] of [['advance', 1], ['back', -1]] as const) {
  requestsRouter.post(`/:id/steps/${path}`, requirePermission('requests.edit'), asyncRoute(async (req, res) => {
    const body = stepBody.parse(req.body ?? {});
    await requireManagerClaim(param(req, 'id'), req);
    await moveStep(param(req, 'id'), direction, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip }, body.note);
    ok(res, await safeRequest(req, param(req, 'id')));
  }));
}

// Mid-process organization-fee invoice (e.g. an insurance premium the expert
// just looked up). Only for services flagged as carrying such fees — the
// customer was warned up front — unless an office manager issues it.
requestsRouter.post('/:id/external-invoices', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  if (req.auth!.user.roleCode === 'technical_lead') throw forbidden('صدور فاکتور در اختیار مسئول فنی نیست.');
  const body = z.object({
    title: z.string().trim().min(3).max(200),
    amount: z.number().int().positive().max(10_000_000_000),
    note: z.string().max(500).nullish(),
  }).parse(req.body);
  const current = await requireManagerClaim(param(req, 'id'), req);
  const service = await getServiceById(current.serviceId);
  if (!service?.hasExternalCosts && !officeScope(req.auth!)) {
    throw forbidden('برای این خدمت «هزینهٔ سازمانی حین انجام» فعال نیست؛ ابتدا مدیر باید آن را در تعریف خدمت فعال کند تا مشتری از قبل در جریان باشد.');
  }
  const updated = await createExternalCostInvoice(
    param(req, 'id'),
    { title: body.title, amount: body.amount, note: body.note ?? null },
    { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip },
  );
  created(res, updated);
}));

// Manager-approved split of this request's commission pool. Frozen once the
// first commission entry exists, so recorded money is never redistributed.
requestsRouter.get('/:id/shares', requirePermission('payroll.view'), asyncRoute(async (req, res) => {
  await loadAuthorized(param(req, 'id'), req);
  const { requestShares } = await import('../modules/payroll/service.js');
  ok(res, await requestShares(param(req, 'id')));
}));

requestsRouter.put('/:id/shares', requirePermission('payroll.contracts.edit'), asyncRoute(async (req, res) => {
  const body = z.object({
    shares: z.array(z.object({
      userId: z.string().min(3),
      sharePercent: z.number().int().min(1).max(100),
      note: z.string().max(300).nullish(),
    })).max(10),
  }).parse(req.body);
  await loadAuthorized(param(req, 'id'), req);
  const { setRequestShares } = await import('../modules/payroll/service.js');
  const actor = { id: req.auth!.user.id, name: req.auth!.user.fullName };
  const result = await setRequestShares(param(req, 'id'), body.shares.map((share) => ({
    userId: share.userId, sharePercent: share.sharePercent, note: share.note ?? null,
  })), actor);
  await writeAudit({
    actorId: actor.id, actorName: actor.name, action: 'payroll.request_shares',
    entityType: 'request', entityId: param(req, 'id'), after: { shares: body.shares }, ip: req.ip,
  });
  ok(res, result);
}));

requestsRouter.patch('/:id/deadline', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  const body = z.object({ deadlineAt: z.string().datetime({ offset: true }).nullable() }).parse(req.body);
  const current = await loadAuthorized(param(req, 'id'), req);
  const deadlineAt = body.deadlineAt ? new Date(body.deadlineAt).toISOString() : null;
  if (current.deadlineAt !== deadlineAt) {
    await setRequestDeadline(param(req, 'id'), deadlineAt, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
    await notifyUser(current.customerId, {
      title: deadlineAt ? 'برای درخواست شما مهلت قطعی تعیین شد' : 'مهلت قطعی درخواست برداشته شد',
      body: deadlineAt ? `${current.serviceTitle} — ${deadlineAt}` : current.serviceTitle,
      kind: 'info', link: `/app/requests/${current.id}`,
      sms: { eventCode: 'request_deadline', variables: {
        tracking_code: current.trackingCode,
        deadline_status: deadlineAt
          ? `تا ${new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tehran' }).format(new Date(deadlineAt))} تعیین شد`
          : 'برداشته شد',
      } },
    }).catch(() => undefined);
  }
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.patch('/:id/assign', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  if (!officeScope(req.auth!)) throw forbidden('ارجاع مدیریتی برای شما مجاز نیست؛ از پذیرش پرونده استفاده کنید.');
  const body = z.object({ staffId: z.string().nullable() }).parse(req.body);
  const previous = await loadAuthorized(param(req, 'id'), req);
  const updated = await assignRequest(param(req, 'id'), body.staffId, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  if (body.staffId && previous.assignedTo !== body.staffId) {
    await notifyUser(body.staffId, {
      title: 'پرونده جدید به شما ارجاع شد',
      body: `${updated?.serviceTitle} — ${updated?.trackingCode}`,
      kind: 'info',
      link: `/staff/requests/${param(req, 'id')}`,
      idempotencyKey: `request:${param(req, 'id')}:assigned:${updated?.updatedAt ?? Date.now()}`,
      sms: { eventCode: 'request_assigned', variables: { tracking_code: updated?.trackingCode ?? '', service_title: updated?.serviceTitle ?? '' } },
    }).catch(() => undefined);
  }
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.post('/:id/auto-assign', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  if (!officeScope(req.auth!)) throw forbidden();
  const assigned = await autoAssign(param(req, 'id'));
  if (!assigned) throw badRequest('کارشناس واجد شرایطی برای ارجاع خودکار پیدا نشد. پرونده در صف انتظار ماند.');
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.get('/:id/candidates', requirePermission('requests.edit'), asyncRoute(async (req, res) => {
  if(!officeScope(req.auth!)) throw forbidden();
  const request = await loadAuthorized(param(req, 'id'), req);
  const service = await getServiceById(request!.serviceId);
  if (!service) throw notFound();
  ok(res, await candidatesForService(service));
}));

requestsRouter.post('/:id/notes', asyncRoute(async (req, res) => {
  const body = z.object({
    message: z.string().min(1).max(4000),
    visibleToCustomer: z.boolean().optional(),
  }).parse(req.body);
  const request = await loadAuthorized(param(req, 'id'), req);
  const isCustomer = req.auth!.user.kind === 'customer';
  await addNote(param(req, 'id'), body.message, { id: req.auth!.user.id, name: req.auth!.user.fullName }, isCustomer ? true : body.visibleToCustomer !== false);
  if (!isCustomer && body.visibleToCustomer !== false) {
    await notifyUser(request.customerId, {
      title: 'یادداشت جدید روی پرونده',
      sms: { eventCode: 'request_note', variables: { tracking_code: request.trackingCode } },
      body: body.message.slice(0, 120),
      kind: 'info',
      link: `/app/requests/${request.id}`,
    }).catch(() => undefined);
  }
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.post('/:id/documents', asyncRoute(async (req, res) => {
  const body = z.object({
    fileId: z.string().min(3).optional(),
    customerDocumentId: z.string().min(3).optional(),
    title: z.string().max(200).optional(),
    requirementKey: z.string().min(2).max(80).optional(),
    replacesDocumentId: z.string().min(3).max(80).optional(),
    kind: z.enum(['customer', 'staff']).optional(),
    confirmReuse: z.boolean().optional(),
  }).parse(req.body);
  if (!body.fileId && !body.customerDocumentId) throw badRequest('شناسه فایل یا مدرک پروفایل لازم است.');
  const request = await loadAuthorized(param(req, 'id'), req);
  const isCustomer = req.auth!.user.kind === 'customer';
  if (!isCustomer) await requireManagerClaim(param(req, 'id'), req);
  if (!isCustomer && !hasPermission(req.auth!.permissions, 'requests.edit')) throw forbidden();
  if (isCustomer && body.replacesDocumentId) throw badRequest('جایگزینی مدرک مشتری بر اساس نیازمندی پرونده انجام می‌شود.');
  const snapshotService = (request.snapshot as any)?.service ?? {};
  const serviceDocuments = Array.isArray(snapshotService.documents) ? snapshotService.documents : [];
  const fileFields = Array.isArray(snapshotService.form) ? snapshotService.form.filter((field: any) => field.type === 'file') : [];
  const requirement = serviceDocuments.find((document: any) => document.key === body.requirementKey);
  const fileField = fileFields.find((field: any) => `field:${field.key}` === body.requirementKey);
  if (body.requirementKey && !requirement && !fileField) throw badRequest('شناسه مدرک با فرم زمان ثبت درخواست سازگار نیست.');
  if (isCustomer && (serviceDocuments.length > 0 || fileFields.length > 0) && !body.requirementKey) {
    throw badRequest('برای پیوست‌کردن مدرک، نیازمندی مرتبط را انتخاب کنید.');
  }
  const attachmentTitle = requirement?.title ?? fileField?.label ?? body.title ?? 'مدرک ارسالی';

  if (body.customerDocumentId) {
    // Profile-document reuse is a customer decision and requires confirmation.
    if (!isCustomer) throw forbidden('استفاده دوباره از مدارک پروفایل فقط با تأیید مشتری انجام می‌شود.');
    await reuseDocumentInRequest({
      documentId: body.customerDocumentId,
      requestId: request!.id,
      customerId: req.auth!.user.id,
      confirm: body.confirmReuse === true,
      requirementKey: body.requirementKey ?? null,
      title: attachmentTitle,
      actor: { id: req.auth!.user.id, name: req.auth!.user.fullName },
    });
    return ok(res, await safeRequest(req, param(req, 'id')));
  }

  await attachDocument(param(req, 'id'), body.fileId!, attachmentTitle,
    { id: req.auth!.user.id, name: req.auth!.user.fullName }, isCustomer ? 'customer' : 'staff',
    { requirementKey: body.requirementKey ?? null, replacesDocumentId: body.replacesDocumentId ?? null });

  // Keep the customer's archive in step, on the server.
  //
  // "The office already has my national card, so why am I uploading it again?"
  // is only answerable if the copy that was attached to the *first* request is
  // also in the archive. The app did that after an upload; the web request page
  // made it an optional modal, so the archive filled up on one client and
  // stayed empty on the other, and the next request re-asked for everything.
  // Doing it here means both clients — and the next one — behave the same, and
  // it needs no new checkbox for the customer to forget.
  //
  // Crucially this is a `pending` archive entry, not an approval: the next
  // request still shows it, the customer still confirms reuse, and a reviewer
  // still decides. What must never happen is the app silently treating an
  // unreviewed upload as approved.
  if (isCustomer && requirement?.documentType) {
    await archiveRequestDocument({
      customerId: req.auth!.user.id,
      fileId: body.fileId!,
      docType: requirement.documentType,
      title: attachmentTitle,
      actor: { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip },
    });
  }

  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.post('/:id/documents/:docId/review', requirePermission('documents.view', 'documents.approve'), asyncRoute(async (req, res) => {
  const body = z.object({
    decision: z.enum(['approved', 'rejected']),
    note: z.string().max(1000).optional(),
  }).parse(req.body);
  const request = await loadAuthorized(param(req, 'id'), req);
  await requireManagerClaim(param(req, 'id'), req);
  const doc = await one<{ request_id: string; kind: string; status: string }>('SELECT request_id, kind, status FROM request_documents WHERE id = ? AND request_id = ?', [param(req, 'docId'), param(req, 'id')]);
  if (!doc) throw notFound('مدرک یافت نشد.');
  if(doc.kind==='staff'&&!officeScope(req.auth!))throw forbidden('تأیید فایل نتیجه فقط توسط مدیریت مجاز است.');
  const review = await reviewDocument(param(req, 'docId'), body.decision, body.note, { id: req.auth!.user.id, name: req.auth!.user.fullName, ip: req.ip });
  if (doc.kind === 'customer' && doc.status !== body.decision) {
    if (body.decision === 'approved') {
      await notifyDocumentApproval(request.customerId, request.id, request.trackingCode, review.eventId).catch(() => undefined);
    } else {
      await notifyUser(request.customerId, {
        title: 'مدرک نیاز به اصلاح دارد',
        body: `یکی از مدارک پرونده ${request.trackingCode} رد شد؛ برای مشاهده دلیل و ارسال مجدد، پرونده را باز کنید.`,
        kind: 'warning', link: `/app/requests/${request.id}`, eventType: 'document_rejected',
        idempotencyKey: `document-review:${review.eventId}`,
        sms: { eventCode: 'document_rejected', variables: { tracking_code: request.trackingCode } },
      }).catch(() => undefined);
    }
  }
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.post('/:id/cancel', asyncRoute(async (req, res) => {
  const body = z.object({ reason: z.string().max(1000).optional() }).parse(req.body);
  const request = await loadAuthorized(param(req, 'id'), req);
  if (req.auth!.user.kind !== 'customer') throw badRequest('لغو توسط کارشناس از مسیر تغییر وضعیت انجام می‌شود.');
  const updated = await customerCancel(param(req, 'id'), req.auth!.user.id, body.reason ?? '', { id: req.auth!.user.id, name: req.auth!.user.fullName });
  ok(res, await safeRequest(req, param(req, 'id')));
}));

requestsRouter.get('/:id/timeline', asyncRoute(async (req, res) => {
  const request = await loadAuthorized(param(req, 'id'), req);
  ok(res, request!.events);
}));
