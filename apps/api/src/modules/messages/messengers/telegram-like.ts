import type { MessengerAdapter, MessengerProvider, InboundMessengerEvent, SendResult } from './types.js';

export class TelegramLikeAdapter implements MessengerAdapter {
  provider: MessengerProvider;
  private baseUrl: string;
  private token: string;
  private deepLinkBase: string;

  constructor(opts: { provider: MessengerProvider; token: string; baseUrl: string; deepLinkBase: string }) {
    this.provider = opts.provider;
    this.token = opts.token;
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.deepLinkBase = opts.deepLinkBase;
  }

  getBotLink(username: string, startArg: string): string {
    return `${this.deepLinkBase}/${username}?start=${encodeURIComponent(startArg)}`;
  }

  async call(method: string, body: any): Promise<any> {
    const url = `${this.baseUrl}/bot${this.token}/${method}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e: any) {
      // Never leak token-bearing URL.
      throw new Error(`network_error:${method}`);
    }
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json?.ok === false) {
      const desc = json?.description || `HTTP ${res.status}`;
      throw new Error(String(desc).slice(0, 300));
    }
    return json;
  }

  parseWebhook(body: any): InboundMessengerEvent[] {
    const out: InboundMessengerEvent[] = [];
    if (!body || typeof body !== 'object') return out;

    // callback_query
    if (body.callback_query) {
      const cq = body.callback_query;
      const msg = cq.message;
      const chatId = String(msg?.chat?.id ?? cq.from?.id ?? '');
      if (chatId) {
        out.push({
          provider: this.provider,
          dedupeKey: `cb:${cq.id}`,
          kind: 'callback',
          chatId,
          username: cq.from?.username ?? null,
          callbackData: cq.data ?? null,
          callbackId: String(cq.id),
          replyToExternalMessageId: msg?.message_id ? String(msg.message_id) : null,
          externalMessageId: msg?.message_id ? String(msg.message_id) : null,
          raw: body,
        });
      }
      return out;
    }

    const m = body.message || body.edited_message;
    if (!m) return out;
    const chatId = String(m.chat?.id ?? '');
    if (!chatId) return out;
    const text = typeof m.text === 'string' ? m.text : (typeof m.caption === 'string' ? m.caption : null);
    const startMatch = text ? text.match(/^\/start(?:\s+(.+))?$/i) : null;
    out.push({
      provider: this.provider,
      dedupeKey: `msg:${chatId}:${m.message_id}`,
      kind: startMatch ? 'start' : (text ? 'text' : 'unknown'),
      chatId,
      username: m.from?.username ?? null,
      text,
      startArg: startMatch ? (startMatch[1] || '').trim() || null : null,
      replyToExternalMessageId: m.reply_to_message?.message_id ? String(m.reply_to_message.message_id) : null,
      externalMessageId: m.message_id ? String(m.message_id) : null,
      raw: body,
    });
    return out;
  }

  buildThreadKeyboard(threadId: string) {
    return {
      inline_keyboard: [[
        { text: '✅ پذیرش', callback_data: `claim:${threadId}` },
        { text: '👁 مشاهده', callback_data: `view:${threadId}` },
      ], [
        { text: '✍️ پاسخ', callback_data: `reply:${threadId}` },
        { text: '🔒 بستن', callback_data: `close:${threadId}` },
      ]],
    };
  }

  async sendMessage(input: { chatId: string; text: string; replyMarkup?: any; replyToMessageId?: string }): Promise<SendResult> {
    try {
      const payload: any = { chat_id: input.chatId, text: input.text };
      if (input.replyMarkup) payload.reply_markup = input.replyMarkup;
      if (input.replyToMessageId) payload.reply_to_message_id = Number(input.replyToMessageId) || input.replyToMessageId;
      const json = await this.call('sendMessage', payload);
      const id = json?.result?.message_id;
      return { ok: true, externalMessageId: id != null ? String(id) : undefined, raw: json };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'send_failed' };
    }
  }

  async answerCallback(input: { callbackId: string; text?: string }): Promise<void> {
    try {
      await this.call('answerCallbackQuery', { callback_query_id: input.callbackId, text: input.text || 'انجام شد.' });
    } catch {
      // non-fatal
    }
  }
}
