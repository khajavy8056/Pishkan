import { nowIso, one, q, run } from '../../db/index.js';
import { getString } from '../settings/service.js';
import { badRequest } from '../../http/errors.js';

export interface DomainMigrationInput {
  newDomain: string;
  serverIp?: string;
  mailHost?: string; // e.g. "mail"
  includeWww?: boolean;
  includeApiSubdomain?: boolean;
  apiSubdomain?: string; // e.g. "api"
  dkimTxt?: string; // full TXT value for mail._domainkey
  dmarcRua?: string; // postmaster@domain
  ttl?: number;
}

export function normalizeDomain(input: string): string {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
}

export function isValidDomain(domain: string): boolean {
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceDomainInValue(value: string, oldDomain: string, newDomain: string): string {
  if (!value || !oldDomain || !newDomain) return value;
  const re = new RegExp(escapeRegExp(oldDomain), 'gi');
  return value.replace(re, newDomain);
}

function txtChunks(value: string, max = 255): string[] {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += max) chunks.push(clean.slice(i, i + max));
  return chunks;
}

function formatTxt(value: string): string {
  const chunks = txtChunks(value, 255);
  if (chunks.length === 0) return '"v=DKIM1; k=rsa; p=REPLACE_WITH_DKIM_PUBLIC_KEY"';
  return chunks.map((c) => `"${c.replace(/"/g, '')}"`).join(' ');
}

function domainFromMaybeUrl(value: string): string {
  const v = String(value ?? '').trim();
  if (!v) return '';
  try {
    if (/^https?:\/\//i.test(v)) return normalizeDomain(new URL(v).hostname);
  } catch { /* ignore */ }
  return normalizeDomain(v);
}

export async function buildDomainMigrationPreview(input: DomainMigrationInput) {
  const newDomain = normalizeDomain(input.newDomain);
  if (!isValidDomain(newDomain)) throw badRequest('دامنه جدید معتبر نیست. نمونه: example.ir');

  const oldDomain = normalizeDomain(await getString('domain.primary'));
  const oldPublicUrl = (await getString('domain.public_url')).trim();
  const oldMailDomain = normalizeDomain(await getString('mail.domain'));
  const serverIp = String(input.serverIp || (await getString('domain.dns_target_ip')) || '').trim();
  const mailHost = String(input.mailHost || (await getString('mail.hostname')) || 'mail').trim() || 'mail';
  const ttl = Number.isFinite(Number(input.ttl)) && Number(input.ttl)! > 0 ? Number(input.ttl) : 3600;
  const includeWww = input.includeWww !== false;
  const includeApi = input.includeApiSubdomain === true;
  const apiSubdomainInput = String(input.apiSubdomain || 'api').trim().toLowerCase();

  const settingRows = await q<{ key: string; value: string | null }>('SELECT key, value FROM settings').catch(() => [] as any[]);
  const settingMap = new Map(settingRows.map((r) => [r.key, String(r.value ?? '')]));
  const settingChanges: Array<{ key: string; from: string; to: string; reason: string }> = [];
  const seen = new Set<string>();
  const maybeSet = (key: string, to: string, reason: string) => {
    if (seen.has(key)) return;
    const from = String(settingMap.get(key) ?? '');
    if (to !== from) {
      settingChanges.push({ key, from, to, reason });
      seen.add(key);
    }
  };

  const nextPublicUrl = `https://${newDomain}`;
  maybeSet('domain.primary', newDomain, 'دامنه اصلی');
  maybeSet('domain.public_url', nextPublicUrl, 'نشانی عمومی سامانه');
  if (oldMailDomain || oldDomain) maybeSet('mail.domain', newDomain, 'دامنه ایمیل سازمانی');

  // api subdomain
  const oldApi = String(settingMap.get('domain.api') ?? '').trim();
  if (includeApi) {
    const nextApi = apiSubdomainInput.includes('.') ? normalizeDomain(apiSubdomainInput) : `${normalizeDomain(apiSubdomainInput)}.${newDomain}`;
    if (nextApi) maybeSet('domain.api', nextApi, 'زیردامنه API');
  } else if (oldApi && oldDomain && oldApi.toLowerCase().includes(oldDomain.toLowerCase())) {
    maybeSet('domain.api', replaceDomainInValue(oldApi, oldDomain, newDomain), 'جایگزینی دامنه در زیردامنه API');
  }

  // explicit domain-bearing keys
  for (const key of ['email.from_address', 'office.email', 'seo.canonical_base', 'general.site_url', 'email.test_recipient']) {
    const from = String(settingMap.get(key) ?? '');
    if (!from) continue;
    if (oldDomain && from.toLowerCase().includes(oldDomain.toLowerCase())) {
      const to = replaceDomainInValue(from, oldDomain, newDomain);
      maybeSet(key, to, 'جایگزینی دامنه قدیم با دامنه جدید');
    } else if (key === 'seo.canonical_base' && from && domainFromMaybeUrl(from) && domainFromMaybeUrl(from) !== newDomain) {
      // only change if it clearly points to old domain/public url
      if (oldDomain && from.toLowerCase().includes(oldDomain.toLowerCase())) {
        maybeSet(key, replaceDomainInValue(from, oldDomain, newDomain), 'جایگزینی دامنه قدیم با دامنه جدید');
      }
    }
  }

  // Scan other string settings that contain old domain (report/apply safely)
  if (oldDomain) {
    for (const row of settingRows) {
      const key = row.key;
      const from = String(row.value ?? '');
      if (!from || seen.has(key)) continue;
      if (!from.toLowerCase().includes(oldDomain.toLowerCase())) continue;
      // avoid secrets being exposed in preview content beyond necessity; but settings table value is stored as-is.
      // We only include keys that are not secret? We don't know secret flag here; keep conservative by skipping common secret keys.
      if (/secret|password|token|private|apikey|api_key|service_account/.test(key)) continue;
      const to = replaceDomainInValue(from, oldDomain, newDomain);
      if (to !== from) settingChanges.push({ key, from, to, reason: 'دارای دامنه قدیم (بازنویسی خودکار پیشنهادی)' });
    }
  }

  // User email migration
  const oldEmailDomain = oldMailDomain || oldDomain;
  let userEmailMigrations: Array<{ id: string; fullName: string; from: string; to: string }> = [];
  let userEmailConflicts: Array<{ id: string; fullName: string; from: string; to: string; conflict: string }> = [];
  if (oldEmailDomain) {
    const users = await q<any>(`SELECT id, full_name, email, kind, status FROM users WHERE email IS NOT NULL AND LOWER(email) LIKE ?`, [`%@${oldEmailDomain.toLowerCase()}`]);
    for (const u of users) {
      const from = String(u.email || '').trim();
      const at = from.lastIndexOf('@');
      if (at < 1) continue;
      const local = from.slice(0, at);
      const domainPart = from.slice(at + 1).toLowerCase();
      if (domainPart !== oldEmailDomain.toLowerCase()) continue;
      const to = `${local}@${newDomain}`;
      const conflict = await one<any>('SELECT id, full_name, email FROM users WHERE LOWER(email)=LOWER(?) AND id<>? LIMIT 1', [to, u.id]);
      const item = { id: String(u.id), fullName: String(u.full_name || ''), from, to };
      if (conflict) {
        userEmailConflicts.push({ ...item, conflict: `ایمیل مقصد قبلاً برای کاربر دیگری ثبت شده است (${String(conflict.full_name || conflict.id)})` });
      } else {
        userEmailMigrations.push(item);
      }
    }
  }

  // Mailboxes (DB records). Real mail-server mailboxes are handled separately by server-side migration.
  const mailboxes = await q<any>('SELECT * FROM mailboxes ORDER BY created_at DESC').catch(() => [] as any[]);
  const mailboxPlan = mailboxes.map((m: any) => {
    const address = String(m.address || '');
    const addressLower = address.toLowerCase();
    const match = oldMailDomain && addressLower.endsWith(`@${oldMailDomain.toLowerCase()}`);
    const newAddress = match ? `${address.slice(0, -(`@${oldMailDomain}`).length)}@${newDomain}` : address;
    return { id: String(m.id), address, active: Number(m.active) === 1, newAddress, willChange: newAddress !== address, willDelete: !!match };
  });

  const zoneFile = buildZoneFile({
    domain: newDomain,
    serverIp: serverIp || '<SERVER_IP>',
    mailHost,
    ttl,
    aTtl: 1,
    includeWww,
    includeApi,
    apiSubdomain: apiSubdomainInput,
    dkimTxt: String(input.dkimTxt || ''),
    dmarcRua: String(input.dmarcRua || `postmaster@${newDomain}`).trim() || `postmaster@${newDomain}`,
  });

  const checklist = buildChecklist({ oldDomain, newDomain, serverIp, oldMailDomain, hasMailboxes: mailboxes.length > 0, conflicts: userEmailConflicts.length });

  return {
    oldDomain,
    newDomain,
    oldPublicUrl,
    oldMailDomain,
    newPublicUrl: nextPublicUrl,
    serverIp: serverIp || '',
    mailHost,
    settingChanges,
    userEmailMigrations,
    userEmailConflicts,
    mailboxCount: mailboxes.length,
    mailboxes: mailboxPlan,
    zoneFile,
    checklist,
    warnings: buildWarnings({ oldDomain, newDomain, oldMailDomain, mailboxCount: mailboxes.length, hasServerIp: Boolean(serverIp) }),
  };
}

function buildZoneFile(opts: {
  domain: string;
  serverIp: string;
  mailHost: string;
  ttl: number;
  aTtl: number;
  includeWww: boolean;
  includeApi: boolean;
  apiSubdomain: string;
  dkimTxt: string;
  dmarcRua: string;
}): string {
  const { domain, serverIp, mailHost, ttl, aTtl, includeWww, includeApi, apiSubdomain, dkimTxt, dmarcRua } = opts;
  const serial = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}01`;
  const dkimValue = dkimTxt && dkimTxt.trim()
    ? formatTxt(dkimTxt.trim())
    : '"v=DKIM1; h=sha256; k=rsa; p=REPLACE_WITH_DKIM_PUBLIC_KEY_FROM_pishkan-mail_dkim_command"';
  const dmarc = `"v=DMARC1; p=quarantine; rua=mailto:${dmarcRua}; adkim=s; aspf=s"`;
  const spf = `"v=spf1 mx a:${mailHost}.${domain} ~all"`;
  const lines: string[] = [];
  lines.push(`;;`);
  lines.push(`;; Domain:     ${domain}.`);
  lines.push(`;; Exported:   ${new Date().toISOString()}`);
  lines.push(`;; Purpose:    Pishkan domain migration DNS zone (BIND/Cloudflare-importable)`);
  lines.push(`;;`);
  lines.push(`;; This file contains DNS records for ${domain}.`);
  lines.push(`;; Import it in your DNS panel (e.g. Cloudflare: DNS -> Records -> Import and Export -> Import).`);
  lines.push(`;; Review/replace placeholders (SERVER_IP, DKIM public key) before import if needed.`);
  lines.push(`;;`);
  lines.push(`;; SOA Record`);
  lines.push(`${domain}.\t${aTtl}\tIN\tSOA\t${mailHost}.${domain}. hostmaster.${domain}. ${serial} 10800 3600 604800 3600`);
  lines.push(``);
  lines.push(`;; A Records`);
  lines.push(`${domain}.\t${aTtl}\tIN\tA\t${serverIp}`);
  if (includeWww) lines.push(`www.${domain}.\t${aTtl}\tIN\tA\t${serverIp}`);
  lines.push(`${mailHost}.${domain}.\t${aTtl}\tIN\tA\t${serverIp}`);
  if (includeApi && apiSubdomain) {
    const apiFqdn = apiSubdomain.includes('.') ? normalizeDomain(apiSubdomain) : `${normalizeDomain(apiSubdomain)}.${domain}`;
    if (apiFqdn && apiFqdn !== domain && apiFqdn !== `www.${domain}` && apiFqdn !== `${mailHost}.${domain}`) {
      lines.push(`${apiFqdn}.\t${aTtl}\tIN\tA\t${serverIp}`);
    }
  }
  lines.push(``);
  lines.push(`;; MX Records`);
  lines.push(`${domain}.\t${ttl}\tIN\tMX\t10 ${mailHost}.${domain}.`);
  lines.push(``);
  lines.push(`;; TXT Records (SPF / DKIM / DMARC)`);
  lines.push(`${domain}.\t${ttl}\tIN\tTXT\t${spf}`);
  lines.push(`${mailHost}._domainkey.${domain}.\t${ttl}\tIN\tTXT\t${dkimValue}`);
  lines.push(`_dmarc.${domain}.\t${ttl}\tIN\tTXT\t${dmarc}`);
  lines.push(``);
  lines.push(`;; Optional (uncomment / adjust if used)`);
  lines.push(`;; ${domain}.\t${ttl}\tIN\tCAA\t0 issue "letsencrypt.org"`);
  lines.push(`;; autodiscover.${domain}.\t${ttl}\tIN\tCNAME\t${mailHost}.${domain}.`);
  lines.push(`;; autoconfig.${domain}.\t${ttl}\tIN\tCNAME\t${mailHost}.${domain}.`);
  lines.push(`;; If using Cloudflare proxy for web, keep A records for ${domain}/www proxied and ${mailHost} DNS-only.`);
  lines.push('');
  return lines.join('\n');
}

function buildChecklist(opts: { oldDomain: string; newDomain: string; serverIp: string; oldMailDomain: string; hasMailboxes: boolean; conflicts: number }): string[] {
  const items: string[] = [];
  items.push(`در پنل پیشخوان دامنه جدید (${opts.newDomain}) را وارد کنید و پیش‌نمایش مهاجرت را بررسی کنید.`);
  if (!opts.serverIp) items.push('IP سرور را وارد کنید تا رکوردهای A در فایل zone درست ساخته شوند.');
  items.push(`فایل zone دامنه ${opts.newDomain} را دانلود کنید و در پنل DNS (Cloudflare: DNS -> Records -> Import and Export) ایمپورت کنید.`);
  items.push('بعد از نصب/فعال‌سازی ایمیل روی دامنه جدید، رکورد DKIM را با خروجی واقعی `pishkan-mail dkim` جایگزین کنید (این کلید برای دامنه جدید فرق می‌کند).');
  items.push('رکورد mail باید DNS-only باشد (بدون پروکسی Cloudflare). رکوردهای سایت/WWW طبق معماری شما می‌توانند proxied باشند.');
  items.push('گواهی SSL/TLS برای دامنه جدید صادر شود و Nginx/server_name برای دامنه جدید تنظیم/ری‌لود شود.');
  items.push('اگر ایمیل سازمانی فعال است: `pishkan-mail install --domain <new-domain>` (یا تنظیم mail.env) و سپس ساخت صندوق‌های جدید انجام شود.');
  if (opts.hasMailboxes) items.push('رکوردهای صندوق ایمیل دامنه قدیم در DB سامانه حذف می‌شوند (نام کاربری‌ها را بعداً روی دامنه جدید دستی بسازید). حذف صندوق واقعی سرور ایمیل هم در دستور مهاجرت ترمینال انجام می‌شود.');
  if (opts.conflicts > 0) items.push(`تعارض ایمیل کاربران: ${opts.conflicts} مورد. قبل از اعمال مهاجرت باید حل شوند.`);
  items.push('روی دامنه قدیم یک ریدایرکت 301 به دامنه جدید نگه دارید تا لینک‌ها/بوکمارک‌های قدیمی کار کنند.');
  items.push('پس از مهاجرت: ورود، ثبت درخواست، لینک ایمیل، ارسال/دریافت ایمیل واقعی، و پرداخت/وبهوک (در صورت استفاده) را تست کنید.');
  return items;
}

function buildWarnings(opts: { oldDomain: string; newDomain: string; oldMailDomain: string; mailboxCount: number; hasServerIp: boolean }): string[] {
  const warnings: string[] = [];
  warnings.push('این عملیات فقط داده‌های داخل سامانه (تنظیمات/ایمیل کاربران/رکورد صندوق‌ها در DB) را تغییر می‌دهد؛ DNS، Nginx، SSL، Cloudflare و سرویس واقعی ایمیل سرور را خودکار تغییر نمی‌دهد.');
  if (!opts.hasServerIp) warnings.push('IP سرور مشخص نشده؛ در فایل zone مقدار <SERVER_IP> قرار می‌گیرد و باید قبل از import اصلاح شود.');
  if (opts.oldMailDomain && opts.oldMailDomain !== opts.newDomain) warnings.push('DKIM دامنه جدید با دامنه قدیم یکی نیست. بعد از راه‌اندازی mail server روی دامنه جدید، DKIM جدید را در DNS قرار دهید (فایل zone اگر قبل از ساخت DKIM تولید شود placeholder خواهد داشت).');
  if (opts.mailboxCount > 0) warnings.push('رکوردهای صندوق‌های دامنه قدیم در DB سامانه حذف می‌شوند. در مهاجرت کامل ترمینال، صندوق‌های واقعی سرور ایمیل قدیم هم حذف می‌شوند (بدون انتقال داده). نام کاربری‌ها را بعداً روی دامنه جدید دستی بسازید.');
  if (opts.oldDomain) warnings.push('لینک‌های قدیمی (ایمیل‌های ارسال‌شده قبلی، پیامک‌ها، بوکمارک‌ها) تا وقتی ریدایرکت 301 روی دامنه قدیم فعال است کار می‌کنند.');
  return warnings;
}

export async function applyDomainMigration(input: DomainMigrationInput & { confirm?: string; rewriteUserEmails?: boolean; rewriteMailboxRecords?: boolean }) {
  const preview = await buildDomainMigrationPreview(input);
  if (input.confirm !== 'APPLY_DOMAIN_MIGRATION') {
    throw badRequest('برای اجرای مهاجرت، تایید صریح APPLY_DOMAIN_MIGRATION لازم است.');
  }
  if (preview.userEmailConflicts.length > 0) {
    throw badRequest('به دلیل تعارض ایمیل کاربران، ابتدا تعارض‌ها را حل کنید.');
  }
  if (!preview.oldDomain && !preview.oldMailDomain && preview.settingChanges.length === 0 && preview.userEmailMigrations.length === 0) {
    // still allow setting new domain
  }

  const now = nowIso();
  const appliedSettingKeys: string[] = [];

  for (const change of preview.settingChanges) {
    await run(`INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [change.key, change.to, now]);
    appliedSettingKeys.push(change.key);
  }

  let rewrittenUsers = 0;
  if (input.rewriteUserEmails !== false && preview.userEmailMigrations.length > 0) {
    for (const m of preview.userEmailMigrations) {
      const res = await run('UPDATE users SET email = ?, updated_at = ? WHERE id = ? AND LOWER(email)=LOWER(?)', [m.to, now, m.id, m.from]);
      // @ts-ignore - run return shape varies
      const changes = Number((res as any)?.changes ?? 0);
      if (changes > 0) rewrittenUsers += 1;
    }
  }

  let rewrittenMailboxes = 0;
  let deletedMailboxRecords = 0;
  if (input.rewriteMailboxRecords !== false && preview.oldMailDomain) {
    for (const m of preview.mailboxes) {
      if (!(m as any).willDelete) continue;
      // Delete old-domain mailbox DB records. Real server mailboxes are removed by
      // the server-side migration command; users will recreate mailboxes manually on the new domain.
      const res = await run('DELETE FROM mailboxes WHERE id = ?', [m.id]);
      // @ts-ignore
      const changes = Number((res as any)?.changes ?? 0);
      if (changes > 0) deletedMailboxRecords += 1;
    }
  }

  await run(
    'INSERT INTO audit_logs(id, actor_id, action, entity_type, entity_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      `aud_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      null,
      'settings.domain_migration_applied',
      'setting',
      'domain',
      JSON.stringify({ oldDomain: preview.oldDomain, newDomain: preview.newDomain, rewrittenUsers, rewrittenMailboxes, appliedSettingKeys }),
      now,
    ],
  ).catch(() => null);

  // invalidate settings cache
  try {
    const { invalidateSettingsCache } = await import('../settings/service.js');
    invalidateSettingsCache();
  } catch { /* ignore */ }

  return {
    ok: true,
    oldDomain: preview.oldDomain,
    newDomain: preview.newDomain,
    rewrittenUsers,
    rewrittenMailboxes,
    deletedMailboxRecords,
    appliedSettingKeys,
    warnings: preview.warnings,
  };
}
