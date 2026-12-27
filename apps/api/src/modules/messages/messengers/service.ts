import { one, q, run, nowIso } from '../../../db/index.js';
import { id, hashToken } from '../../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../../http/errors.js';
import { hasPermission } from '../../../lib/permissions.js';
import { getBool, getSecret, getString } from '../../settings/service.js';
import { TelegramLikeAdapter } from './telegram-like.js';
import { RubikaAdapter } from './rubika.js';
import { describeWebhookState, readWebhookState } from './webhook-state.js';
import { BOT_COMMANDS, isMenuData, mainMenuMarkup } from './keyboards.js';
import type { MessengerProvider, MessengerAdapter, InboundMessengerEvent } from './types.js';
import { claimThread, senderIdentity, threadLink, messageRows, mapMessage } from '../support.js';
import { notifyUser } from '../../notifications/service.js';
import { writeAudit } from '../../audit/service.js';
import { env } from '../../../env.js';

export function providerLabel(p: MessengerProvider): string {
  return p === 'telegram' ? 'تلگرام' : p === 'bale' ? 'بله' : 'روبیکا';
}

export async function getAdapter(provider: MessengerProvider): Promise<MessengerAdapter | null> {
  const enabled = await getBool(`messaging.${provider}_enabled`).catch(() => false);
  if (!enabled) return null;
  const token = await getSecret(`messaging.${provider}_bot_token`).catch(() => '');
  if (!token) return null;
  if (provider === 'telegram') return new TelegramLikeAdapter({ provider: 'telegram', token, baseUrl: 'https://api.telegram.org', deepLinkBase: 'https://t.me' });
  if (provider === 'bale') return new TelegramLikeAdapter({ provider: 'bale', token, baseUrl: 'https://tapi.bale.ai', deepLinkBase: 'https://ble.ir' });
  return new RubikaAdapter(token);
}

/// What each platform genuinely cannot do, stated in the panel instead of
/// pretending the capability exists. Kept next to the adapter so the wording
/// and the code cannot drift apart silently.
const PROVIDER_LIMITATIONS: Record<MessengerProvider, string[]> = {
  telegram: [],
  bale: [
    'قرارداد Bot API بله با تلگرام یکی نیست در همهٔ جزئیات؛ اگر دکمهٔ inline پذیرفته نشود، همان پیام به‌صورت متنی فرستاده می‌شود.',
  ],
  rubika: [
    'کیبورد inline و callback_query روبیکا معادل تلگرام تضمین نشده است؛ در نبود آن، دستورهای متنی (پذیرش/پاسخ/بستن) پاسخ می‌دهند.',
    'ثبت وب‌هوک فقط با updateBotEndpoints انجام می‌شود و تا وقتی status = Done برنگردد، «ثبت‌شده» گزارش نمی‌شود.',
  ],
};

/// Enabled/configured is not the whole story: the panel needs evidence that
/// messages actually arrived and actually left. Everything below is read from
/// the tables the webhook and the outbox already write — no new state.
export async function getProviderStatus(provider: MessengerProvider) {
  const enabled = await getBool(`messaging.${provider}_enabled`).catch(() => false);
  const token = await getSecret(`messaging.${provider}_bot_token`).catch(() => '');
  const username = await getString(`messaging.${provider}_bot_username`).catch(() => '');
  const [inbound] = await q<any>(
    `SELECT MAX(received_at) AS last_at, COUNT(*) AS total FROM messenger_inbound_events WHERE provider = ?`,
    [provider],
  ).catch(() => []) as any[];
  const [outbound] = await q<any>(
    `SELECT MAX(CASE WHEN status = 'sent' THEN sent_at END) AS last_sent,
            SUM(CASE WHEN status IN ('pending', 'sending') THEN 1 ELSE 0 END) AS queued,
            SUM(CASE WHEN status IN ('failed', 'dead') THEN 1 ELSE 0 END) AS failed
       FROM messenger_outbox WHERE provider = ?`,
    [provider],
  ).catch(() => []) as any[];
  const [lastError] = await q<any>(
    `SELECT last_error, created_at FROM messenger_outbox
      WHERE provider = ? AND last_error IS NOT NULL AND last_error <> ''
      ORDER BY created_at DESC LIMIT 1`,
    [provider],
  ).catch(() => []) as any[];
  return {
    provider,
    enabled,
    configured: Boolean(token),
    username: username || null,
    lastInboundAt: inbound?.last_at ?? null,
    inboundTotal: Number(inbound?.total ?? 0),
    lastSentAt: outbound?.last_sent ?? null,
    queued: Number(outbound?.queued ?? 0),
    failed: Number(outbound?.failed ?? 0),
    lastError: lastError?.last_error ? { message: String(lastError.last_error).slice(0, 200), at: lastError.created_at } : null,
    limitations: PROVIDER_LIMITATIONS[provider],
  };
}

export async function listProviderStatuses() {
  return Promise.all((['telegram', 'bale', 'rubika'] as MessengerProvider[]).map(getProviderStatus));
}

export async function testProviderConnection(provider: MessengerProvider): Promise<{ ok: boolean; message: string; bot?: any; webhookUrl?: string }> {
  const adapter = await getAdapter(provider);
  if (!adapter) return { ok: false, message: 'ربات فعال نیست یا توکن تنظیم نشده است.' };
  try {
    if (provider === 'rubika') {
      const rubika = adapter as RubikaAdapter;
      // A valid token alone is not enough: without registering an endpoint,
      // Rubika never delivers StartedBot/NewMessage updates to this app.
      const apiResponse = await rubika.call('getMe', { getMe: true });
      const bot = apiResponse?.data?.bot ?? apiResponse?.bot ?? null;
      if (!bot) return { ok: false, message: 'روبیکا توکن را پذیرفت، اما اطلاعات ربات در پاسخ API نبود.' };

      const endpoint = new URL('/api/webhooks/messenger/rubika', env.apiUrl);
      const webhookSecret = await getSecret('messaging.rubika_webhook_secret').catch(() => '');
      if (webhookSecret) endpoint.searchParams.set('secret', webhookSecret);
      if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(endpoint.hostname)) {
        return { ok: false, message: 'برای دریافت پیام روبیکا، API_URL باید نشانی عمومی HTTPS باشد.' };
      }
      const hookResponse = await rubika.call('updateBotEndpoints', { url: endpoint.toString(), type: 'ReceiveUpdate' });
      const hookStatus = hookResponse?.data?.status;
      if (hookStatus !== 'Done') {
        return { ok: false, message: `اتصال توکن برقرار است، اما ثبت وب‌هوک تأیید نشد (${String(hookStatus ?? 'پاسخ نامعتبر')}).` };
      }
      const name = bot.username || bot.name || 'ربات';
      return { ok: true, message: `اتصال روبیکا برقرار شد و وب‌هوک پیام‌ها ثبت شد (${name}).`, bot, webhookUrl: `${endpoint.origin}${endpoint.pathname}` };
    }

    const anyAdapter: any = adapter as any;
    const me = await anyAdapter.call('getMe', {});
    const username = me?.result?.username || me?.result?.first_name || 'ok';

    // A valid token is not a working bot. Ask the platform what it will call,
    // point it at this deployment when it is wrong, and only then answer the
    // panel — a silent missing webhook is the failure mode that used to look
    // like success here.
    const endpoint = new URL(`/api/webhooks/messenger/${provider}`, env.apiUrl);
    if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(endpoint.hostname)) {
      return { ok: false, message: `توکن معتبر است (${username})، اما برای دریافت پیام API_URL باید نشانی عمومی HTTPS باشد.`, bot: me?.result ?? null };
    }
    const webhookSecret = await getSecret(`messaging.${provider}_webhook_secret`).catch(() => '');
    // Bale's setWebhook accepts only `url` — sending secret_token there fails the
    // whole registration. The documented alternative is a query parameter on the
    // endpoint, which the platform echoes back on every delivery.
    const desired = provider === 'bale' && webhookSecret
      ? `${endpoint.origin}${endpoint.pathname}?secret=${encodeURIComponent(webhookSecret)}`
      : `${endpoint.origin}${endpoint.pathname}`;
    let state = readWebhookState(desired, await anyAdapter.call('getWebhookInfo', {}));
    let registeredNow = false;
    if (!state.registered) {
      const payload: any = { url: desired, allowed_updates: ['message', 'callback_query'] };
      if (webhookSecret && provider === 'telegram') payload.secret_token = webhookSecret;
      await anyAdapter.call('setWebhook', payload);
      registeredNow = true;
      state = readWebhookState(desired, await anyAdapter.call('getWebhookInfo', {}));
    }
    return {
      ok: state.registered,
      message: describeWebhookState(state, { registeredNow }),
      bot: me?.result ?? null,
      webhookUrl: desired,
    };
  } catch (e: any) {
    return { ok: false, message: e?.message || 'خطا در اتصال به API پیام‌رسان' };
  }
}

export async function listMyMessengerAccounts(userId: string) {
  const rows = await q<any>(`SELECT id, provider, external_chat_id, external_username, status, linked_at, last_seen_at, updated_at FROM messenger_accounts WHERE user_id = ? ORDER BY provider ASC`, [userId]);
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    providerLabel: providerLabel(r.provider),
    status: r.status,
    externalUsername: r.external_username,
    linkedAt: r.linked_at,
    lastSeenAt: r.last_seen_at,
    updatedAt: r.updated_at,
  }));
}

function randomCode(): string {
  // 8-digit code, easy to type in bot.
  const n = Math.floor(10000000 + Math.random() * 90000000);
  return String(n);
}

export async function beginMessengerLink(auth: any, provider: MessengerProvider) {
  if (!['staff', 'admin'].includes(auth.user.kind)) throw forbidden();
  const st = await getProviderStatus(provider);
  if (!st.enabled || !st.configured) throw badRequest(`ربات ${providerLabel(provider)} هنوز توسط مدیر فعال/تنظیم نشده است.`);
  const ts = nowIso();
  const code = randomCode();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const existing = await one<any>(`SELECT id FROM messenger_accounts WHERE user_id = ? AND provider = ?`, [auth.user.id, provider]);
  const rowId = existing?.id ?? id('mac');
  if (existing) {
    await run(`UPDATE messenger_accounts SET status='pending', verification_code_hash=?, verification_expires_at=?, updated_at=? WHERE id=?`,
      [hashToken(code), expires, ts, existing.id]);
  } else {
    await run(`INSERT INTO messenger_accounts (id, provider, user_id, status, verification_code_hash, verification_expires_at, meta_json, created_at, updated_at)
      VALUES (?, ?, ?, 'pending', ?, ?, '{}', ?, ?)`,
      [rowId, provider, auth.user.id, hashToken(code), expires, ts, ts]);
  }
  const adapter = await getAdapter(provider);
  const username = st.username;
  const deepLink = adapter?.getBotLink && username ? adapter.getBotLink(username, code) : null;
  return {
    provider,
    providerLabel: providerLabel(provider),
    code,
    expiresAt: expires,
    botUsername: username,
    deepLink,
    instructions: `ربات ${providerLabel(provider)} را باز کنید، Start بزنید و اگر کد از شما خواسته شد این کد را ارسال کنید: ${code}`,
  };
}

export async function disconnectMessengerAccount(auth: any, provider: MessengerProvider) {
  const ts = nowIso();
  await run(`UPDATE messenger_accounts SET status='disconnected', disconnected_at=?, updated_at=?, verification_code_hash=NULL, verification_expires_at=NULL, external_chat_id=NULL WHERE user_id=? AND provider=?`,
    [ts, ts, auth.user.id, provider]);
  return { ok: true };
}

async function findPendingAccountByCode(provider: MessengerProvider, code: string) {
  const rows = await q<any>(`SELECT * FROM messenger_accounts WHERE provider = ? AND status = 'pending' AND verification_code_hash IS NOT NULL`, [provider]);
  for (const row of rows) {
    if (row.verification_expires_at && new Date(row.verification_expires_at).getTime() < Date.now()) continue;
    // hashToken uses deterministic hash so compare directly
    if (row.verification_code_hash === hashToken(code)) return row;
  }
  return null;
}

/// What an operator can set from the API, and what only BotFather can do.
/// Neither Telegram, Bale nor Rubika expose a method to change a bot's profile
/// photo, so this never claims to have done it.
export const BOT_PROFILE_MANUAL_STEPS = [
  'عکس پروفایل ربات با API قابل تنظیم نیست؛ آن را در BotFather همان پیام‌رسان دستی بارگذاری کنید.',
  'اگر کاربر گفت‌وگوی ربات را از قبل باز کرده، یک‌بار /start بفرستد تا منوی تازه روی گوشی‌اش بنشیند.',
];

const BOT_PROFILE_DESCRIPTION = 'ربات رسمی تک پیشخوان — اتصال کارمندان، پیگیری درخواست‌ها و پاسخ به گفت‌وگوها.';

export type ProfileStep = { step: string; ok: boolean; error?: string };

/// Registers the "/" command list and, where the platform has one, the bot
/// description and menu button. Idempotent: re-running overwrites the same
/// values instead of creating duplicates.
export async function setupBotProfile(provider: MessengerProvider): Promise<{
  provider: MessengerProvider;
  ok: boolean;
  steps: ProfileStep[];
  manual: string[];
  message: string;
}> {
  const adapter = await getAdapter(provider);
  const manual = [...BOT_PROFILE_MANUAL_STEPS];
  if (!adapter) {
    return { provider, ok: false, steps: [], manual, message: 'ربات فعال نیست یا توکن تنظیم نشده است.' };
  }
  const anyAdapter: any = adapter as any;
  const steps: ProfileStep[] = [];
  const attempt = async (step: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      steps.push({ step, ok: true });
    } catch (e: any) {
      steps.push({ step, ok: false, error: String(e?.message || e).replaceAll(await getSecret(`messaging.${provider}_bot_token`).catch(() => '~'), '[redacted]').slice(0, 200) });
    }
  };

  if (provider === 'rubika') {
    await attempt('ثبت دستورهای ربات (setCommands)', () => anyAdapter.call('setCommands', { bot_commands: BOT_COMMANDS }));
    manual.push('روبیکا متدی برای توضیحات پروفایل ربات در API v3 ندارد؛ توضیحات و عکس را از BotFather روبیکا تنظیم کنید.');
  } else {
    await attempt('ثبت دستورها (setMyCommands)', () => anyAdapter.call('setMyCommands', { commands: BOT_COMMANDS }));
    if (provider === 'telegram') {
      await attempt('توضیحات ربات (setMyDescription)', () => anyAdapter.call('setMyDescription', { description: BOT_PROFILE_DESCRIPTION }));
      await attempt('توضیح کوتاه (setMyShortDescription)', () => anyAdapter.call('setMyShortDescription', { short_description: 'ربات تک پیشخوان برای کارمندان' }));
      await attempt('دکمهٔ منوی ربات (setChatMenuButton)', () => anyAdapter.call('setChatMenuButton', { menu_button: { type: 'commands' } }));
    } else {
      manual.push('API بله setMyDescription/setMyShortDescription را پشتیبانی نمی‌کند؛ توضیحات و عکس پروفایل را از BotFather بله تنظیم کنید.');
    }
  }

  const failed = steps.filter((step) => !step.ok);
  return {
    provider,
    ok: failed.length === 0,
    steps,
    manual,
    message: failed.length === 0
      ? 'دستورها و تنظیمات پروفایلِ قابل‌تنظیم با API ثبت شد.'
      : `بخشی از تنظیمات ثبت نشد: ${failed.map((f) => f.step).join('، ')} — پیام خطا را ببینید و در صورت نیاز دستی از BotFather انجام دهید.`,
  };
}

export async function processWebhook(provider: MessengerProvider, body: any, headers: Record<string, any>, querySecret = ''): Promise<{ ok: boolean; ignored?: boolean; message?: string }> {
  const adapter = await getAdapter(provider);
  if (!adapter) return { ok: true, ignored: true, message: 'provider_disabled' };

  // Webhook secret validation
  if (provider === 'telegram' || provider === 'bale') {
    const expected = await getSecret(`messaging.${provider}_webhook_secret`).catch(() => '');
    if (expected) {
      // Telegram sends the secret as a header (secret_token). Bale cannot send a
      // header and carries it in the registered URL's query instead.
      const got = String(headers['x-telegram-bot-api-secret-token'] || headers['x-webhook-secret'] || querySecret || '');
      if (got !== expected) return { ok: false, message: 'invalid_webhook_secret' };
    }
  } else if (provider === 'rubika') {
    const expected = await getSecret('messaging.rubika_webhook_secret').catch(() => '');
    if (expected) {
      // Rubika's endpoint registration contract does not promise arbitrary HTTP
      // headers, so carry the configured secret as a query parameter instead.
      const got = String(headers['x-webhook-secret'] || headers['x-rubika-secret'] || querySecret || '');
      if (got !== expected) return { ok: false, message: 'invalid_webhook_secret' };
    }
  }

  const events = adapter.parseWebhook(body);
  for (const event of events) {
    await processEvent(adapter, event).catch(async (e: any) => {
      await markInbound(provider, event.dedupeKey, body, 'failed', e?.message || 'error').catch(() => undefined);
    });
  }
  return { ok: true };
}

async function markInbound(provider: MessengerProvider, dedupeKey: string, payload: any, status: string, error?: string) {
  const ts = nowIso();
  const existing = await one<any>(`SELECT id, status FROM messenger_inbound_events WHERE provider=? AND dedupe_key=?`, [provider, dedupeKey]);
  if (existing) return { duplicate: true, status: existing.status };
  await run(`INSERT INTO messenger_inbound_events (id, provider, dedupe_key, payload_json, status, error, received_at, processed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id('mie'), provider, dedupeKey, JSON.stringify(payload ?? {}).slice(0, 200000), status, error ?? null, ts, status === 'processed' ? ts : null]);
  return { duplicate: false };
}

async function ensureNotDuplicate(provider: MessengerProvider, dedupeKey: string, payload: any): Promise<boolean> {
  const ts = nowIso();
  try {
    await run(`INSERT INTO messenger_inbound_events (id, provider, dedupe_key, payload_json, status, received_at)
      VALUES (?, ?, ?, ?, 'received', ?)`,
      [id('mie'), provider, dedupeKey, JSON.stringify(payload ?? {}).slice(0, 200000), ts]);
    return false;
  } catch {
    return true; // unique conflict => duplicate
  }
}

async function processEvent(adapter: MessengerAdapter, event: InboundMessengerEvent) {
  const duplicate = await ensureNotDuplicate(event.provider, event.dedupeKey, event.raw);
  if (duplicate) return;

  // 1) /start <code> => link account
  if (event.kind === 'start' && event.startArg) {
    const account = await findPendingAccountByCode(event.provider, event.startArg);
    if (account) {
      const ts = nowIso();
      await run(`UPDATE messenger_accounts SET status='disconnected', external_chat_id=NULL, updated_at=? WHERE provider=? AND external_chat_id=? AND id <> ? AND status='connected'`, [ts, event.provider, event.chatId, account.id]).catch(()=>undefined);
      await run(`UPDATE messenger_accounts SET external_chat_id=?, external_username=?, status='connected', linked_at=?, last_seen_at=?, updated_at=?, verification_code_hash=NULL, verification_expires_at=NULL WHERE id=?`,
        [event.chatId, event.username ?? null, ts, ts, ts, account.id]);
      await writeAudit({ actorId: account.user_id, actorName: 'system', action: 'messenger.linked', entityType: 'messenger_account', entityId: account.id, after: { provider: event.provider, chatId: event.chatId } }).catch(() => undefined);
      await sendMenu(adapter, event.chatId, `✅ اتصال انجام شد. حساب شما به ${providerLabel(event.provider)} در تک پیشخوان متصل شد.\n\n${welcomeText(event.provider)}`);
      await run(`UPDATE messenger_inbound_events SET status='processed', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
      return;
    }
  }

  // 2) identify linked staff account
  let account = await one<any>(`SELECT * FROM messenger_accounts WHERE provider=? AND external_chat_id=? AND status='connected'`, [event.provider, event.chatId]);
  if (!account) {
    // Allow manual code submission for linking (when /start deep-link didn't include arg)
    const text = (event.text || '').trim();
    const codeMatch = text.match(/^(?:اتصال|code|link)\s*[:：]?\s*(\d{6,10})$/i) || text.match(/^(\d{8})$/);
    if (codeMatch) {
      const pending = await findPendingAccountByCode(event.provider, codeMatch[1]);
      if (pending) {
        const ts = nowIso();
        await run(`UPDATE messenger_accounts SET status='disconnected', external_chat_id=NULL, updated_at=? WHERE provider=? AND external_chat_id=? AND id <> ? AND status='connected'`, [ts, event.provider, event.chatId, pending.id]).catch(()=>undefined);
        await run(`UPDATE messenger_accounts SET external_chat_id=?, external_username=?, status='connected', linked_at=?, last_seen_at=?, updated_at=?, verification_code_hash=NULL, verification_expires_at=NULL WHERE id=?`,
          [event.chatId, event.username ?? null, ts, ts, ts, pending.id]);
        await writeAudit({ actorId: pending.user_id, actorName: 'system', action: 'messenger.linked', entityType: 'messenger_account', entityId: pending.id, after: { provider: event.provider, chatId: event.chatId, via: 'code' } }).catch(() => undefined);
        await sendMenu(adapter, event.chatId, `✅ اتصال انجام شد. حساب شما به ${providerLabel(event.provider)} در تک پیشخوان متصل شد.\n\n${welcomeText(event.provider)}`);
        await run(`UPDATE messenger_inbound_events SET status='processed', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
        return;
      }
    }
    await adapter.sendMessage({ chatId: event.chatId, text: 'این حساب هنوز به تک پیشخوان متصل نشده است.\nاز صفحهٔ پروفایل کاربری، دکمهٔ اتصال را بزنید و کد یک‌بارمصرف را همین‌جا بفرستید (مثال: «اتصال 12345678»).' }).catch(() => undefined);
    await run(`UPDATE messenger_inbound_events SET status='ignored', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
    return;
  }

  await run(`UPDATE messenger_accounts SET last_seen_at=?, external_username=COALESCE(?, external_username), updated_at=? WHERE id=?`, [nowIso(), event.username ?? null, nowIso(), account.id]);

  // Rubika emits StartedBot separately from a text message. A repeated Start
  // by an already-linked employee should still receive an explicit response.
  if (event.kind === 'start') {
    await sendMenu(adapter, event.chatId, `سلام! ربات ${providerLabel(event.provider)} به حساب شما در تک پیشخوان متصل است.\n\n${welcomeText(event.provider)}`).catch(() => undefined);
    await run(`UPDATE messenger_inbound_events SET status='processed', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
    return;
  }

  // 3) callback actions
  if (event.kind === 'callback' && event.callbackData) {
    await handleCallback(adapter, event, account);
    await run(`UPDATE messenger_inbound_events SET status='processed', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
    return;
  }

  // 4) text => either a command "اتصال <code>" or a reply to a thread
  const text = (event.text || '').trim();
  if (!text) { await run(`UPDATE messenger_inbound_events SET status='ignored', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]); return; }

  // allow manual code submit
  const codeMatch = text.match(/^(?:اتصال|code|link)\s*[:：]?\s*(\d{6,10})$/i) || text.match(/^(\d{8})$/);
  if (codeMatch) {
    const accountPending = await findPendingAccountByCode(event.provider, codeMatch[1]);
    if (accountPending && accountPending.user_id === account.user_id) {
      // already linked same user/chat; ignore
    }
  }

  // If reply_to_external_message_id maps to a thread target, reply into that thread.
  let targetThreadId: string | null = null;
  if (event.replyToExternalMessageId) {
    const target = await one<any>(`SELECT thread_id FROM messenger_thread_targets WHERE provider=? AND target_chat_id=? AND last_notified_message_id=? ORDER BY updated_at DESC LIMIT 1`,
      [event.provider, event.chatId, event.replyToExternalMessageId]);
    if (target?.thread_id) targetThreadId = target.thread_id;
  }
  // pending reply target (set when staff tapped "Reply" button)
  if (!targetThreadId) {
    targetThreadId = await getPendingReplyTarget(account.id);
    // validate pending target is still valid/assigned to this user or unassigned
    if (targetThreadId) {
      const th = await one<any>('SELECT id, assigned_to, status FROM threads WHERE id=?', [targetThreadId]);
      if (!th || th.status === 'closed') {
        targetThreadId = null;
        await clearPendingReplyTarget(account.id).catch(() => undefined);
      } else if (th.assigned_to && th.assigned_to !== account.user_id) {
        // no longer assigned to this user
        targetThreadId = null;
        await clearPendingReplyTarget(account.id).catch(() => undefined);
      }
    }
  }
  // fallback: only if exactly ONE open thread is assigned to this staff (no guessing).
  if (!targetThreadId) {
    const rows = await q<any>(`SELECT t.thread_id, th.subject, th.visitor_name, u.full_name AS customer_name
      FROM messenger_thread_targets t
      JOIN threads th ON th.id=t.thread_id
      LEFT JOIN users u ON u.id=th.customer_id
      WHERE t.provider=? AND t.target_chat_id=? AND th.status='open' AND (th.assigned_to=? OR th.assigned_to IS NULL OR th.assigned_to='')
      ORDER BY t.updated_at DESC LIMIT 5`,
      [event.provider, event.chatId, account.user_id]);
    const unique = Array.from(new Map(rows.map((r: any) => [r.thread_id, r])).values());
    const mine = unique.filter((r: any) => true); // already filtered
    if (mine.length === 1) {
      targetThreadId = mine[0].thread_id;
    } else if (mine.length > 1) {
      // Ask user to pick explicitly (no misrouting)
      const lines = mine.slice(0, 5).map((r: any, i: number) => `${i + 1}. ${(r.customer_name || r.visitor_name || 'مشتری')} — ${(r.subject || '').slice(0, 40)}`).join('\n');
      await adapter.sendMessage({ chatId: event.chatId, text: `چند گفت‌وگوی فعال دارید. برای جلوگیری از ارسال اشتباه، لطفاً روی دکمه «پاسخ» همان گفتگو بزنید یا با Reply به پیام همان گفتگو پاسخ دهید.\n\nگفت‌وگوهای فعال:\n${lines}` }).catch(() => undefined);
      await run(`UPDATE messenger_inbound_events SET status='ignored', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
      return;
    }
  }

  if (!targetThreadId) {
    await sendMenu(adapter, event.chatId, 'گفت‌وگوی مقصد مشخص نیست. برای پاسخ به یک گفت‌وگو، ابتدا آن را از «کارهای من» باز کنید و دکمهٔ «پاسخ» را بزنید.').catch(() => undefined);
    await run(`UPDATE messenger_inbound_events SET status='ignored', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
    return;
  }

  await postStaffReplyFromMessenger({ provider: event.provider, account, threadId: targetThreadId, text, externalMessageId: event.externalMessageId || null });
  await run(`UPDATE messenger_inbound_events SET status='processed', processed_at=? WHERE provider=? AND dedupe_key=?`, [nowIso(), event.provider, event.dedupeKey]);
}

export function welcomeText(provider: MessengerProvider): string {
  return `سلام 👋\nبه ربات ${providerLabel(provider)} تک پیشخوان خوش آمدید.\nاز دکمه‌های زیر استفاده کنید یا از منوی «/» دستورها را ببینید.`;
}

/// Sends the welcome text with the platform's own menu shape. Every path that
/// used to answer with plain prose ("not linked", "unknown target") now answers
/// with something the user can *press*, which is what was missing on the phone.
async function sendMenu(adapter: MessengerAdapter, chatId: string, text: string) {
  await adapter.sendMessage({ chatId, text, replyMarkup: mainMenuMarkup(adapter.provider) });
}

async function handleCallback(adapter: MessengerAdapter, event: InboundMessengerEvent, account: any) {
  const data = String(event.callbackData || '');
  const menu = isMenuData(data);
  if (menu) {
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'در حال آماده‌سازی…' });
    await sendMenuSection(adapter, event.chatId, account, menu);
    return;
  }
  const [action, threadId] = data.split(':');
  if (!threadId) {
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'داده نامعتبر است.' });
    return;
  }
  const thread = await one<any>('SELECT * FROM threads WHERE id = ?', [threadId]);
  if (!thread) {
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'گفت‌وگو پیدا نشد.' });
    return;
  }

  const authLike = { user: { id: account.user_id, kind: 'staff', fullName: 'staff' }, permissions: await loadPermissionsForUser(account.user_id) };

  if (action === 'claim') {
    try {
      await claimThread(threadId, { user: { id: account.user_id, kind: 'staff' }, permissions: authLike.permissions });
      if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'گفت‌وگو به شما اختصاص یافت.' });
      await adapter.sendMessage({ chatId: event.chatId, text: `✅ گفتگو ${thread.subject || threadId} به شما اختصاص یافت. برای پاسخ، روی «پاسخ» بزنید یا Reply کنید.` , replyMarkup: adapter.buildThreadKeyboard?.(threadId) });
    } catch (e: any) {
      if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: e?.message || 'امکان پذیرش نبود.' });
    }
    return;
  }

  if (action === 'close') {
    await run(`UPDATE threads SET status='closed', queue_state='closed' WHERE id=?`, [threadId]);
    await writeAudit({ actorId: account.user_id, actorName: 'messenger', action: 'thread.close', entityType: 'thread', entityId: threadId, after: { source: event.provider } }).catch(() => undefined);
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'گفت‌وگو بسته شد.' });
    await adapter.sendMessage({ chatId: event.chatId, text: `🔒 گفت‌وگو «${thread.subject || threadId}» بسته شد.` });
    return;
  }

  if (action === 'view') {
    const msgs = await messageRows(threadId);
    const last = msgs.slice(-5).map((m) => `- ${m.sender_name_snapshot || m.sender_name || 'کاربر'}: ${String(m.body || '').slice(0, 120)}`).join('\n');
    const textOut = `گفت‌وگو: ${thread.subject || threadId}\nوضعیت: ${thread.queue_state || thread.status}\n\nآخرین پیام‌ها:\n${last || '—'}`;
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'نمایش گفتگو' });
    await adapter.sendMessage({ chatId: event.chatId, text: textOut.slice(0, 3500), replyMarkup: adapter.buildThreadKeyboard?.(threadId) });
    return;
  }

  if (action === 'reply') {
    await setPendingReplyTarget(account.id, threadId);
    await upsertThreadTarget(event.provider, threadId, event.chatId, account.user_id);
    if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'پاسخ شما دریافت می‌شود.' });
    await adapter.sendMessage({ chatId: event.chatId, text: `✍️ پاسخ خود را برای گفت‌وگوی «${thread.subject || threadId}» بنویسید. (همین پیام بعدی به عنوان پاسخ ثبت می‌شود)` });
    return;
  }

  if (adapter.answerCallback && event.callbackId) await adapter.answerCallback({ callbackId: event.callbackId, text: 'دستور ناشناخته.' });
}

/// What each working menu button actually shows. Only sections backed by real
/// data are published; shift/performance/income stay in the web panel until
/// they are implemented rather than pretending with placeholder text.
async function sendMenuSection(adapter: MessengerAdapter, chatId: string, account: any, section: string) {
  if (section === 'help') {
    const text = `راهنمای ربات ${providerLabel(adapter.provider)}:\n` +
      '• «درخواست‌های جدید»: گفت‌وگوهای بدون مسئول؛ با دکمهٔ «پذیرش» بردارید.\n' +
      '• «کارهای من»: گفت‌وگوهای اختصاص‌یافته به شما.\n' +
      '• برای پاسخ، دکمهٔ «پاسخ» را بزنید و پیام بعدی خود را بنویسید.\n' +
      '• با Reply روی یک پیام هم می‌توانید جواب همان گفت‌وگو را بدهید.\n' +
      '• برای قطع اتصال از پنل سایت استفاده کنید.';
    await sendMenu(adapter, chatId, text);
    return;
  }
  const where = section === 'new'
    ? `COALESCE(t.queue_state, 'new') = 'new' AND (t.assigned_to IS NULL OR t.assigned_to = '') AND t.status <> 'closed'`
    : section === 'waiting'
      ? `t.assigned_to = ? AND t.queue_state = 'waiting_customer' AND t.status <> 'closed'`
      : `t.assigned_to = ? AND t.status <> 'closed'`;
  const params = section === 'new' ? [] : [account.user_id];
  const rows = await q<any>(
    `SELECT t.id, t.subject, COALESCE(t.queue_state, 'new') AS state, t.last_message_at
       FROM threads t WHERE ${where}
      ORDER BY COALESCE(t.last_message_at, t.created_at) DESC LIMIT 3`,
    params,
  ).catch(() => [] as any[]);
  const title = section === 'new' ? 'درخواست‌های جدید' : section === 'waiting' ? 'منتظر پاسخ مشتری' : 'کارهای من';
  if (!rows.length) {
    await sendMenu(adapter, chatId, `${title}: موردی نیست.`);
    return;
  }
  await sendMenu(adapter, chatId, `${title}: ${rows.length} مورد`);
  for (const row of rows) {
    await adapter.sendMessage({
      chatId,
      text: `• ${String(row.subject || row.id).slice(0, 80)}\nوضعیت: ${row.state}`,
      replyMarkup: adapter.buildThreadKeyboard?.(String(row.id)),
    });
  }
}

async function loadPermissionsForUser(userId: string): Promise<string[] | '*'> {
  const row = await one<any>(`SELECT r.permissions FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?`, [userId]);
  try { return row?.permissions === '*' ? '*' : JSON.parse(row?.permissions ?? '[]'); } catch { return []; }
}

async function setPendingReplyTarget(accountId: string, threadId: string) {
  const row = await one<any>('SELECT meta_json FROM messenger_accounts WHERE id=?', [accountId]);
  let meta: any = {};
  try { meta = JSON.parse(row?.meta_json || '{}'); } catch { meta = {}; }
  meta.pendingThreadId = threadId;
  meta.pendingAt = nowIso();
  await run('UPDATE messenger_accounts SET meta_json=?, updated_at=? WHERE id=?', [JSON.stringify(meta), nowIso(), accountId]);
}

async function getPendingReplyTarget(accountId: string): Promise<string | null> {
  const row = await one<any>('SELECT meta_json FROM messenger_accounts WHERE id=?', [accountId]);
  try { const meta = JSON.parse(row?.meta_json || '{}'); return meta.pendingThreadId || null; } catch { return null; }
}

async function clearPendingReplyTarget(accountId: string) {
  const row = await one<any>('SELECT meta_json FROM messenger_accounts WHERE id=?', [accountId]);
  let meta: any = {};
  try { meta = JSON.parse(row?.meta_json || '{}'); } catch { meta = {}; }
  delete meta.pendingThreadId; delete meta.pendingAt;
  await run('UPDATE messenger_accounts SET meta_json=?, updated_at=? WHERE id=?', [JSON.stringify(meta), nowIso(), accountId]);
}

async function upsertThreadTarget(provider: MessengerProvider, threadId: string, chatId: string, staffUserId: string) {
  const existing = await one<any>('SELECT id FROM messenger_thread_targets WHERE provider=? AND thread_id=? AND target_chat_id=? AND staff_user_id=?', [provider, threadId, chatId, staffUserId]);
  const ts = nowIso();
  if (existing) {
    await run('UPDATE messenger_thread_targets SET updated_at=? WHERE id=?', [ts, existing.id]);
    return existing.id;
  }
  const tid = id('mtt');
  await run('INSERT INTO messenger_thread_targets (id, provider, thread_id, target_chat_id, staff_user_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
    [tid, provider, threadId, chatId, staffUserId, ts, ts]);
  return tid;
}

async function postStaffReplyFromMessenger(input: { provider: MessengerProvider; account: any; threadId: string; text: string; externalMessageId: string | null }) {
  const thread = await one<any>('SELECT * FROM threads WHERE id=?', [input.threadId]);
  if (!thread) throw notFound('گفت‌وگو پیدا نشد.');
  if (thread.status === 'closed') throw badRequest('این گفت‌وگو بسته شده است.');

  // Permission guard: account owner must be active staff/admin with messages.view
  const user = await one<any>(`SELECT u.id, u.kind, u.status, u.full_name, r.permissions FROM users u LEFT JOIN roles r ON r.id=u.role_id WHERE u.id=?`, [input.account.user_id]);
  if (!user || !['staff', 'admin'].includes(user.kind) || user.status !== 'active') throw forbidden('حساب کارمند معتبر نیست.');
  let permissions: string[] | '*' = [];
  try { permissions = user.permissions === '*' ? '*' : JSON.parse(user.permissions ?? '[]'); } catch { permissions = []; }
  if (!hasPermission(permissions, 'messages.view')) throw forbidden('دسترسی پاسخ‌گویی ندارید.');

  // Assignment guard: do not post into another person's claimed thread.
  const isMgr = hasPermission(permissions, 'settings.manage') || hasPermission(permissions, 'messages.assign') || user.kind === 'admin';
  if (thread.assigned_to && thread.assigned_to !== user.id && !isMgr) {
    const adapter = await getAdapter(input.provider);
    await adapter?.sendMessage({ chatId: input.account.external_chat_id, text: '⛔ این گفتگو به همکار دیگری اختصاص یافته است. فقط مسئول گفتگو یا مدیر می‌تواند پاسخ دهد.' }).catch(() => undefined);
    return;
  }
  // Auto-claim on reply if unassigned.
  if (!thread.assigned_to) {
    try {
      await run(`UPDATE threads SET assigned_to=?, accepted_by=?, accepted_at=?, queue_state='in_progress' WHERE id=? AND (assigned_to IS NULL OR assigned_to='') AND status<>'closed'`, [user.id, user.id, nowIso(), thread.id]);
      const refreshed = await one<any>('SELECT * FROM threads WHERE id=?', [thread.id]);
      if (refreshed) Object.assign(thread, refreshed);
    } catch { /* ignore */ }
    if (thread.assigned_to && thread.assigned_to !== user.id && !isMgr) {
      const adapter = await getAdapter(input.provider);
      await adapter?.sendMessage({ chatId: input.account.external_chat_id, text: '⛔ این گفتگو هم‌اکنون توسط همکار دیگری پذیرفته شد.' }).catch(() => undefined);
      return;
    }
  }

  const ts = nowIso();
  const msgId = id('msg');
  const identity = await senderIdentity(user.id);
  await run(
    `INSERT INTO messages (id, thread_id, sender_id, sender_role, body, created_at, sender_name_snapshot, sender_avatar_file_id, sender_job_title, external_source, external_message_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [msgId, thread.id, user.id, user.kind, input.text, ts, identity.name, identity.avatarFileId, identity.jobTitle, input.provider, input.externalMessageId],
  );
  await run(
    `UPDATE threads SET last_message_at=?, last_staff_message_at=?, status='open', queue_state='waiting_customer', assigned_to=COALESCE(assigned_to, ?), accepted_by=COALESCE(accepted_by, ?), accepted_at=COALESCE(accepted_at, ?) WHERE id=?`,
    [ts, ts, user.id, user.id, ts, thread.id],
  );
  await clearPendingReplyTarget(input.account.id).catch(() => undefined);

  // Notify customer
  await notifyUser(thread.customer_id, {
    title: `پاسخ جدید از دفتر`,
    body: input.text.slice(0, 120),
    kind: 'info',
    link: threadLink('customer', thread.id),
    eventType: 'message',
    idempotencyKey: `message:${msgId}:${thread.customer_id}`,
    sms: { eventCode: 'customer_message', variables: { action: 'برای خواندن پیام وارد بخش پیام‌ها شوید' } },
  }).catch(() => undefined);

  // Confirm to sender in messenger
  const adapter = await getAdapter(input.provider);
  await adapter?.sendMessage({ chatId: input.account.external_chat_id, text: '✅ پاسخ شما در گفت‌وگوی سایت ثبت شد.' }).catch(() => undefined);
}

export async function notifyThreadToMessengers(threadId: string, message: { id: string; body: string; senderRole: string }) {
  // Send notification to connected staff messengers for this thread's assignee/watchers.
  const thread = await one<any>('SELECT * FROM threads WHERE id=?', [threadId]);
  if (!thread) return;
  // If assigned, notify assignee; otherwise notify all connected staff/admin accounts with messages.view? (could be noisy)
  // We'll notify: assignee if exists; else managers only (safe).
  let targets: any[] = [];
  if (thread.assigned_to) {
    targets = await q<any>(`SELECT * FROM messenger_accounts WHERE user_id=? AND status='connected'`, [thread.assigned_to]);
  } else {
    targets = await q<any>(
      `SELECT ma.* FROM messenger_accounts ma
       JOIN users u ON u.id=ma.user_id
       JOIN roles r ON r.id=u.role_id
       WHERE ma.status='connected' AND u.status='active' AND r.code IN ('super_admin','manager')`
    );
  }
  for (const acc of targets) {
    const adapter = await getAdapter(acc.provider as MessengerProvider);
    if (!adapter) continue;
    const who = message.senderRole === 'customer' ? (thread.visitor_name || 'مشتری') : message.senderRole;
    const app = (process.env.APP_URL || '').replace(/\/$/, '');
    const link = app ? `${app}/admin/messages/${threadId}` : `/admin/messages/${threadId}`;
    const text = `📩 پیام جدید پشتیبانی\nمشتری: ${who}\nشناسه گفتگو: ${threadId}\nموضوع: ${thread.subject || '—'}\nکانال: ${thread.channel || 'web'}\nزمان: ${new Date().toLocaleString('fa-IR')}\n\n${message.body.slice(0, 700)}\n\nلینک: ${link}\n\nبرای پاسخ: روی دکمه «پاسخ» بزنید یا با Reply به این پیام پاسخ دهید.`;
    const result = await adapter.sendMessage({
      chatId: acc.external_chat_id,
      text,
      replyMarkup: adapter.buildThreadKeyboard?.(threadId),
    });
    const ts = nowIso();
    if (result.ok) {
      await upsertThreadTarget(acc.provider, threadId, acc.external_chat_id, acc.user_id);
      if (result.externalMessageId) {
        await run(`UPDATE messenger_thread_targets SET last_notified_message_id=?, updated_at=? WHERE provider=? AND thread_id=? AND target_chat_id=? AND staff_user_id=?`,
          [result.externalMessageId, ts, acc.provider, threadId, acc.external_chat_id, acc.user_id]).catch(() => undefined);
      }
    } else {
      await run(`INSERT INTO messenger_outbox (id, provider, account_id, thread_id, message_id, chat_id, payload_json, status, attempts, max_attempts, last_error, next_attempt_at, created_at)
        VALUES (?,?,?,?,?,?,?,?,1,5,?,?,?)`,
        [id('mob'), acc.provider, acc.id, threadId, message.id, acc.external_chat_id, JSON.stringify({ text, threadId, replyMarkup: { threadId } }), 'pending', result.error || 'send_failed', new Date(Date.now() + 60_000).toISOString(), ts]).catch(() => undefined);
    }
  }
}

export async function drainMessengerOutbox(limit = 20): Promise<{ picked: number; sent: number; failed: number }> {
  const ts = nowIso();
  const rows = await q<any>(
    `SELECT * FROM messenger_outbox WHERE status IN ('pending','failed') AND attempts < max_attempts AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at ASC LIMIT ?`,
    [ts, limit],
  );
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const adapter = await getAdapter(row.provider as MessengerProvider);
    if (!adapter) { failed++; continue; }
    // confirm account is still connected
    const acc = row.account_id ? await one<any>('SELECT * FROM messenger_accounts WHERE id=?', [row.account_id]) : null;
    if (acc && acc.status !== 'connected') {
      await run(`UPDATE messenger_outbox SET status='dead', last_error='account_disconnected', updated_at=? WHERE id=?`, [nowIso(), row.id]).catch(() => undefined);
      failed++;
      continue;
    }
    let payload: any = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch { payload = {}; }
    const result = await adapter.sendMessage({
      chatId: row.chat_id,
      text: payload.text || '',
      replyMarkup: adapter.buildThreadKeyboard && row.thread_id ? adapter.buildThreadKeyboard(row.thread_id) : undefined,
    });
    const attempts = Number(row.attempts || 0) + 1;
    if (result.ok) {
      sent++;
      await run(`UPDATE messenger_outbox SET status='sent', attempts=?, sent_at=?, last_error=NULL WHERE id=?`, [attempts, nowIso(), row.id]).catch(() => undefined);
      if (result.externalMessageId && row.thread_id && row.chat_id) {
        const target = await one<any>('SELECT staff_user_id FROM messenger_thread_targets WHERE provider=? AND thread_id=? AND target_chat_id=? ORDER BY updated_at DESC LIMIT 1', [row.provider, row.thread_id, row.chat_id]);
        if (target?.staff_user_id) {
          await run(`UPDATE messenger_thread_targets SET last_notified_message_id=?, updated_at=? WHERE provider=? AND thread_id=? AND target_chat_id=? AND staff_user_id=?`,
            [result.externalMessageId, nowIso(), row.provider, row.thread_id, row.chat_id, target.staff_user_id]).catch(() => undefined);
        }
      }
    } else {
      failed++;
      const backoffMs = Math.min(15 * 60_000, 30_000 * Math.pow(2, attempts - 1));
      const next = new Date(Date.now() + backoffMs).toISOString();
      const status = attempts >= Number(row.max_attempts || 5) ? 'dead' : 'pending';
      await run(`UPDATE messenger_outbox SET status=?, attempts=?, last_error=?, next_attempt_at=? WHERE id=?`,
        [status, attempts, result.error || 'send_failed', next, row.id]).catch(() => undefined);
    }
  }
  return { picked: rows.length, sent, failed };
}
