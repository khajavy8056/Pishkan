import type { MessengerProvider } from './types.js';

/**
 * One place that turns the bot's menu into the *actual* shape each platform
 * accepts.
 *
 * Telegram and Bale take `reply_markup.inline_keyboard`; Rubika has no
 * `reply_markup` at all — it takes `chat_keypad` (buttons that replace the
 * phone keyboard) and reports a tap as a normal NewMessage whose
 * `aux_data.button_id` carries the id. Sending the Telegram shape to Rubika is
 * why the bot looked "connected" but showed no buttons whatsoever.
 */

export type MenuAction = 'new' | 'mine' | 'waiting' | 'help';

export const MENU_ITEMS: { action: MenuAction; label: string; id: string }[] = [
  { action: 'new', label: '📥 درخواست‌های جدید', id: 'menu:new' },
  { action: 'mine', label: '🗂 کارهای من', id: 'menu:mine' },
  { action: 'waiting', label: '⏳ منتظر پاسخ مشتری', id: 'menu:waiting' },
  { action: 'help', label: '❓ راهنما', id: 'menu:help' },
];

export function isMenuData(data: string | null | undefined): MenuAction | null {
  const match = /^menu:(new|mine|waiting|help)$/.exec(String(data ?? '').trim());
  return match ? (match[1] as MenuAction) : null;
}

/** Rubika's keypad object: rows of Simple buttons carrying a stable id. */
function rubikaKeypad(buttons: { id: string; label: string }[][]) {
  return {
    rows: buttons.map((row) => ({
      buttons: row.map((b) => ({ id: b.id, type: 'Simple', button_text: b.label })),
    })),
    resize_keyboard: true,
    on_time_keyboard: false,
  };
}

/** The main menu, in the platform's own shape. */
export function mainMenuMarkup(provider: MessengerProvider): any {
  if (provider === 'rubika') {
    return {
      _rubika: rubikaKeypad([
        MENU_ITEMS.slice(0, 2).map((item) => ({ id: item.id, label: item.label })),
        MENU_ITEMS.slice(2).map((item) => ({ id: item.id, label: item.label })),
      ]),
      _rubikaType: 'New',
    };
  }
  return {
    inline_keyboard: [
      MENU_ITEMS.slice(0, 2).map((item) => ({ text: item.label, callback_data: item.id })),
      MENU_ITEMS.slice(2).map((item) => ({ text: item.label, callback_data: item.id })),
    ],
  };
}

/** Per-thread keyboard (claim / view / reply / close). */
export function threadMarkup(provider: MessengerProvider, threadId: string): any {
  const items: { id: string; label: string }[] = [
    { id: `claim:${threadId}`, label: '✅ پذیرش' },
    { id: `view:${threadId}`, label: '👁 مشاهده' },
    { id: `reply:${threadId}`, label: '✍️ پاسخ' },
    { id: `close:${threadId}`, label: '🔒 بستن' },
  ];
  if (provider === 'rubika') {
    return {
      _rubika: rubikaKeypad([items.slice(0, 2), items.slice(2)]),
      _rubikaType: 'New',
    };
  }
  return {
    inline_keyboard: [items.slice(0, 2), items.slice(2)].map((row) =>
      row.map((item) => ({ text: item.label, callback_data: item.id })),
    ),
  };
}

/** Commands published to the platform's "/" menu (all three support a list
 *  of {command, description}; Telegram/Bale as setMyCommands, Rubika as
 *  setCommands). */
export const BOT_COMMANDS: { command: string; description: string }[] = [
  { command: 'start', description: 'شروع و اتصال حساب کارمند' },
  { command: 'help', description: 'راهنمای ربات و پشتیبانی' },
];
