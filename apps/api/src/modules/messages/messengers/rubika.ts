import type { MessengerAdapter, InboundMessengerEvent, SendResult } from './types.js';

/**
 * Rubika bot adapter (conservative implementation based on public Rubika bot
 * library docs; Rubika's official web API reference is less explicit than Bale).
 *
 * We only implement capabilities we can map confidently:
 * - receiving updates (polling/webhook payload shape varies by lib; we support
 *   common "update" envelope)
 * - sending text messages
 *
 * Inline keyboards / callback shape differ from Telegram; we handle them
 * opportunistically and fall back to text commands when unsupported.
 */
export class RubikaAdapter implements MessengerAdapter {
  provider = 'rubika' as const;
  private token: string;
  private baseUrl = 'https://botapi.rubika.ir/v3';

  constructor(token: string) {
    this.token = token;
  }

  getBotLink(username: string, startArg: string): string {
    // Rubika deep-link format for bots is not consistently documented publicly.
    // Return a generic bot link; the operator can also paste code manually.
    return `https://rubika.ir/${encodeURIComponent(username)}?start=${encodeURIComponent(startArg)}`;
  }

  private async call(method: string, body: any): Promise<any> {
    const url = `${this.baseUrl}/${this.token}/${method}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error(`network_error:${method}`);
    }
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json?.status === 'ERROR') {
      throw new Error(String(json?.status_det || json?.message || `HTTP ${res.status}`).slice(0, 300));
    }
    return json;
  }

  parseWebhook(body: any): InboundMessengerEvent[] {
    const out: InboundMessengerEvent[] = [];
    if (!body || typeof body !== 'object') return out;

    // Common rubika-bot update shape: { update_type, chat_id, new_message: { message_id, text, ... } }
    // Also some libs use { inline_message: { chat_id, text, message_id } }
    const update = body.update ?? body;
    const chatId = String(update.chat_id ?? update.new_message?.chat_id ?? update.inline_message?.chat_id ?? '');
    if (!chatId) return out;

    const msg = update.new_message ?? update.message ?? update.inline_message ?? null;
    const text = typeof msg?.text === 'string' ? msg.text : (typeof update.text === 'string' ? update.text : null);
    const messageId = msg?.message_id ?? update.message_id ?? null;

    // inline/callback style (best effort)
    const buttonId = update.button_id ?? update.inline_message?.aux_data?.button_id ?? null;
    if (buttonId) {
      const stable = messageId ? String(messageId) : Buffer.from(JSON.stringify({ chatId, buttonId, update: update.update_id ?? '' })).toString('base64url').slice(0, 48);
      out.push({
        provider: this.provider,
        dedupeKey: `cb:${chatId}:${buttonId}:${stable}`,
        kind: 'callback',
        chatId,
        callbackData: String(buttonId),
        callbackId: String(buttonId),
        externalMessageId: messageId ? String(messageId) : null,
        raw: body,
      });
      return out;
    }

    const startMatch = text ? text.match(/^\/start(?:\s+(.+))?$/i) : null;
    const stableId = messageId ? String(messageId) : Buffer.from(JSON.stringify({ chatId, text: text || '', update: update.update_id ?? update.id ?? '' })).toString('base64url').slice(0, 48);
    out.push({
      provider: this.provider,
      dedupeKey: `msg:${chatId}:${stableId}`,
      kind: startMatch ? 'start' : (text ? 'text' : 'unknown'),
      chatId,
      text,
      startArg: startMatch ? (startMatch[1] || '').trim() || null : null,
      externalMessageId: messageId ? String(messageId) : null,
      raw: body,
    });
    return out;
  }

  async sendMessage(input: { chatId: string; text: string; replyMarkup?: any; replyToMessageId?: string }): Promise<SendResult> {
    try {
      const payload: any = { chat_id: input.chatId, text: input.text };
      // Rubika supports inline_keypad/chat_keypad in different shape; skip if unknown.
      if (input.replyMarkup && input.replyMarkup._rubika) payload.inline_keypad = input.replyMarkup._rubika;
      const json = await this.call('sendMessage', payload);
      const id = json?.data?.message_id ?? json?.message_id;
      return { ok: true, externalMessageId: id != null ? String(id) : undefined, raw: json };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'send_failed' };
    }
  }
}
