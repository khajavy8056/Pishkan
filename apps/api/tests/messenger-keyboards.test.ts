import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOT_COMMANDS, isMenuData, mainMenuMarkup, threadMarkup } from '../src/modules/messages/messengers/keyboards.js';
import { RubikaAdapter } from '../src/modules/messages/messengers/rubika.js';
import { TelegramLikeAdapter } from '../src/modules/messages/messengers/telegram-like.js';

/**
 * The reported failure: "connected" but no buttons on the phone. Rubika has no
 * `reply_markup`; its buttons live in `chat_keypad` with `{rows:[{buttons:[{id,
 * button_text}]}]}`, and a tap arrives as a NewMessage carrying
 * `aux_data.button_id`. Sending the Telegram shape to Rubika produced a bot
 * with no keyboard at all.
 */
describe('messenger keyboards', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('gives Telegram the inline_keyboard shape', () => {
    const menu = mainMenuMarkup('telegram');
    expect(Array.isArray(menu.inline_keyboard)).toBe(true);
    expect(menu.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual([
      'menu:new', 'menu:mine', 'menu:waiting', 'menu:help',
    ]);
    expect(menu.inline_keyboard.flat()[0].text).toContain('درخواست');
  });

  it('gives Rubika a chat_keypad with stable button ids, not reply_markup', () => {
    const menu = mainMenuMarkup('rubika');
    expect(menu.inline_keyboard).toBeUndefined();
    expect(menu.reply_markup).toBeUndefined();
    expect(menu._rubikaType).toBe('New');
    const ids = menu._rubika.rows.flatMap((row: any) => row.buttons.map((b: any) => b.id));
    expect(ids).toEqual(['menu:new', 'menu:mine', 'menu:waiting', 'menu:help']);
    const first = menu._rubika.rows[0].buttons[0];
    expect(first).toEqual({ id: 'menu:new', type: 'Simple', button_text: '📥 درخواست‌های جدید' });
  });

  it('thread keyboards carry the thread id in both shapes', () => {
    const tg = threadMarkup('bale', 'th-9');
    expect(tg.inline_keyboard.flat().map((b: any) => b.callback_data)).toContain('claim:th-9');
    const rubika = threadMarkup('rubika', 'th-9');
    const ids = rubika._rubika.rows.flatMap((row: any) => row.buttons.map((b: any) => b.id));
    expect(ids).toContain('reply:th-9');
  });

  it('parses menu callbacks and rejects everything else', () => {
    expect(isMenuData('menu:new')).toBe('new');
    expect(isMenuData('menu:help')).toBe('help');
    expect(isMenuData('claim:abc')).toBeNull();
    expect(isMenuData('')).toBeNull();
  });

  it('sends the Rubika keypad in the documented chat_keypad fields', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ status: 'OK', data: { message_id: 'm-1' } }), { status: 200 });
    }));
    const adapter = new RubikaAdapter('tok');
    const result = await adapter.sendMessage({ chatId: 'c1', text: 'سلام', replyMarkup: mainMenuMarkup('rubika') });
    expect(result.ok).toBe(true);
    expect(result.externalMessageId).toBe('m-1');
    const body = calls[0].body;
    expect(body.chat_id).toBe('c1');
    expect(body.chat_keypad_type).toBe('New');
    expect(body.chat_keypad.rows.length).toBe(2);
    expect(body.inline_keypad).toBeUndefined();
  });

  it('keeps Telegram/Bale sends on reply_markup', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 });
    }));
    const adapter = new TelegramLikeAdapter({ provider: 'bale', token: 'tok', baseUrl: 'https://tapi.bale.ai', deepLinkBase: 'https://ble.ir' });
    const result = await adapter.sendMessage({ chatId: '9', text: 'سلام', replyMarkup: mainMenuMarkup('bale') });
    expect(result.ok).toBe(true);
    expect(calls[0].body.reply_markup.inline_keyboard).toBeTruthy();
    expect(calls[0].body.chat_keypad).toBeUndefined();
  });

  it('publishes only the two documented commands', () => {
    expect(BOT_COMMANDS.map((c) => c.command)).toEqual(['start', 'help']);
  });
});
