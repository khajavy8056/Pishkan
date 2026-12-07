/** Payam-Resan UAPI v4. Secrets stay in the server and are sent only in POST bodies. */

// Models: IDs are strings; never coerce them to JavaScript numbers.
export interface PayamSendReceipt { id: string; userTraceId?: string | null; parts?: number; credit?: number; sender?: number; finalText?: string }
export interface PayamAccountInfo { credit: number; availableSenders: number[] }
export type PayamResult<T> = { ok: true; result: T } | { ok: false; code: string; error: string; definitive: boolean };

export class PayamResanService {
  constructor(private readonly apiKey: string) {}

  private async post<T>(path: string, body: object): Promise<PayamResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`https://www.payam-resan.com/uapi/v4/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ ...body, apiKey: this.apiKey }), signal: controller.signal, redirect: 'error',
      });
      if (!response.ok) return { ok: false, code: `http_${response.status}`, error: `پاسخ نامعتبر سرویس پیام‌رسان (HTTP ${response.status}).`, definitive: false };
      const envelope: unknown = await response.json();
      if (!envelope || typeof envelope !== 'object' || !('success' in envelope)) return { ok: false, code: 'bad_response', error: 'پاسخ سرویس پیام‌رسان نامعتبر است.', definitive: false };
      const value = envelope as { success: unknown; result?: T; errorCode?: unknown; error?: unknown };
      if (value.success === false) {
        const rawCode = String(value.errorCode ?? '');
        const code = /^-?\d{1,6}$/.test(rawCode) ? rawCode : 'api_error';
        return { ok: false, code, error: 'درخواست توسط سرویس پیام‌رسان رد شد؛ الگو و اعتبار حساب را بررسی کنید.', definitive: true };
      }
      if (value.success !== true || value.result == null) return { ok: false, code: 'bad_response', error: 'پاسخ سرویس پیام‌رسان نامعتبر است.', definitive: false };
      return { ok: true, result: value.result };
    } catch (error) {
      return { ok: false, code: 'network', error: (error as Error)?.name === 'AbortError' ? 'زمان پاسخ سرویس پیام‌رسان به پایان رسید؛ وضعیت ارسال نامشخص است.' : 'ارتباط با سرویس پیام‌رسان برقرار نشد؛ وضعیت ارسال نامشخص است.', definitive: false };
    } finally { clearTimeout(timer); }
  }

  /** Login and verification codes; no sender or approved template required. */
  sendOtp(destination: number, code: string) { return this.post<PayamSendReceipt[]>('SendOtp', { destination, code }); }
  /** Spoken verification code, for an explicit test or fallback after an SMS rejection. */
  sendVoiceOtp(destination: number, code: string) { return this.post<PayamSendReceipt[]>('SendVoiceOtp', { destination, code, repeat: false }); }
  /** Free text notification using a sender available to this account. */
  sendSms(sender: number, destination: number, text: string) { return this.post<PayamSendReceipt[]>('Send', { sender, text, recipients: [{ destination }] }); }
  /** Approved event template. Parameters map to {1}..{10}; no sender is supplied. */
  sendTokenSingle(templateKey: string, destination: number, args: string[]) {
    const params = Object.fromEntries(args.map((value, i) => [`p${i + 1}`, value]));
    return this.post<PayamSendReceipt[]>('SendTokenSingle', { templateKey, destination, ...params });
  }
  /** Account credit and available sender numbers. */
  getAccountInfo() { return this.post<PayamAccountInfo>('GetAccountInfo', {}); }
}
