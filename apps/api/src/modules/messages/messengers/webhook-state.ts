/**
 * Reading Telegram/Bale `getWebhookInfo` without lying about it.
 *
 * The panel used to show "connected" from `getMe` alone: the token was valid,
 * so the bot looked healthy while every update went nowhere because no
 * webhook was registered (or an old one still pointed at the previous
 * server). These helpers are pure so the three states — token valid, webhook
 * registered, delivery errors — can be tested without a network.
 */

export type WebhookState = {
  /** The URL answered by getWebhookInfo, verbatim ('' when none is set). */
  url: string;
  /** True only when the platform reports exactly the URL we expect. */
  registered: boolean;
  pendingUpdates: number;
  lastErrorMessage: string | null;
  lastErrorDate: string | null;
};

function normalize(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function readWebhookState(expectedUrl: string, info: any): WebhookState {
  const result = info?.result ?? info?.data ?? {};
  const url = typeof result?.url === 'string' ? result.url : '';
  const pending = Number(result?.pending_update_count ?? 0);
  return {
    url,
    registered: url.length > 0 && normalize(url) === normalize(expectedUrl),
    pendingUpdates: Number.isFinite(pending) && pending > 0 ? Math.trunc(pending) : 0,
    lastErrorMessage:
      typeof result?.last_error_message === 'string' && result.last_error_message
        ? result.last_error_message.slice(0, 200)
        : null,
    lastErrorDate:
      typeof result?.last_error_date === 'number' && result.last_error_date > 0
        ? new Date(result.last_error_date * 1000).toISOString()
        : null,
  };
}

/** One Persian sentence for the panel, with the three states kept separate. */
export function describeWebhookState(state: WebhookState, opts: { registeredNow: boolean }): string {
  const parts = [
    `توکن معتبر است`,
    state.registered
      ? opts.registeredNow
        ? 'و وب‌هوک همین حالا ثبت شد'
        : 'و وب‌هوک از قبل ثبت شده بود'
      : `اما وب‌هوک ثبت نشد${state.url ? ` (نشانی فعلی: ${state.url})` : ' (هیچ نشانی ثبت نیست)'}`,
  ];
  if (state.registered) {
    parts.push(`صف پیام: ${state.pendingUpdates}`);
    if (state.lastErrorMessage) parts.push(`آخرین خطای تحویل (${state.lastErrorDate ?? 'نامشخص'}): ${state.lastErrorMessage}`);
  }
  return parts.join('؛ ');
}
