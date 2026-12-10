/**
 * Structured system logger.
 *
 * Every operational event lands in `system_logs` with a category, level and the
 * technical identifiers needed to follow it (request id, correlation id,
 * request/transaction id). Business-critical mutations additionally keep their
 * own audit trail; this table is the searchable operational view.
 *
 * Rules:
 *   - never throws into the request path (logging must not break a request);
 *   - never stores passwords, OTP codes, tokens, API keys, card data or raw
 *     gateway payloads (key-based redaction + `sanitizeLogText`);
 *   - writes are bounded (details are truncated, message length capped).
 *   - file archive is best-effort (daily JSONL) and never blocks business work.
 */
import os from 'node:os';
import { one, q, run, nowIso, txSavepoint, hasActiveTransaction } from '../../db/index.js';
import { currentRequestId } from '../../lib/request-context.js';
import { id } from '../../lib/crypto.js';
import { safeErrorText, sanitizeLogText } from '../../lib/safe-log.js';
import { appendLogFile, LOG_RETENTION_DAYS, listLogArchiveDays, logArchiveDir, pruneLogFiles, readLogFileLines, logSinkState } from './file-sink.js';

export { LOG_RETENTION_DAYS, listLogArchiveDays, logArchiveDir, pruneLogFiles, readLogFileLines, logSinkState };

export const LOG_LEVELS = ['TRACE', 'DEBUG', 'INFO', 'NOTICE', 'WARNING', 'ERROR', 'CRITICAL', 'ALERT', 'EMERGENCY', 'SECURITY'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  TRACE: 5,
  DEBUG: 10,
  INFO: 20,
  NOTICE: 25,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
  ALERT: 55,
  EMERGENCY: 60,
  SECURITY: 60,
};

export const LOG_CATEGORIES = [
  'auth', 'admin', 'staff', 'request', 'document', 'payment', 'wallet',
  'api', 'server', 'database', 'gateway', 'file', 'settings', 'security',
  'network', 'background', 'backup',
] as const;
export type LogCategory = (typeof LOG_CATEGORIES)[number];

export interface LogInput {
  level: LogLevel;
  category: LogCategory;
  action: string;
  message?: string;
  actorId?: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  ip?: string | null;
  requestId?: string | null;
  correlationId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  transactionId?: string | null;
  result?: 'success' | 'failure' | 'denied' | 'partial';
  errorCode?: string | null;
  details?: Record<string, unknown> | null;
  durationMs?: number | null;
  source?: string;
  /** Logical module / component name (stored in details.module and file archive). */
  module?: string | null;
}

/** Simple runtime threshold; the monitoring module syncs it from settings. */
let minimum: LogLevel = 'INFO';
export function setMinimumLevel(level: string | null | undefined) {
  const candidate = String(level ?? '').toUpperCase() as LogLevel;
  if (LOG_LEVELS.includes(candidate)) minimum = candidate;
}
export function minimumLevel(): LogLevel { return minimum; }

const SENSITIVE_KEY = /pass|secret|token|authorization|cookie|otp|code$|card|cvv|merchant|api[_-]?key|authority|private[_-]?key|encryption|session|bearer/i;
const MAX_DETAILS = 4000;

/** Key-based redaction for structured details. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (depth > 4) return '[depth]';
  if (typeof value === 'string') return sanitizeLogText(value, 500);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => redact(entry, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 60)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redact(entry, depth + 1);
    }
    return out;
  }
  return '[unsupported]';
}

function serialiseDetails(details: Record<string, unknown> | null | undefined): string | null {
  if (!details) return null;
  try {
    const json = JSON.stringify(redact(details));
    if (json === '{}') return null;
    return json.length > MAX_DETAILS ? `${json.slice(0, MAX_DETAILS)}…` : json;
  } catch {
    return null;
  }
}

// A burst of rejected requests must not create an unbounded backlog of pending
// database writes. Critical business events use their existing awaited path.
let pendingRejections = 0;
let droppedRejections = 0;
let rejectionWindow = 0;
let rejectionLines = 0;
let suppressedRejectionLines = 0;

const JOURNAL_ACTIONS = new Set([
  'api.error', 'api.rejected', 'api.slow', 'auth.login.failure', 'auth.otp.request.failure',
  'request.create', 'request.claim', 'request.force_assign', 'payment.start',
  'payment.start.error', 'payment.verify.error', 'payment.callback.duplicate',
  'payment.callback.invalid', 'payment.failed', 'payment.confirmed',
  'wallet.purchase', 'wallet.topup', 'wallet.refund', 'wallet.correction',
  'db.connection.lost', 'db.query.failed', 'process.uncaught_exception', 'process.unhandled_rejection',
  'background.job.failed', 'background.job.slow', 'log.retention.prune', 'log.file.write_failed',
  'backup.auto', 'backup.restore', 'backup.verify',
]);

/** Fixed-format journal projection: never output messages, body, query, provider
 * response, identity or arbitrary identifiers. A transaction-local line is
 * explicitly provisional; its database row can still roll back. */
function journalProjection(input: LogInput, httpRequestId?: string) {
  if (!JOURNAL_ACTIONS.has(input.action)) return;
  if (input.action === 'api.rejected') {
    const now = Date.now();
    if (now - rejectionWindow >= 10_000) {
      if (suppressedRejectionLines) console.info(`[trace] action=api.rejected.suppressed count=${suppressedRejectionLines}`);
      rejectionWindow = now; rejectionLines = 0; suppressedRejectionLines = 0;
    }
    if (rejectionLines >= 250) {
      suppressedRejectionLines++;
      if (suppressedRejectionLines === 1 || suppressedRejectionLines % 100 === 0) console.info(`[trace] action=api.rejected.suppressed count=${suppressedRejectionLines}`);
      return;
    }
    rejectionLines++;
  }
  const entity = input.entityId && /^(?:pay|req|inv|wtx|log|alr|backup|job)_[0-9a-z-]{4,64}$/i.test(input.entityId) ? String(input.entityId).slice(0, 80) : '-';
  const errorCode = input.errorCode && /^[a-z0-9_.:-]{1,80}$/i.test(input.errorCode) ? input.errorCode : '-';
  const scope = hasActiveTransaction() ? 'provisional' : 'outside_transaction';
  const request = httpRequestId && /^[a-f0-9]{32}$/.test(httpRequestId) ? httpRequestId : '-';
  const status = typeof input.details?.status === 'number' && input.details.status >= 100 && input.details.status <= 599 ? input.details.status : '-';
  const group = typeof input.details?.routeClass === 'string' && ['auth', 'finance', 'request', 'document', 'monitoring', 'api', 'other'].includes(input.details.routeClass) ? input.details.routeClass : '-';
  const duration = typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : '-';
  const stage = typeof input.details?.stage === 'string' && ['http_parse', 'api_dispatch', 'request_validation', 'request_pricing', 'request_write', 'payment_precheck', 'payment_create', 'gateway_start', 'gateway_persist', 'payment_callback', 'gateway_verify', 'payment_confirm', 'boot', 'shutdown', 'scheduler', 'backup', 'restore', 'db', 'worker'].includes(input.details.stage) ? input.details.stage : '-';
  const reason = typeof input.details?.reason === 'string' && /^[a-z0-9_]{1,60}$/i.test(input.details.reason) ? input.details.reason : '-';
  const method = typeof input.details?.method === 'string' && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER'].includes(input.details.method) ? input.details.method : '-';
  const match = input.details?.routeMatch;
  const candidate = input.details?.route;
  const route = ['api.error', 'api.rejected', 'api.slow'].includes(input.action) && (match === 'template' || match === 'namespace') && typeof candidate === 'string' && /^\/api\/[a-zA-Z0-9_.:/-]{1,240}$/.test(candidate) ? candidate : '-';
  const routeMatch = route !== '-' ? match : 'unmatched';
  console.info(`[trace] ts=${new Date().toISOString()} level=${input.level} method=${method} route=${route} route_match=${routeMatch} action=${input.action} result=${input.result ?? 'success'} request=${request} entity=${entity} code=${errorCode} reason=${reason} status=${status} group=${group} stage=${stage} ms=${duration} scope=${scope}`);
}

function toFileRecord(input: LogInput, httpRequestId: string | undefined, correlationId: string, detailsJson: string | null): Record<string, unknown> {
  let parsedDetails: unknown = null;
  if (detailsJson) { try { parsedDetails = JSON.parse(detailsJson); } catch { parsedDetails = null; } }
  return {
    ts: nowIso(),
    tz: 'UTC',
    level: input.level,
    category: input.category,
    action: input.action,
    result: input.result ?? 'success',
    message: input.message ? sanitizeLogText(input.message, 2000) : null,
    errorCode: input.errorCode ? String(input.errorCode).slice(0, 120) : null,
    service: 'pishkan-api',
    module: input.module ?? input.category,
    source: input.source ?? 'api',
    requestId: httpRequestId ?? null,
    correlationId,
    actorId: input.actorId ?? null,
    actorName: input.actorName ? sanitizeLogText(input.actorName, 120) : null,
    actorRole: input.actorRole ?? null,
    ip: input.ip ? String(input.ip).slice(0, 60) : null,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    transactionId: input.transactionId ?? null,
    durationMs: input.durationMs === undefined || input.durationMs === null ? null : Math.max(0, Math.round(input.durationMs)),
    details: parsedDetails,
    pid: process.pid,
    host: os.hostname(),
  };
}

/** Persist one log line. Never throws. */
export async function logEvent(input: LogInput): Promise<void> {
  const httpRequestId = input.requestId ?? currentRequestId();
  try { journalProjection(input, httpRequestId); } catch { /* Diagnostics must not break the caller. */ }
  const boundedRejection = input.action === 'api.rejected';
  if (boundedRejection) {
    if (pendingRejections >= 100) {
      droppedRejections++;
      if (droppedRejections === 1 || droppedRejections % 100 === 0) {
        try { console.error(`[log] api.rejected dropped count=${droppedRejections} reason=backlog`); } catch { /* best effort */ }
      }
      return;
    }
    pendingRejections++;
  }
  try {
    // Fixed, operationally important actions remain visible at high thresholds;
    // ordinary request noise is still governed by the configured level.
    if (!JOURNAL_ACTIONS.has(input.action) && LEVEL_WEIGHT[input.level] < LEVEL_WEIGHT[minimum]) return;
    // Business events within a request inherit its HTTP id automatically.
    const correlationId = input.correlationId
      ? String(input.correlationId).slice(0, 100)
      : httpRequestId ? String(httpRequestId).slice(0, 100) : id('corr');
    const detailsJson = serialiseDetails({ ...(input.details ?? {}), ...(input.module ? { module: input.module } : {}) });
    // Savepoint: a failed log write must not abort the enclosing PostgreSQL
    // transaction, or the request that was otherwise fine would fail later with
    // "current transaction is aborted". SQLite tolerated it silently.
    await txSavepoint((db) => db.run(
      `INSERT INTO system_logs (id, created_at, level, category, action, actor_id, actor_name, actor_role, ip,
        request_id, correlation_id, entity_type, entity_id, transaction_id, result, message, error_code, details,
        duration_ms, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id('log'), nowIso(), input.level, input.category, input.action,
        input.actorId ?? null, input.actorName ? sanitizeLogText(input.actorName, 120) : null, input.actorRole ?? null,
        input.ip ? String(input.ip).slice(0, 60) : null,
        httpRequestId ? String(httpRequestId).slice(0, 100) : null,
        correlationId,
        input.entityType ?? null, input.entityId ?? null, input.transactionId ?? null,
        input.result ?? 'success',
        input.message ? sanitizeLogText(input.message, 2000) : null,
        input.errorCode ? String(input.errorCode).slice(0, 120) : null,
        detailsJson,
        input.durationMs === undefined || input.durationMs === null ? null : Math.max(0, Math.round(input.durationMs)),
        input.source ?? 'api',
      ],
    ));
    // File archive is separate from DB write; a DB failure must not skip the
    // file record and a file failure must not affect the DB path.
    try { appendLogFile(toFileRecord(input, httpRequestId, correlationId, detailsJson)); } catch { /* best effort */ }
  } catch (error) {
    // Logging failure must never break the caller; keep a bounded console note.
    try { console.error('[log] persist failed:', safeErrorText(error, 200)); } catch { /* best effort */ }
    // Last-chance file record so incidents are not invisible when DB is down.
    try {
      const correlationId = input.correlationId ?? httpRequestId ?? id('corr');
      appendLogFile(toFileRecord(input, httpRequestId, correlationId, serialiseDetails(input.details ?? null)));
    } catch { /* best effort */ }
  } finally {
    if (boundedRejection) pendingRejections--;
  }
}

/** Fire-and-forget variant for hot paths. */
export function logAsync(input: LogInput): void {
  void logEvent(input);
}

/* --------------------------------- reading -------------------------------- */

export interface LogFilter {
  page?: number;
  pageSize?: number;
  level?: string;
  levels?: string[];
  category?: string;
  action?: string;
  actorId?: string;
  actorRole?: string;
  requestId?: string;
  transactionId?: string;
  entityId?: string;
  result?: string;
  search?: string;
  from?: string;
  to?: string;
}

/** Immutable-column guard used for audit/search exports. */
const SAFE_COLUMN: Record<string, string> = {
  level: 'level', category: 'category', action: 'action', actorId: 'actor_id',
  actorRole: 'actor_role', requestId: 'request_id', transactionId: 'transaction_id',
  entityId: 'entity_id', result: 'result',
};

export async function listLogs(filter: LogFilter) {
  const page = Math.max(1, Number(filter.page ?? 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(filter.pageSize ?? 50) || 50));
  const where: string[] = [];
  const args: any[] = [];
  for (const [key, column] of Object.entries(SAFE_COLUMN)) {
    const value = (filter as any)[key];
    if (value) { where.push(`${column} = ?`); args.push(String(value)); }
  }
  if (filter.levels?.length) {
    const levels = filter.levels.map((l) => String(l).toUpperCase()).filter((l) => LOG_LEVELS.includes(l as LogLevel));
    if (levels.length) { where.push(`level IN (${levels.map(() => '?').join(',')})`); args.push(...levels); }
  }
  if (filter.from) { where.push('created_at >= ?'); args.push(filter.from); }
  if (filter.to) {
    where.push('created_at <= ?');
    const to = String(filter.to);
    args.push(/^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to);
  }
  if (filter.search) {
    where.push('(message LIKE ? OR action LIKE ? OR entity_id LIKE ? OR error_code LIKE ? OR actor_name LIKE ? OR request_id LIKE ? OR correlation_id LIKE ? OR transaction_id LIKE ?)');
    const needle = `%${filter.search.slice(0, 80)}%`;
    args.push(needle, needle, needle, needle, needle, needle, needle, needle);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await one<{ c: number }>(`SELECT COUNT(*) AS c FROM system_logs ${clause}`, args);
  const rows = await q<any>(
    `SELECT * FROM system_logs ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize],
  );
  return {
    items: rows.map(mapLog), total: Number(total?.c ?? 0), page, pageSize,
  };
}

export function mapLog(row: any) {
  let details: unknown = null;
  if (row.details) { try { details = JSON.parse(row.details); } catch { details = null; } }
  return {
    id: row.id, createdAt: row.created_at, level: row.level, category: row.category, action: row.action,
    actorId: row.actor_id, actorName: row.actor_name, actorRole: row.actor_role, ip: row.ip,
    requestId: row.request_id, correlationId: row.correlation_id,
    entityType: row.entity_type, entityId: row.entity_id, transactionId: row.transaction_id,
    result: row.result, message: row.message, errorCode: row.error_code, details,
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms), source: row.source,
  };
}

export async function getLog(logId: string) {
  const row = await one<any>('SELECT * FROM system_logs WHERE id = ?', [logId]);
  return row ? mapLog(row) : null;
}

/** Aggregated counts for the monitoring dashboard. */
export async function logStats(range: { from: string; to: string }) {
  const byLevel = await q<any>(
    'SELECT level, COUNT(*) AS c FROM system_logs WHERE created_at >= ? AND created_at <= ? GROUP BY level',
    [range.from, range.to],
  );
  const byCategory = await q<any>(
    'SELECT category, COUNT(*) AS c FROM system_logs WHERE created_at >= ? AND created_at <= ? GROUP BY category ORDER BY c DESC',
    [range.from, range.to],
  );
  const repeated = await q<any>(
    `SELECT error_code, category, COUNT(*) AS c, MAX(created_at) AS last_seen
     FROM system_logs WHERE level IN ('ERROR','CRITICAL','ALERT','EMERGENCY','SECURITY') AND created_at >= ?
     GROUP BY error_code, category ORDER BY c DESC LIMIT 20`,
    [range.from],
  );
  return {
    byLevel: Object.fromEntries(byLevel.map((r) => [r.level, Number(r.c)])),
    byCategory: byCategory.map((r) => ({ category: r.category, count: Number(r.c) })),
    repeatedErrors: repeated.map((r) => ({
      errorCode: r.error_code ?? 'unknown', category: r.category, count: Number(r.c), lastSeenAt: r.last_seen,
    })),
  };
}

export async function pruneLogs(days: number): Promise<number> {
  // Policy: retain exactly 7 days. Clamp to avoid accidental long retention.
  const effective = Math.min(Math.max(1, days), LOG_RETENTION_DAYS);
  const cutoff = new Date(Date.now() - effective * 86_400_000).toISOString();
  const result = await run('DELETE FROM system_logs WHERE created_at < ?', [cutoff]);
  return result.changes;
}

export async function pruneLogsToPolicy(): Promise<{ dbRemoved: number; filesRemoved: string[]; fileErrors: string[] }> {
  const dbRemoved = await pruneLogs(LOG_RETENTION_DAYS).catch(() => 0);
  const fileResult = (() => { try { return pruneLogFiles(LOG_RETENTION_DAYS); } catch { return { removed: [] as string[], kept: [] as string[], errors: [] as string[] }; } })();
  return { dbRemoved, filesRemoved: fileResult.removed, fileErrors: fileResult.errors };
}
