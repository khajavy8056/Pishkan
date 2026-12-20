import { q, run, one, nowIso, jsonStringify, jsonParse, txSavepoint, hasActiveTransaction } from '../../db/index.js';
import { currentRequestId } from '../../lib/request-context.js';
import { id } from '../../lib/crypto.js';
import { safeErrorText } from '../../lib/safe-log.js';

export interface AuditInput {
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
}

const LIVE_AUDIT_ACTIONS = new Set([
  'request.status', 'request.step', 'request.assign', 'request.auto_assign', 'request.deadline',
  'request.deliver', 'request.handoff', 'request.handoff_decide', 'request.external_invoice',
  'request.document_review_reconciled',
  'request.verification_code.request', 'request.verification_code.submit', 'request.verification_code.reveal',
  'request.verification_code.used', 'request.verification_code.invalidated', 'request.verification_code.cancelled',
  'invoice.create', 'invoice.void', 'payment.create', 'payment.confirm', 'payment.refund', 'expense.create',
  'customer_document.create', 'customer_document.delete', 'customer_document.review', 'customer_document.reuse',
  'settings.update', 'settings.reset', 'service.create', 'service.create_custom', 'service.update',
  'service.archive', 'service.pricing_import', 'category.create', 'category.update',
  'backup.create', 'backup.auto', 'backup.auto_db', 'backup.drill', 'backup.external_transfer',
  'backup.external_retention', 'backup.restore_package',
  'payroll.contract.create', 'payroll.contract.close', 'payroll.salary.pay', 'payroll.withdrawal.request',
  'payroll.withdrawal.pay', 'payroll.commissions_reconcile', 'referral.reward',
  'blog.category.create', 'blog.category.update', 'blog.category.delete', 'blog.post.create', 'blog.post.delete',
  'blog.comment.decision', 'blog.comment.delete', 'app.banner.create', 'app.banner.update', 'app.banner.delete',
  'app.banner.reorder', 'mailbox.create', 'mailbox.delete', 'mailbox.password',
  'guard.ip.block', 'guard.ip.unblock', 'guard.ip.auto_blocked', 'guard.event.ack',
  'guard.quarantine.manual', 'guard.quarantine.restore', 'auth.password_changed', 'auth.mfa_reset_cli',
  'auth.mfa_recovery_requested', 'auth.mfa_recovery_proved', 'auth.mfa_recovery_approved',
]);

/**
 * Sensitive records for every privileged action. Never throws into the request path.
 *
 * The insert runs inside a savepoint when a transaction is open (the usual case:
 * the audit row is written from within the business transaction). Without it a
 * failure here — a constraint, a column that does not exist yet during an
 * upgrade — would abort the whole PostgreSQL transaction, and the business
 * operation that had already succeeded would then fail on its own next read
 * with "current transaction is aborted". SQLite never showed this because it
 * keeps accepting statements after an error.
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  try {
    await txSavepoint((db) => db.run(
      `INSERT INTO audit_logs (id, actor_id, actor_name, action, entity_type, entity_id, before_data, after_data, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id('aud'),
        input.actorId ?? null,
        input.actorName ?? null,
        input.action,
        input.entityType ?? null,
        input.entityId ?? null,
        input.before === undefined ? null : jsonStringify(input.before),
        input.after === undefined ? null : jsonStringify(input.after),
        input.ip ?? null,
        nowIso(),
      ],
    ));
    if (LIVE_AUDIT_ACTIONS.has(input.action)) {
      const requestId = currentRequestId();
      const request = requestId && /^[a-f0-9]{32}$/.test(requestId) ? requestId : '-';
      const entity = input.entityId && /^(?:pay|req|inv|wtx)_[0-9a-z]{12}$/.test(input.entityId) ? input.entityId : '-';
      // No actor, before/after data, customer text, credentials or provider payload.
      console.info(`[audit] action=${input.action} request=${request} entity=${entity} scope=${hasActiveTransaction() ? 'provisional' : 'outside_transaction'}`);
    }
  } catch (err) {
    console.error(`[audit] failed to persist audit entry: ${safeErrorText(err)}`);
  }
}

export async function listAudit(params: {
  page: number; pageSize: number; action?: string; entityType?: string; actorId?: string;
}) {
  const where: string[] = [];
  const args: any[] = [];
  if (params.action) { where.push('action LIKE ?'); args.push(`%${params.action}%`); }
  if (params.entityType) { where.push('entity_type = ?'); args.push(params.entityType); }
  if (params.actorId) { where.push('actor_id = ?'); args.push(params.actorId); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await one<{ c: number }>(`SELECT COUNT(*) AS c FROM audit_logs ${clause}`, args);
  const rows = await q(
    `SELECT * FROM audit_logs ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...args, params.pageSize, (params.page - 1) * params.pageSize],
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      actorName: r.actor_name,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      before: jsonParse<any>(r.before_data, null),
      after: jsonParse<any>(r.after_data, null),
      ip: r.ip,
      createdAt: r.created_at,
    })),
    total: Number(total?.c ?? 0),
  };
}

export async function pruneAudit(days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await run('DELETE FROM audit_logs WHERE created_at < ?', [cutoff]);
  return res.changes;
}
