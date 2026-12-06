/** Restricted mail operations over a socket-activated root helper.
 * The API remains unprivileged and never gets Docker or general sudo access.
 */
import net from 'node:net';
import { q, one, run, nowIso } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { getString } from '../settings/service.js';
import { badRequest, conflict, notFound, unavailable } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';

export interface MailCliResult { code: number; stdout: string; stderr: string; }
export type MailCli = (args: string[]) => Promise<MailCliResult>;

/** Fixed local socket, strict command mapping, bounded reply and deadline. */
export const realMailCli: MailCli = async (args) => {
  const action = args[0];
  if (!['status', 'list', 'add', 'passwd', 'enable', 'disable', 'del'].includes(action)) return {code:1,stdout:'',stderr:'invalid request'};
  const request = action === 'status' || action === 'list' ? {action}
    : action === 'add' || action === 'passwd' ? {action,address:args[1],password:args[2]}
    : {action,address:args[1]};
  return new Promise((resolve) => {
    const socket = net.createConnection('/run/pishkan-mail-helper.sock');
    let data = '', settled = false;
    const finish = (result:MailCliResult) => { if (settled) return; settled=true; socket.destroy(); resolve(result); };
    socket.setTimeout(100_000, () => finish({code:1,stdout:'',stderr:'helper unavailable'}));
    socket.on('error', () => finish({code:1,stdout:'',stderr:'helper unavailable'}));
    socket.on('connect', () => socket.write(JSON.stringify(request)+'\n'));
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 1_000_000) return finish({code:1,stdout:'',stderr:'helper unavailable'});
      if (!data.includes('\n')) return;
      try {
        const result = JSON.parse(data.slice(0,data.indexOf('\n')));
        if (result.ok !== true) return finish({code:1,stdout:'',stderr:String(result.error ?? 'operation_failed')});
        finish({code:0,stdout:JSON.stringify(action === 'status' ? result.status : action === 'list' ? result.mailboxes : {}),stderr:''});
      } catch { finish({code:1,stdout:'',stderr:'helper unavailable'}); }
    });
    socket.on('end', () => finish({code:1,stdout:'',stderr:'helper unavailable'}));
  });
};

let cli: MailCli = realMailCli;
/** Test seam: swap the CLI adapter for a fake. */
export function setMailCli(fn: MailCli): void { cli = fn; }
export function resetMailCli(): void { cli = realMailCli; }

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._-]{0,29}[a-z0-9])?$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export interface MailboxRow {
  id: string; address: string; local_part: string; domain: string;
  display_name: string | null; active: number; created_by: string | null;
  created_at: string; updated_at: string;
}

export async function mailDomain(): Promise<string> {
  return (await getString('mail.domain')).trim().toLowerCase();
}

function cliFailure(res: MailCliResult, fallback: string): never {
  if (['helper unavailable','status_unavailable','not_configured'].includes(res.stderr)) {
    throw unavailable('اتصال امن مدیریت صندوق‌ها در دسترس نیست. وضعیت سرویس و تنظیمات سرور را بررسی کنید؛ این پیام به‌معنای نصب نبودن ایمیل نیست.');
  }
  throw badRequest(fallback);
}

export interface MailServerStatus {
  installed: boolean | null; running: boolean | null; domain: string; hostname: string; detail?: string;
}

export async function mailServerStatus(): Promise<MailServerStatus> {
  const domain = await mailDomain();
  const res = await cli(['status', '--json']);
  if (res.code !== 0) return { installed: null, running: null, domain, hostname: 'mail', detail: 'اتصال به سرویس مدیریت صندوق‌ها برقرار نیست؛ نصب بودن سرور ایمیل مشخص نیست.' };
  try {
    const parsed = JSON.parse(res.stdout);
    if (typeof parsed.installed !== 'boolean' || typeof parsed.running !== 'boolean') throw new Error('invalid status');
    return {installed:parsed.installed, running:parsed.running, domain:String(parsed.domain || domain), hostname:String(parsed.hostname || 'mail')};
  } catch {
    return { installed: null, running: null, domain, hostname:'mail', detail:'پاسخ سرویس مدیریت صندوق‌ها معتبر نیست.' };
  }
}

/** Read actual server accounts, including those created from the root CLI.
 * Database entries add metadata; stale rows never masquerade as live mailboxes. */
export async function listBoxboxes(): Promise<MailboxRow[]> {
  const res = await cli(['list', '--json']);
  if (res.code !== 0) return cliFailure(res, 'خواندن فهرست صندوق‌ها ناموفق بود.');
  let live: unknown;
  try { live = JSON.parse(res.stdout); } catch { throw unavailable('پاسخ فهرست صندوق‌ها معتبر نیست.'); }
  if (!Array.isArray(live)) throw unavailable('پاسخ فهرست صندوق‌ها معتبر نیست.');
  const rows = await q<MailboxRow>('SELECT * FROM mailboxes ORDER BY created_at DESC');
  const byAddress = new Map(rows.map((row)=>[row.address, row]));
  return live.flatMap((entry:unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const {address,active} = entry as {address?:unknown;active?:unknown};
    if (typeof address !== 'string' || typeof active !== 'boolean' || !address.includes('@')) return [];
    const [local_part, domain] = address.split('@');
    return [{...(byAddress.get(address) ?? {id:`external:${address}`,address,local_part,domain,display_name:null,created_by:null,created_at:'',updated_at:''}),active:active ? 1 : 0}];
  });
}

export interface CreateMailboxInput {
  localPart: string; password: string; displayName?: string;
  actorId?: string | null; actorName?: string | null; ip?: string;
}

export async function createMailbox(input: CreateMailboxInput): Promise<MailboxRow> {
  const domain = await mailDomain();
  if (!domain || !DOMAIN.test(domain)) {
    throw badRequest('دامنهٔ ایمیل سازمانی تنظیم نشده است. ابتدا در تنظیمات ایمیل، «دامنهٔ ایمیل سازمانی» را وارد کنید.');
  }
  const localPart = input.localPart.trim().toLowerCase();
  if (!LOCAL_PART.test(localPart)) {
    throw badRequest('نام صندوق نامعتبر است. فقط حروف کوچک انگلیسی، رقم، نقطه، خط تیره و زیرخط (۲ تا ۳۱ نویسه) مجاز است.');
  }
  if (!input.password || input.password.length < 8) {
    throw badRequest('رمز صندوق باید حداقل ۸ نویسه باشد.');
  }
  const address = `${localPart}@${domain}`;
  const existing = (await listBoxboxes()).find((box) => box.address === address);
  if (existing) throw conflict(`صندوق ${address} قبلاً ساخته شده است.`);

  const res = await cli(['add', address, input.password]);
  if (res.code !== 0) cliFailure(res, `ساخت صندوق ${address} ناموفق بود.`);

  const now = nowIso();
  const row: MailboxRow = {
    id: id('mbx'), address, local_part: localPart, domain,
    display_name: input.displayName?.trim() || null, active: 1,
    created_by: input.actorId ?? null, created_at: now, updated_at: now,
  };
  await run(
    `INSERT INTO mailboxes (id, address, local_part, domain, display_name, active, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(address) DO UPDATE SET display_name=excluded.display_name, active=1, updated_at=excluded.updated_at`,
    [row.id, row.address, row.local_part, row.domain, row.display_name, row.active, row.created_by, row.created_at, row.updated_at],
  );
  const saved = (await one<MailboxRow>('SELECT * FROM mailboxes WHERE address=?', [address]))!;
  await writeAudit({
    actorId: input.actorId, actorName: input.actorName, action: 'mailbox.create',
    entityType: 'mailbox', entityId: saved.id, after: { address, displayName: row.display_name }, ip: input.ip,
  });
  return saved;
}

export async function setMailboxPassword(address: string, password: string, actor?: { id?: string | null; name?: string | null; ip?: string }): Promise<void> {
  if (!password || password.length < 8) throw badRequest('رمز صندوق باید حداقل ۸ نویسه باشد.');
  const row = (await listBoxboxes()).find((box) => box.address === address.toLowerCase());
  if (!row) throw notFound('این صندوق یافت نشد.');
  if (!row.active) throw badRequest('برای تغییر رمز، ابتدا صندوق را فعال کنید.');
  const res = await cli(['passwd', row.address, password]);
  if (res.code !== 0) cliFailure(res, 'تغییر رمز صندوق ناموفق بود.');
  await run('UPDATE mailboxes SET updated_at = ? WHERE address = ?', [nowIso(), row.address]);
  await writeAudit({ actorId: actor?.id, actorName: actor?.name, action: 'mailbox.password', entityType: 'mailbox', entityId: row.id, ip: actor?.ip });
}

export async function setMailboxActive(address: string, active: boolean, actor?: { id?: string | null; name?: string | null; ip?: string }): Promise<MailboxRow> {
  const row = (await listBoxboxes()).find((box) => box.address === address.toLowerCase());
  if (!row) throw notFound('این صندوق یافت نشد.');
  const res = await cli([active ? 'enable' : 'disable', row.address]);
  if (res.code !== 0) cliFailure(res, 'تغییر وضعیت صندوق ناموفق بود.');
  await run('UPDATE mailboxes SET active = ?, updated_at = ? WHERE address = ?', [active ? 1 : 0, nowIso(), row.address]);
  await writeAudit({ actorId: actor?.id, actorName: actor?.name, action: active ? 'mailbox.enable' : 'mailbox.disable', entityType: 'mailbox', entityId: row.id, ip: actor?.ip });
  return { ...row, active: active ? 1 : 0 };
}

export async function deleteMailbox(address: string, actor?: { id?: string | null; name?: string | null; ip?: string }): Promise<void> {
  const row = (await listBoxboxes()).find((box) => box.address === address.toLowerCase());
  if (!row) throw notFound('این صندوق یافت نشد.');
  if (!row.active) throw badRequest('برای حذف، ابتدا صندوق را فعال کنید.');
  const res = await cli(['del', row.address]);
  if (res.code !== 0) cliFailure(res, 'حذف صندوق ناموفق بود.');
  await run('DELETE FROM mailboxes WHERE address = ?', [row.address]);
  await writeAudit({ actorId: actor?.id, actorName: actor?.name, action: 'mailbox.delete', entityType: 'mailbox', entityId: row.id, before: { address: row.address }, ip: actor?.ip });
}

export interface GmailConnectionInfo {
  domain: string; incoming: { host: string; port: number; security: string };
  outgoing: { host: string; port: number; security: string }; username: string;
}

export async function gmailConnectionInfo(): Promise<GmailConnectionInfo> {
  const status = await mailServerStatus();
  const host = `${status.hostname || 'mail'}.${status.domain || await mailDomain()}`;
  return {
    domain: status.domain || await mailDomain(),
    incoming: { host, port: 993, security: 'SSL/TLS' },
    outgoing: { host, port: 465, security: 'SSL/TLS' },
    username: 'نشانی کامل صندوق (مثلاً admin@دامنه)',
  };
}
