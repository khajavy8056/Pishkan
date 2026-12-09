/**
 * Thin API client.
 *
 * All requests use relative URLs so the same build works when the SPA is served
 * by the API (production), by the Vite dev proxy, or inside the Android WebView.
 */

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export class ApiFailure extends Error {
  status: number;
  code: string;
  details?: unknown;
  requestId?: string;

  constructor(status: number, error: ApiError) {
    super(error.message);
    this.status = status;
    this.code = error.code;
    this.details = error.details;
    this.requestId = error.requestId;
  }
}

type Options = Omit<RequestInit, 'body'> & { body?: unknown; query?: Record<string, unknown> };

function buildUrl(path: string, query?: Record<string, unknown>) {
  const url = new URL(path, window.location.origin);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
  }
  return `${url.pathname}${url.search}`;
}

async function performRequest<T>(method: string, path: string, options: Options = {}): Promise<T> {
  const { body, query, headers, ...rest } = options;
  const isForm = body instanceof FormData;

  const response = await fetch(buildUrl(path, query), {
    method,
    credentials: 'same-origin',
    headers: {
      ...(isForm ? {} : { 'content-type': 'application/json' }),
      ...(headers as Record<string, string> | undefined),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    ...rest,
  });

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (path.startsWith('/api/auth/')) throw new ApiFailure(response.status, { code: 'unexpected_response', message: 'پاسخ بررسی ورود معتبر نبود؛ اتصال یا صفحه امنیتی را بررسی کنید.' });
    if (!response.ok) throw new ApiFailure(response.status, { code: 'http_error', message: 'انجام درخواست ممکن نشد. لطفاً دوباره تلاش کنید.' });
    return (await response.blob()) as T;
  }

  const json = await response.json();
  if (!response.ok || json.ok === false) {
    throw new ApiFailure(response.status, json.error ?? { code: 'error', message: 'خطای نامشخص' });
  }
  return json as T;
}

// Auth requests must not remain pending forever after a mobile tab resumes.
// The deadline covers both fetch and response body; never retry a login POST
// automatically, since the server may already have consumed an OTP.
const AUTH_DEADLINE_PATHS = new Set(['/api/auth/me', '/api/auth/login', '/api/auth/customer/login', '/api/auth/staff/login', '/api/auth/otp/verify', '/api/auth/mfa/verify', '/api/auth/logout']);
async function request<T>(method: string, path: string, options: Options = {}): Promise<T> {
  if (!path.startsWith('/api/auth/')) return performRequest<T>(method, path, options);
  if (!AUTH_DEADLINE_PATHS.has(path)) return performRequest<T>(method, path, { ...options, cache: 'no-store' });
  const controller = new AbortController();
  const external = options.signal;
  const abortExternal = () => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener('abort', abortExternal, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      performRequest<T>(method, path, { ...options, cache: 'no-store', signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new ApiFailure(0, { code: 'timeout', message: 'پاسخ سرور به‌موقع دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.' }));
        }, 12_000);
      }),
    ]);
  } catch (error) {
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure(0, { code: 'network_error', message: 'ارتباط با سرور برقرار نشد؛ اتصال را بررسی و دوباره تلاش کنید.' });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    external?.removeEventListener('abort', abortExternal);
  }
}

export interface ListResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const api = {
  get: <T>(path: string, query?: Record<string, unknown>, options?: Omit<Options, 'query' | 'body'>) => request<T>('GET', path, { ...options, query }),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', path, { body, headers }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),
  upload: <T>(path: string, file: File, query?: Record<string, unknown>) => {
    const form = new FormData();
    form.append('file', file);
    return request<T>('POST', path, { body: form, query });
  },

  /** Unwrap `{ok,data,meta}` list responses. */
  async list<T>(path: string, query?: Record<string, unknown>): Promise<ListResult<T>> {
    const res = await request<{ data: T[]; meta?: { total?: number; page?: number; pageSize?: number } }>('GET', path, { query });
    return {
      data: res.data ?? [],
      total: res.meta?.total ?? res.data?.length ?? 0,
      page: res.meta?.page ?? 1,
      pageSize: res.meta?.pageSize ?? (res.data?.length || 20),
    };
  },
};
