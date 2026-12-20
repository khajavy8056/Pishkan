import { badRequest, conflict, forbidden, notFound } from '../../http/errors.js';
import { encryptSecret, decryptSecret, id } from '../../lib/crypto.js';
import { one, run, tx, nowIso } from '../../db/index.js';
import { writeAudit } from '../audit/service.js';

export const REQUEST_VERIFICATION_CODE_TTL_MS = 5 * 60_000;

export type RequestVerificationCodeInvalidationReason =
  | 'stage_changed'
  | 'status_changed'
  | 'case_closed'
  | 'assignment_changed';

export async function invalidateActiveRequestVerificationCode(
  requestId: string,
  reason: RequestVerificationCodeInvalidationReason,
): Promise<number> {
  const ts = nowIso();
  return (await run(
    `UPDATE request_verification_codes
     SET status='cancelled', encrypted_code=NULL, completed_at=?, completion_reason=?
     WHERE request_id=? AND status IN ('requested','submitted')`,
    [ts, reason, requestId],
  )).changes;
}

export interface RequestVerificationCodeState {
  id: string;
  status: 'requested' | 'submitted' | 'used' | 'invalidated' | 'expired' | 'cancelled';
  stageIndex: number;
  stageTitle: string;
  requestedAt: string;
  expiresAt: string;
  submittedAt: string | null;
  completedAt: string | null;
  completionReason: string | null;
}

const ACTIVE_STATUSES = ['requested', 'submitted'] as const;
const CLOSED_REQUEST_STATUSES = ['completed', 'cancelled', 'canceled', 'rejected'];

type StaleChallengeReason = 'timeout' | RequestVerificationCodeInvalidationReason;
type LiveRequestState = { current_step: number; status: string; assigned_to: string | null };

async function invalidateIfStaleChallenge(row: any, request: LiveRequestState): Promise<StaleChallengeReason | null> {
  if (!ACTIVE_STATUSES.includes(row.status)) return null;

  let status: 'expired' | 'cancelled' | null = null;
  let reason: StaleChallengeReason | null = null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    status = 'expired';
    reason = 'timeout';
  } else if (CLOSED_REQUEST_STATUSES.includes(request.status)) {
    status = 'cancelled';
    reason = 'case_closed';
  } else if (String(row.assigned_to_at_request ?? row.requested_by) !== String(request.assigned_to ?? '')) {
    status = 'cancelled';
    reason = 'assignment_changed';
  } else if (Number(row.stage_index) !== Number(request.current_step)) {
    status = 'cancelled';
    reason = 'stage_changed';
  } else if (String(row.requested_status) !== String(request.status)) {
    status = 'cancelled';
    reason = 'status_changed';
  }

  if (!status || !reason) return null;
  const completedAt = nowIso();
  const updated = await run(
    `UPDATE request_verification_codes SET status=?, encrypted_code=NULL,
       completed_at=?, completion_reason=? WHERE id=? AND status IN ('requested','submitted')`,
    [status, completedAt, reason, row.id],
  );
  if (!updated.changes) return null;
  row.status = status;
  row.encrypted_code = null;
  row.completed_at = completedAt;
  row.completion_reason = reason;
  return reason;
}

function publicState(row: any): RequestVerificationCodeState {
  return {
    id: String(row.id),
    status: row.status,
    stageIndex: Number(row.stage_index),
    stageTitle: String(row.stage_title ?? ''),
    requestedAt: String(row.requested_at),
    expiresAt: String(row.expires_at),
    submittedAt: row.submitted_at ?? null,
    completedAt: row.completed_at ?? null,
    completionReason: row.completion_reason ?? null,
  };
}

/** Convert Persian and Arabic-Indic digits without ever echoing the secret. */
export function normalizeVerificationCode(value: unknown): string {
  const raw = String(value ?? '').trim();
  const normalized = raw.replace(/[\u06F0-\u06F9\u0660-\u0669]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
  if (!/^\d{4,12}$/.test(normalized)) {
    throw badRequest('کد باید فقط شامل ۴ تا ۱۲ رقم باشد.');
  }
  return normalized;
}

async function latestChallenge(requestId: string) {
  return one<any>(
    `SELECT * FROM request_verification_codes WHERE request_id=?
     ORDER BY CASE WHEN status IN ('requested','submitted') THEN 0 ELSE 1 END, requested_at DESC, id DESC LIMIT 1`,
    [requestId],
  );
}

/**
 * Sanitized state only. The encrypted value is never part of a case-detail
 * response; a staff member must make a separate, audited reveal request.
 */
export async function getRequestVerificationCodeState(requestId: string): Promise<RequestVerificationCodeState | null> {
  return tx(async () => {
    await run('UPDATE requests SET updated_at=updated_at WHERE id=?', [requestId]);
    const current = await one<LiveRequestState>('SELECT current_step,status,assigned_to FROM requests WHERE id=?', [requestId]);
    if (!current) return null;
    const row = await latestChallenge(requestId);
    if (!row) return null;
    await invalidateIfStaleChallenge(row, current);
    return publicState(row);
  });
}

export async function createRequestVerificationCode(input: {
  requestId: string;
  currentStep: number;
  requestStatus: string;
  stageTitle: string;
  actorId: string;
  actorName: string;
  /** Only set by the route after checking the office manager's approval permission. */
  allowAuthorizedManager?: boolean;
  ip?: string;
}): Promise<RequestVerificationCodeState> {
  const result = await tx(async () => {
    // Serialise concurrent starts on both SQLite and PostgreSQL before checking
    // the partial unique index for one active challenge per case.
    const locked = await run('UPDATE requests SET updated_at=updated_at WHERE id=?', [input.requestId]);
    if (!locked.changes) throw notFound('درخواست یافت نشد.');
    const requestRow = await one<LiveRequestState>('SELECT current_step,status,assigned_to FROM requests WHERE id=?', [input.requestId]);
    if (!requestRow) throw notFound('درخواست یافت نشد.');
    if (CLOSED_REQUEST_STATUSES.includes(requestRow.status)) throw conflict('برای پروندهٔ بسته‌شده نمی‌توان کد درخواست کرد.');
    if (!['assigned', 'in_progress', 'waiting_documents', 'waiting_customer', 'under_review'].includes(requestRow.status)) {
      throw conflict('در وضعیت فعلی پرونده امکان درخواست کد تأیید وجود ندارد.');
    }
    if (requestRow.status !== input.requestStatus) throw conflict('وضعیت پرونده تغییر کرده است؛ صفحه را تازه‌سازی کنید.');
    if (requestRow.assigned_to !== input.actorId && !input.allowAuthorizedManager) {
      throw forbidden('فقط کارشناس مسئول یا مدیر مجاز همین پرونده می‌تواند درخواست کد بفرستد.');
    }
    const stageIndex = Math.max(0, Math.trunc(Number(input.currentStep) || 0));
    if (Number(requestRow.current_step) !== stageIndex) throw conflict('مرحلهٔ پرونده تغییر کرده است؛ صفحه را تازه‌سازی کنید.');

    const previous = await latestChallenge(input.requestId);
    if (previous && ACTIVE_STATUSES.includes(previous.status)) {
      await invalidateIfStaleChallenge(previous, requestRow);
      if (ACTIVE_STATUSES.includes(previous.status)) {
        throw conflict('برای این پرونده یک درخواست کد فعال است؛ همان درخواست را پیگیری کنید.');
      }
    }

    const requestedAt = nowIso();
    const expiresAt = new Date(Date.now() + REQUEST_VERIFICATION_CODE_TTL_MS).toISOString();
    const challengeId = id('vcode');
    const stageTitle = String(input.stageTitle ?? '').trim().slice(0, 200) || 'مرحلهٔ جاری';
    await run(
      `INSERT INTO request_verification_codes
       (id,request_id,requested_by,requested_status,stage_index,stage_title,assigned_to_at_request,status,encrypted_code,requested_at,expires_at)
       VALUES (?,?,?,?,?,?,?,'requested',NULL,?,?)`,
      [challengeId, input.requestId, input.actorId, requestRow.status, stageIndex, stageTitle, requestRow.assigned_to ?? '', requestedAt, expiresAt],
    );
    await writeAudit({
      actorId: input.actorId, actorName: input.actorName, action: 'request.verification_code.request',
      entityType: 'request', entityId: input.requestId,
      after: { challengeId, stageIndex, stageTitle, expiresAt, status: 'requested' }, ip: input.ip,
    });
    return { challengeId, stageIndex, stageTitle, requestedAt, expiresAt };
  });

  return {
    id: result.challengeId, status: 'requested', stageIndex: result.stageIndex, stageTitle: result.stageTitle,
    requestedAt: result.requestedAt, expiresAt: result.expiresAt, submittedAt: null,
    completedAt: null, completionReason: null,
  };
}

export async function submitRequestVerificationCode(input: {
  requestId: string;
  challengeId: string;
  customerId: string;
  value: unknown;
}): Promise<RequestVerificationCodeState> {
  // Keep this local. It is never included in an error, audit row or event.
  const normalized = normalizeVerificationCode(input.value);
  const result = await tx(async () => {
    await run('UPDATE requests SET updated_at=updated_at WHERE id=?', [input.requestId]);
    const row = await one<any>(
      `SELECT c.*, r.current_step AS live_current_step, r.status AS live_status, r.assigned_to AS live_assigned_to
       FROM request_verification_codes c JOIN requests r ON r.id=c.request_id
       WHERE c.id=? AND c.request_id=? AND r.customer_id=?`,
      [input.challengeId, input.requestId, input.customerId],
    );
    if (!row) return { error: 'missing' as const };
    const stale = await invalidateIfStaleChallenge(row, {
      current_step: row.live_current_step, status: row.live_status, assigned_to: row.live_assigned_to,
    });
    if (stale) {
      if (stale === 'timeout') return { error: 'expired' as const };
      if (stale === 'case_closed') return { error: 'closed' as const };
      return { error: stale };
    }
    if (row.status !== 'requested') return { error: 'inactive' as const };
    const submittedAt = nowIso();
    const updated = await run(
      `UPDATE request_verification_codes SET status='submitted', encrypted_code=?, submitted_at=?, consented_at=?
       WHERE id=? AND status='requested'`,
      [encryptSecret(normalized), submittedAt, submittedAt, row.id],
    );
    if (!updated.changes) return { error: 'inactive' as const };
    await writeAudit({
      actorId: input.customerId, action: 'request.verification_code.submit', entityType: 'request', entityId: input.requestId,
      after: { challengeId: row.id, stageIndex: Number(row.stage_index), status: 'submitted', consentedAt: submittedAt },
    });
    return { row: { ...row, status: 'submitted', submitted_at: submittedAt } };
  });

  if ('error' in result) {
    if (result.error === 'missing') throw notFound('درخواست کد برای این پرونده فعال نیست.');
    if (result.error === 'closed') throw conflict('پرونده بسته شده است؛ کد ثبت نشد.');
    if (result.error === 'expired') throw conflict('مهلت ثبت کد تمام شده است؛ از کارشناس بخواهید درخواست تازه‌ای بفرستد.');
    if (result.error === 'stage_changed') throw conflict('مرحلهٔ پرونده تغییر کرده است؛ کد این درخواست دیگر پذیرفته نمی‌شود.');
    if (result.error === 'status_changed') throw conflict('وضعیت پرونده تغییر کرده است؛ کد این درخواست دیگر پذیرفته نمی‌شود.');
    if (result.error === 'assignment_changed') throw conflict('مسئول پرونده تغییر کرده است؛ کد این درخواست دیگر پذیرفته نمی‌شود.');
    throw conflict('این درخواست کد دیگر فعال نیست.');
  }
  return publicState(result.row);
}

export async function revealRequestVerificationCode(input: {
  requestId: string;
  challengeId: string;
  actorId: string;
  actorName: string;
  ip?: string;
}): Promise<{ code: string; state: RequestVerificationCodeState }> {
  const result = await tx(async () => {
    await run('UPDATE requests SET updated_at=updated_at WHERE id=?', [input.requestId]);
    const row = await one<any>(
      `SELECT c.*, r.current_step AS live_current_step, r.status AS live_status, r.assigned_to AS live_assigned_to
       FROM request_verification_codes c JOIN requests r ON r.id=c.request_id
       WHERE c.id=? AND c.request_id=?`,
      [input.challengeId, input.requestId],
    );
    if (!row) return { error: 'missing' as const };
    const stale = await invalidateIfStaleChallenge(row, {
      current_step: row.live_current_step, status: row.live_status, assigned_to: row.live_assigned_to,
    });
    if (stale) {
      if (stale === 'timeout') return { error: 'expired' as const };
      if (stale === 'case_closed') return { error: 'closed' as const };
      return { error: stale };
    }
    if (row.status !== 'submitted' || !row.encrypted_code) return { error: 'inactive' as const };
    const code = decryptSecret(row.encrypted_code);
    if (!code) return { error: 'unreadable' as const };
    await writeAudit({
      actorId: input.actorId, actorName: input.actorName, action: 'request.verification_code.reveal',
      entityType: 'request', entityId: input.requestId,
      after: { challengeId: row.id, stageIndex: Number(row.stage_index), status: 'submitted' }, ip: input.ip,
    });
    return { code, row };
  });

  if ('error' in result) {
    if (result.error === 'missing') throw notFound('درخواست کد برای این پرونده یافت نشد.');
    if (result.error === 'closed') throw conflict('پرونده بسته شده است.');
    if (result.error === 'stage_changed') throw conflict('مرحلهٔ پرونده تغییر کرده است؛ کد دیگر قابل مشاهده نیست.');
    if (result.error === 'status_changed') throw conflict('وضعیت پرونده تغییر کرده است؛ کد دیگر قابل مشاهده نیست.');
    if (result.error === 'assignment_changed') throw conflict('مسئول پرونده تغییر کرده است؛ کد دیگر قابل مشاهده نیست.');
    if (result.error === 'expired') throw conflict('مهلت کد تمام شده است؛ درخواست تازه‌ای از مشتری بفرستید.');
    if (result.error === 'unreadable') throw conflict('کد قابل بازیابی نیست؛ از مشتری درخواست تازه‌ای بفرستید.');
    throw conflict('کد هنوز توسط مشتری ثبت نشده است یا قبلاً پاک شده است.');
  }
  return { code: result.code, state: publicState(result.row) };
}

export async function completeRequestVerificationCode(input: {
  requestId: string;
  challengeId: string;
  actorId: string;
  actorName: string;
  outcome: 'used' | 'invalidated' | 'cancelled';
  ip?: string;
}): Promise<RequestVerificationCodeState> {
  const result = await tx(async () => {
    await run('UPDATE requests SET updated_at=updated_at WHERE id=?', [input.requestId]);
    const row = await one<any>(
      `SELECT c.*, r.current_step AS live_current_step, r.status AS live_status, r.assigned_to AS live_assigned_to
       FROM request_verification_codes c JOIN requests r ON r.id=c.request_id
       WHERE c.id=? AND c.request_id=?`,
      [input.challengeId, input.requestId],
    );
    if (!row) return { error: 'missing' as const };
    const stale = await invalidateIfStaleChallenge(row, {
      current_step: row.live_current_step, status: row.live_status, assigned_to: row.live_assigned_to,
    });
    if (stale) {
      if (stale === 'timeout') return { error: 'expired' as const };
      if (stale === 'case_closed') return { error: 'closed' as const };
      return { error: stale };
    }
    const allowed = input.outcome === 'cancelled'
      ? ['requested', 'submitted'].includes(row.status)
      : row.status === 'submitted';
    if (!allowed || !ACTIVE_STATUSES.includes(row.status)) return { error: 'inactive' as const };
    const status = input.outcome;
    const completedAt = nowIso();
    await run(
      `UPDATE request_verification_codes SET status=?, encrypted_code=NULL,
         completed_at=?, completion_reason=? WHERE id=? AND status IN ('requested','submitted')`,
      [status, completedAt, input.outcome, row.id],
    );
    await writeAudit({
      actorId: input.actorId, actorName: input.actorName, action: `request.verification_code.${input.outcome}`,
      entityType: 'request', entityId: input.requestId,
      before: { challengeId: row.id, stageIndex: Number(row.stage_index), status: row.status },
      after: { challengeId: row.id, stageIndex: Number(row.stage_index), status }, ip: input.ip,
    });
    return { row: { ...row, status, encrypted_code: null, completed_at: completedAt, completion_reason: input.outcome } };
  });

  if ('error' in result) {
    if (result.error === 'missing') throw notFound('درخواست کد برای این پرونده یافت نشد.');
    if (result.error === 'closed') throw conflict('پرونده بسته شده است.');
    if (result.error === 'stage_changed') throw conflict('مرحلهٔ پرونده تغییر کرده است. کد دیگر به این مرحله مربوط نیست.');
    if (result.error === 'status_changed') throw conflict('وضعیت پرونده تغییر کرده است؛ کد دیگر معتبر نیست.');
    if (result.error === 'assignment_changed') throw conflict('مسئول پرونده تغییر کرده است؛ کد دیگر معتبر نیست.');
    if (result.error === 'expired') throw conflict('مهلت کد تمام شده است؛ کد تازه درخواست کنید.');
    throw conflict('این درخواست کد دیگر فعال نیست.');
  }
  return publicState(result.row);
}

/** Clear ciphertext when its short lifetime or its case context has changed. */
export async function expireStaleRequestVerificationCodes(): Promise<number> {
  const ts = nowIso();
  const result = await run(
    `UPDATE request_verification_codes
     SET status=CASE WHEN expires_at <= ? THEN 'expired' ELSE 'cancelled' END,
         encrypted_code=NULL, completed_at=?,
         completion_reason=CASE
           WHEN expires_at <= ? THEN 'timeout'
           WHEN EXISTS (SELECT 1 FROM requests r WHERE r.id=request_verification_codes.request_id
             AND r.status IN ('completed','cancelled','canceled','rejected')) THEN 'case_closed'
           WHEN EXISTS (SELECT 1 FROM requests r WHERE r.id=request_verification_codes.request_id
             AND COALESCE(r.assigned_to,'') <> COALESCE(request_verification_codes.assigned_to_at_request, request_verification_codes.requested_by)) THEN 'assignment_changed'
           WHEN EXISTS (SELECT 1 FROM requests r WHERE r.id=request_verification_codes.request_id
             AND r.current_step <> request_verification_codes.stage_index) THEN 'stage_changed'
           ELSE 'status_changed'
         END
     WHERE status IN ('requested','submitted')
       AND (expires_at <= ? OR EXISTS (
         SELECT 1 FROM requests r WHERE r.id=request_verification_codes.request_id
           AND (r.status IN ('completed','cancelled','canceled','rejected')
             OR COALESCE(r.assigned_to,'') <> COALESCE(request_verification_codes.assigned_to_at_request, request_verification_codes.requested_by)
             OR r.current_step <> request_verification_codes.stage_index
             OR r.status <> request_verification_codes.requested_status)
       ))`,
    [ts, ts, ts, ts],
  );
  return result.changes;
}

let sweeper: NodeJS.Timeout | null = null;
export function startRequestVerificationCodeSweeper(): void {
  if (sweeper) return;
  void expireStaleRequestVerificationCodes().catch(() => console.error('[request-code] expiry sweep failed'));
  sweeper = setInterval(() => {
    void expireStaleRequestVerificationCodes().catch(() => console.error('[request-code] expiry sweep failed'));
  }, 30_000);
  sweeper.unref?.();
}

export function stopRequestVerificationCodeSweeper(): void {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}
