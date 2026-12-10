import { AsyncLocalStorage } from 'node:async_hooks';

/** Correlation only; never stores request bodies, credentials or session data. */
const STAGES = ['http_parse', 'api_dispatch', 'request_validation', 'request_pricing', 'request_write', 'payment_precheck', 'payment_create', 'gateway_start', 'gateway_persist', 'payment_callback', 'gateway_verify', 'payment_confirm'] as const;
export type RequestStage = (typeof STAGES)[number];
const REASONS = ['payment_disabled', 'gateway_unconfigured', 'service_not_accepting', 'service_archived', 'insufficient_balance', 'wallet_disabled', 'session_missing', 'session_unknown', 'session_revoked', 'session_expired', 'session_ip_changed', 'session_user_unavailable', 'session_invalid'] as const;
export type DiagnosticReason = (typeof REASONS)[number];
const context = new AsyncLocalStorage<{ requestId: string; stage: RequestStage; reason?: DiagnosticReason }>();
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return context.run({ requestId, stage: 'http_parse' }, fn);
}
export function currentRequestId(): string | undefined { return context.getStore()?.requestId; }
export function currentRequestStage(): RequestStage | undefined { return context.getStore()?.stage; }
export function currentDiagnosticReason(): DiagnosticReason | undefined { return context.getStore()?.reason; }
export function setDiagnosticReason(reason: DiagnosticReason): void {
  const state = context.getStore();
  if (state) state.reason = reason;
}
export function setRequestStage(stage: RequestStage): void {
  const state = context.getStore();
  if (state) state.stage = stage;
}

/** Coarse allowlisted route classes; never include raw URLs or path parameters. */
export function routeClass(path: string): string {
  path = path.replace(/^\/api\/v1(?=\/|$)/, '/api');
  if (/^\/api\/auth(?:\/|$)/.test(path)) return 'auth';
  if (/^\/api\/(payments|accounting|wallet)(?:\/|$)/.test(path)) return 'finance';
  if (/^\/api\/requests(?:\/|$)/.test(path)) return 'request';
  if (/^\/api\/(files|documents)(?:\/|$)/.test(path)) return 'document';
  if (/^\/api\/monitoring(?:\/|$)/.test(path)) return 'monitoring';
  if (/^\/api\//.test(path)) return 'api';
  return 'other';
}
