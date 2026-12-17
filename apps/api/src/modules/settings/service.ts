import { q, one, run, nowIso, jsonParse } from '../../db/index.js';
import { decryptSecret, encryptSecret, maskSecret } from '../../lib/crypto.js';
import { SETTINGS, SETTING_GROUPS, settingDef, type SettingDef, type SettingGroupCode } from './definitions.js';
import { HttpError, badRequest } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { CUSTOM_VALIDATORS } from './custom-validators.js';

type Value = string | number | boolean;
let cache: Map<string, string> | null = null;

function decode(def: SettingDef | undefined, raw: string | null | undefined): Value {
  if (!def) return raw ?? '';
  if (def.immutable) return def.default;
  if (raw === null || raw === undefined) return def.default;
  switch (def.type) {
    case 'boolean':
      return raw === 'true' || raw === '1';
    case 'number':
      return raw === '' ? Number(def.default) : Number(raw);
    default:
      return raw;
  }
}

function tooLong(raw: string, def: SettingDef) {
  // cheap DoS guard; individual field validation happens below
  if (raw.length > 200_000) throw badRequest(`مقدار «${def.label}» بیش از حد طولانی است.`);
}

function validate(def: SettingDef, value: Value): string {
  const str = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value ?? '');
  tooLong(str, def);

  if (def.type === 'number') {
    const n = Number(str === '' ? def.default : str);
    if (!Number.isFinite(n)) throw badRequest(`«${def.label}» باید عدد باشد.`);
    if (['backup.external_retention', 'backup.external_retention_days', 'backup.retention_min_count'].includes(def.key) && !Number.isInteger(n)) throw badRequest(`«${def.label}» باید عدد صحیح باشد.`);
    if (def.min !== undefined && n < def.min) throw badRequest(`«${def.label}» نباید کمتر از ${def.min} باشد.`);
    if (def.max !== undefined && n > def.max) throw badRequest(`«${def.label}» نباید بیشتر از ${def.max} باشد.`);
    return String(n);
  }
  if (def.type === 'boolean') {
    return value === true || str === 'true' || str === '1' ? 'true' : 'false';
  }
  if (def.type === 'json') {
    try {
      JSON.parse(str || 'null');
    } catch {
      throw badRequest(`«${def.label}» باید JSON معتبر باشد.`);
    }
    const normalized = str === '' ? 'null' : str;
    const custom = ['landing.hero_slides', 'sms.urgent_recipients'].includes(def.key) ? CUSTOM_VALIDATORS[def.key] : undefined;
    if (custom) {
      try { return custom(normalized); } catch (error: any) { throw badRequest(error?.message ?? `«${def.label}» معتبر نیست.`); }
    }
    return normalized;
  }
  if (def.type === 'url' && str) {
    if (!/^https?:\/\/[^\s]+$/i.test(str)) throw badRequest(`«${def.label}» باید نشانی معتبر با http یا https باشد.`);
  }
  if (def.type === 'email' && str && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
    throw badRequest(`«${def.label}» ایمیل معتبر نیست.`);
  }
  if (def.type === 'color' && str && !/^#[0-9a-f]{6}$/i.test(str)) {
    throw badRequest(`«${def.label}» باید یک رنگ hex مانند #1d4ed8 باشد.`);
  }
  if (def.type === 'cron' && str) {
    const parts = str.trim().split(/\s+/);
    if (parts.length !== 5) throw badRequest(`«${def.label}» باید قالب cron پنج‌بخشی داشته باشد.`);
  }
  if (def.type === 'tel' && str && !/^[0-9+\-\s()]{6,20}$/.test(str)) {
    throw badRequest(`«${def.label}» شماره تماس معتبر نیست.`);
  }
  const maxLen = def.type === 'textarea' ? 20000 : def.type === 'text' || def.type === 'password' ? 2000 : 500;
  if (str.length > maxLen) throw badRequest(`«${def.label}» بیش از حد طولانی است.`);
  const custom = CUSTOM_VALIDATORS[def.key];
  if (custom) {
    try {
      return custom(str);
    } catch (error: any) {
      throw badRequest(error?.message ?? `«${def.label}» معتبر نیست.`);
    }
  }
  return str;
}

/** Load every setting into an in-process cache (invalidated on writes). */
async function loadCache(): Promise<Map<string, string>> {
  if (cache) return cache;
  const rows = await q<{ key: string; value: string | null }>('SELECT key, value FROM settings');
  cache = new Map(rows.map((r) => [r.key, r.value ?? '']));
  return cache;
}

/** Create missing rows from the catalogue. Safe to run on every boot. */
export async function ensureSettingDefaults(): Promise<number> {
  const existing = new Set((await q<{ key: string }>('SELECT key FROM settings')).map((r) => r.key));
  const ts = nowIso();
  let inserted = 0;
  for (const def of SETTINGS) {
    if (existing.has(def.key)) {
      if(def.secret){const row=await one<any>('SELECT value FROM settings WHERE key=?',[def.key]);if(row?.value && !row.value.startsWith('v1:'))await run('UPDATE settings SET value=?,is_secret=1 WHERE key=?',[encryptSecret(row.value),def.key]);}
      continue;
    }
    await run(
      'INSERT INTO settings (key, value, group_name, is_secret, updated_at) VALUES (?, ?, ?, ?, ?)',
      [def.key, String(def.default), def.group, def.secret ? 1 : 0, ts],
    );
    inserted += 1;
  }
  await migrateLegacyPaymentSettings();
  await migrateStoreLinks();
  await normalizeLogRetentionPolicy();
  await migrateLatinBrandName();
  await migrateBrandNameFa();
  cache = null;
  return inserted;
}

/** Move the pre-multi-provider settings once; copy encrypted secret bytes as-is. */
async function migrateLegacyPaymentSettings(): Promise<void> {
  const marker = await one<{ value: string }>("SELECT value FROM settings WHERE key='payments.legacy_migrated'");
  if (!marker || marker.value === 'true' || marker.value === '1') return;
  const legacy = await q<{ key: string; value: string | null }>(
    "SELECT key, value FROM settings WHERE key IN ('accounting.online_payment_enabled','accounting.gateway','accounting.gateway_merchant_id','accounting.gateway_sandbox','accounting.gateway_callback_url','accounting.gateway_timeout_seconds')",
  );
  const values = new Map(legacy.map((row) => [row.key, row.value ?? '']));
  const selected = values.get('accounting.gateway') ?? 'none';
  const ts = nowIso();
  const migrated: Array<[string, string]> = [
    ['payments.enabled', values.get('accounting.online_payment_enabled') || 'false'],
    ['payments.zarinpal.enabled', selected === 'zarinpal' ? 'true' : 'false'],
    ['payments.zarinpal.merchant_id', values.get('accounting.gateway_merchant_id') ?? ''],
    ['payments.zarinpal.sandbox', values.get('accounting.gateway_sandbox') || 'true'],
    ['payments.internal_sandbox.enabled', selected === 'sandbox' || selected === 'test' || selected === 'mock' ? 'true' : 'false'],
    ['payments.callback_base_url', values.get('accounting.gateway_callback_url') ?? ''],
    ['payments.timeout_seconds', values.get('accounting.gateway_timeout_seconds') || '15'],
    ['payments.legacy_migrated', 'true'],
  ];
  for (const [key, value] of migrated) {
    await run('UPDATE settings SET value=?, group_name=?, is_secret=?, updated_at=? WHERE key=?',
      [value, 'payments', key === 'payments.zarinpal.merchant_id' ? 1 : 0, ts, key]);
  }
}

/**
 * `landing.app_button_label` used to name the *only* download button. The label
 * now belongs to the direct-APK card specifically, since Bazaar and Myket have
 * their own names. An untouched install therefore still says "دریافت اپلیکیشن"
 * on a card that actually downloads an APK — this rewrites exactly that legacy
 * value, and only that, so any wording the office chose is left alone.
 */
const LEGACY_BUTTON_LABELS = new Set(['', 'دریافت اپلیکیشن', 'دانلود اپلیکیشن', 'دریافت اپلیکیشن اندروید']);

async function migrateStoreLinks(): Promise<void> {
  const row = await one<{ value: string }>("SELECT value FROM settings WHERE key = 'landing.app_button_label'");
  if (!row) return;
  if (!LEGACY_BUTTON_LABELS.has(String(row.value ?? '').trim())) return;
  // Only while the app is still unpublished. Once the office has a live link
  // they will have edited the label themselves, and this must not fire again.
  const live = await one<{ value: string }>(
    "SELECT value FROM settings WHERE key = 'landing.app_android_url' AND value <> ''",
  );
  if (live) return;
  await run(
    'UPDATE settings SET value = ?, updated_at = ? WHERE key = ?',
    ['دانلود مستقیم', nowIso(), 'landing.app_button_label'],
  );
}

/**
 * Mission policy: log retention is exactly 7 days. Normalize legacy installs
 * that still carry the old 90-day (or any other) value so the effective policy
 * is consistent across DB, file archives and rotation.
 */
async function normalizeLogRetentionPolicy(): Promise<void> {
  const keys = ['monitoring.log_retention_days', 'maintenance.log_retention_days'];
  const ts = nowIso();
  for (const key of keys) {
    const row = await one<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
    if (!row) continue;
    const n = Number(row.value);
    if (Number.isFinite(n) && n === 7) continue;
    await run('UPDATE settings SET value = ?, updated_at = ? WHERE key = ?', ['7', ts, key]);
  }
}

/**
 * The Latin brand word changed with the domain: Pishkan → takpishkhan. Move
 * only the old default so a custom Latin name an operator typed is preserved.
 * Idempotent — the WHERE clause never matches the new value.
 */
async function migrateLatinBrandName(): Promise<void> {
  await run(
    "UPDATE settings SET value = ?, updated_at = ? WHERE key = 'site.name_en' AND value IN ('Pishkan', 'pishkan')",
    ['takpishkhan', nowIso()],
  );
}

/**
 * The Persian brand word is «تک پیشخوان». Installations that still carry the
 * pre-rename default «پیشخوان» on site.name / site.short_name are moved once;
 * a value the operator typed themselves is never touched.
 */
async function migrateBrandNameFa(): Promise<void> {
  await run(
    "UPDATE settings SET value = ?, updated_at = ? WHERE key IN ('site.name', 'site.short_name') AND value = 'پیشخوان'",
    ['تک پیشخوان', nowIso()],
  );
}

/* --------------------------------- read API -------------------------------- */

/** Raw, decrypted value for internal use (may contain secrets). */
export async function getSetting(key: string): Promise<Value> {
  const map = await loadCache();
  const def = settingDef(key);
  return decode(def, map.get(key) ?? null);
}
export async function getString(key: string): Promise<string> {
  const v = await getSetting(key);
  return typeof v === 'string' ? v : String(v);
}
export async function getBool(key: string): Promise<boolean> {
  const v = await getSetting(key);
  return v === true || v === 'true';
}
export async function getNumber(key: string): Promise<number> {
  const v = await getSetting(key);
  return Number(v);
}
export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const v = await getString(key);
  return jsonParse<T>(v, fallback);
}

/** Decrypted secret value (server side only). */
export async function getSecret(key: string): Promise<string> {
  const row = await one<{ value: string | null }>('SELECT value FROM settings WHERE key = ?', [key]);
  return decryptSecret(row?.value ?? '');
}

/** Bulk read without secret decryption — used by internal services. */
export async function getMany(keys: string[]): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const key of keys) out[key] = await getSetting(key);
  return out;
}

/** Everything a browser needs before login (branding, feature flags, legal texts). */
export async function publicSettings(): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const def of SETTINGS) {
    if (!def.public) continue;
    out[def.key] = await getSetting(def.key);
  }
  return out;
}

export interface AdminSettingView {
  key: string;
  group: SettingGroupCode;
  type: SettingDef['type'];
  label: string;
  hint?: string;
  value: Value | '';
  hasValue: boolean;
  masked?: string;
  isSecret: boolean;
  options?: SettingDef['options'];
  min?: number;
  max?: number;
  placeholder?: string;
  critical?: boolean;
  immutable?: boolean;
  defaultValue: Value;
}

/** Grouped view for the admin settings UI — secrets are masked, never exposed. */
export async function adminSettingsView(): Promise<{
  groups: typeof SETTING_GROUPS;
  settings: AdminSettingView[];
  lastUpdated: string | null;
}> {
  const rows = await q<{ key: string; value: string | null; updated_at: string }>('SELECT key, value, updated_at FROM settings');
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const settings: AdminSettingView[] = [];
  let lastUpdated = '';

  for (const def of SETTINGS) {
    const row = byKey.get(def.key);
    if (row && row.updated_at > lastUpdated) lastUpdated = row.updated_at;
    if (def.hidden) continue;

    if (def.secret) {
      const clear = decryptSecret(row?.value ?? '');
      settings.push({
        key: def.key, group: def.group, type: def.type, label: def.label, hint: def.hint,
        value: '', hasValue: clear.length > 0, masked: maskSecret(clear), isSecret: true,
        options: def.options, min: def.min, max: def.max, placeholder: def.placeholder,
        critical: def.critical, immutable: def.immutable, defaultValue: def.default,
      });
      continue;
    }

    settings.push({
      key: def.key,
      group: def.group,
      type: def.type,
      label: def.label,
      hint: def.hint,
      value: decode(def, row?.value ?? null),
      hasValue: (row?.value ?? '').length > 0,
      isSecret: false,
      options: def.options,
      min: def.min,
      max: def.max,
      placeholder: def.placeholder,
      critical: def.critical,
      immutable: def.immutable,
      defaultValue: def.default,
    });
  }

  return { groups: SETTING_GROUPS, settings, lastUpdated: lastUpdated || null };
}

/* --------------------------------- write API ------------------------------- */

/**
 * Apply a patch of settings.
 *
 * Fixed product policies are rejected above; the remaining safety checks protect
 * staff administrators from lockout and gate other critical settings.
 */
export async function updateSettings(
  patch: Record<string, unknown>,
  actor: { id: string; name: string; ip?: string },
  confirmations: { confirmCritical?: boolean } = {},
): Promise<{ updated: string[] }> {
  const entries = Object.entries(patch ?? {});
  if (entries.length === 0) return { updated: [] };

  const unknown = entries.filter(([k]) => !settingDef(k));
  if (unknown.length) throw badRequest(`تنظیم ناشناخته: ${unknown.map(([k]) => k).join(', ')}`);

  // Fixed product policies remain visible in the catalogue for transparency,
  // but no settings API (including import/reset) may switch customer auth back
  // to passwords or disable OTP. Accept only an explicit restatement of the
  // fixed value, which keeps old settings exports importable without allowing
  // them to override policy.
  for (const [key, value] of entries) {
    const def = settingDef(key)!;
    if (!def.immutable) continue;
    if (validate(def, value as Value) !== validate(def, def.default as Value)) {
      throw badRequest(`«${def.label}» یک سیاست ثابت سامانه است و قابل تغییر نیست.`);
    }
  }
  const editableEntries = entries.filter(([key]) => !settingDef(key)!.immutable);
  if (editableEntries.length === 0) return { updated: [] };

  const normalized: [SettingDef, string][] = editableEntries.map(([key, value]) => {
    const def = settingDef(key)!;
    if (def.secret) {
      const raw = typeof value === 'string' ? value.trim() : '';
      // empty string means "keep the stored secret"
      if (raw === '' || raw.startsWith('••')) return [def, '__KEEP__'];
      return [def, `__ENC__${encryptSecret(raw)}`];
    }
    return [def, validate(def, value as Value)];
  });

  const criticalChanged = normalized.some(([def]) => def.critical);
  if (criticalChanged && !confirmations.confirmCritical) {
    throw badRequest('این تنظیم حساس است. برای اعمال، گزینه تأیید را فعال کنید.');
  }

  const booleanPatch = new Map(normalized.filter(([, v]) => v === 'true' || v === 'false').map(([d, v]) => [d.key, v === 'true']));

  /**
   * Lockout protection for administrators.
   *
   * Disabling staff password login leaves OTP as the only way in, so it is only
   * allowed when SMS is actually usable *and* at least one active administrator
   * has a mobile number. Otherwise the only super admin could be locked out with
   * no self-service recovery path.
   */
  if (booleanPatch.get('auth.staff_password_login') === false) {
    const smsUsers = await one<{id:string}>("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.kind IN ('staff','admin') AND u.status='active' AND u.mfa_enabled=1 AND u.mfa_method='sms' AND r.code <> 'super_admin' LIMIT 1");
    if (smsUsers) throw badRequest('حساب دارای MFA پیامکی به ورود با رمز عبور نیاز دارد؛ ابتدا روش آن را تغییر دهید.');
    const smsEnabled = await getBool('sms.enabled');
    if (!(booleanPatch.get('auth.staff_otp_enabled') ?? await getBool('auth.staff_otp_enabled'))) throw badRequest('پیش از حذف ورود رمزی، ورود پیامکی کارکنان را فعال کنید.');
    const provider = await getString('sms.provider');
    const hasCredential = provider === 'payam_resan' ? Boolean(await getSecret('sms.payam_resan_api_key')) : Boolean((await getSecret('sms.api_key')) || (await getSecret('sms.password')));
    const adminWithMobile = await one<{ id: string }>(
      `SELECT id FROM users WHERE kind = 'admin' AND status = 'active' AND mobile IS NOT NULL AND mobile <> '' LIMIT 1`,
    );
    if (!smsEnabled) {
      throw badRequest('پیش از غیرفعال‌کردن ورود با رمز، ارسال پیامک باید فعال باشد.');
    }
    if (provider === 'console' && process.env.NODE_ENV === 'production') {
      throw badRequest('حالت شبیه‌ساز پیامک در محیط تولید قابل استفاده برای بازیابی ورود نیست.');
    }
    if (provider !== 'console' && !hasCredential) {
      throw badRequest('تا زمانی که اعتبارنامه سرویس پیامک ثبت نشده است، ورود کارکنان با رمز عبور قابل غیرفعال‌سازی نیست.');
    }
    if (!adminWithMobile) {
      throw badRequest('پیش از غیرفعال‌کردن ورود با رمز، شماره موبایل یک مدیر کل فعال را ثبت کنید تا امکان ورود باقی بماند.');
    }
  }

  if (booleanPatch.has('auth.staff_sms_mfa_enabled') && booleanPatch.get('auth.staff_sms_mfa_enabled') !== await getBool('auth.staff_sms_mfa_enabled')) {
    const admin = await one<{ id: string }>("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.kind='admin' AND u.status='active' AND r.code='super_admin' AND u.mfa_enabled=1", [actor.id]);
    if (!admin) throw badRequest('تنظیم MFA پیامکی فقط توسط مدیر کل با ورود دومرحله‌ای فعال مجاز است.');
  }
  for (const key of ['auth.staff_mfa_required', 'security.require_mfa_finance']) {
    if (booleanPatch.has(key) && booleanPatch.get(key) !== await getBool(key)) {
      const admin = await one<{ id: string }>("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.kind='admin' AND u.status='active' AND r.code='super_admin' AND u.mfa_enabled=1", [actor.id]);
      if (!admin) throw badRequest('تغییر سیاست MFA فقط توسط مدیر کل با ورود دومرحله‌ای فعال مجاز است.');
    }
  }
  const enablingStaffMfa = booleanPatch.get('auth.staff_mfa_required') === true && !(await getBool('auth.staff_mfa_required'));
  const enablingFinanceMfa = booleanPatch.get('security.require_mfa_finance') === true && !(await getBool('security.require_mfa_finance'));
  if (enablingStaffMfa || enablingFinanceMfa) {
    const admin = await one<{ id: string }>("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.status = 'active' AND r.code = 'super_admin' AND u.mfa_enabled = 1", [actor.id]);
    if (!admin) throw badRequest('فقط مدیر کل پس از فعال‌سازی ورود دومرحله‌ای حساب خود می‌تواند این سیاست را الزامی کند.');
    // Old deferrals do not bypass a newly enabled policy. Unenrolled sessions
    // are dynamically gated by resolveSession, including sessions racing this write.
    await run("UPDATE sessions SET mfa_enrollment_state = 0 WHERE user_id IN (SELECT id FROM users WHERE kind IN ('staff','admin') AND mfa_enabled = 0) AND revoked_at IS NULL");
  }
  const ts = nowIso();
  const before = await adminSettingsView();
  const beforeValues = new Map(before.settings.map((s) => [s.key, s]));

  for (const [def, raw] of normalized) {
    if (raw === '__KEEP__') continue;
    const stored = raw.startsWith('__ENC__') ? raw.slice('__ENC__'.length) : raw;
    await run(
      `INSERT INTO settings (key, value, group_name, is_secret, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      [def.key, stored, def.group, def.secret ? 1 : 0, ts, actor.id],
    );
  }

  cache = null;

  const changedKeys = normalized.filter(([, v]) => v !== '__KEEP__').map(([d]) => d.key);
  await writeAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: 'settings.update',
    entityType: 'settings',
    entityId: changedKeys.join(','),
    before: Object.fromEntries(changedKeys.map((k) => [k, beforeValues.get(k)?.isSecret ? '[secret]' : beforeValues.get(k)?.value])),
    after: Object.fromEntries(normalized.filter(([, v]) => v !== '__KEEP__').map(([d, v]) => [d.key, d.secret ? '[secret]' : v])),
    ip: actor.ip,
  });

  return { updated: changedKeys };
}

export async function resetSetting(key: string, actor: { id: string; name: string }): Promise<void> {
  const def = settingDef(key);
  if (!def) throw new HttpError(404, 'تنظیم یافت نشد.');
  if (def.immutable) throw badRequest(`«${def.label}» یک سیاست ثابت سامانه است و قابل تغییر نیست.`);
  if (['auth.staff_mfa_required', 'auth.staff_sms_mfa_enabled', 'security.require_mfa_finance'].includes(key) && await getBool(key) !== (def.default === true || def.default === 'true')) {
    const admin = await one<{ id: string }>("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.kind='admin' AND u.status='active' AND r.code='super_admin' AND u.mfa_enabled=1", [actor.id]);
    if (!admin) throw badRequest('تغییر سیاست MFA فقط توسط مدیر کل با ورود دومرحله‌ای فعال مجاز است.');
  }
  await run('UPDATE settings SET value = ?, updated_at = ? WHERE key = ?', [String(def.default), nowIso(), key]);
  cache = null;
  await writeAudit({
    actorId: actor.id, actorName: actor.name, action: 'settings.reset',
    entityType: 'settings', entityId: key, after: { key, value: def.default },
  });
}

/** Called by tests / long-running workers after external writes. */
export function invalidateSettingsCache(): void {
  cache = null;
}
