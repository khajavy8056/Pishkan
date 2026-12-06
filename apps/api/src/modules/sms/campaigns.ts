import { one, q, run, nowIso, tx } from '../../db/index.js';
import { id, randomToken } from '../../lib/crypto.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import { isValidMobile, maskMobile, normalizeMobile, sendCampaignSms } from './provider.js';

type Campaign = {id:string;request_key:string;message:string;status:string;total:number;created_by:string;lock_token:string|null;lock_until:string|null};
type Actor = { id:string; name:string; ip?:string };

async function suppressedMobiles() {
  const optedOut = await q<{mobile:string}>("SELECT mobile FROM users WHERE kind='customer' AND sms_marketing_opt_out=1 AND mobile IS NOT NULL");
  return new Set(optedOut.filter((u)=>isValidMobile(u.mobile)).map((u)=>normalizeMobile(u.mobile)));
}
async function recipients() {
  const suppressed = await suppressedMobiles();
  const users = await q<{id:string;mobile:string}>("SELECT id,mobile FROM users WHERE kind='customer' AND status<>'suspended' AND sms_marketing_opt_out=0 AND mobile IS NOT NULL ORDER BY id");
  const seen = new Set<string>();
  return users.flatMap((u) => {
    if (!isValidMobile(u.mobile)) return [];
    const mobile = normalizeMobile(u.mobile);
    if (seen.has(mobile) || suppressed.has(mobile)) return [];
    seen.add(mobile);
    return [{id:u.id, mobile}];
  });
}
export async function previewCampaign() { return {count:(await recipients()).length}; }
export async function createCampaign(text:string, requestKey:string, actor:Actor) {
  const message = text.trim();
  if (!message || message.length > 500) throw badRequest('متن پیام باید بین ۱ تا ۵۰۰ نویسه باشد.');
  const existing = await one<Campaign>('SELECT * FROM sms_campaigns WHERE request_key=?',[requestKey]);
  if (existing) {
    if (existing.created_by !== actor.id || existing.message !== message) throw conflict('شناسه درخواست قبلاً استفاده شده است.');
    return campaignDetails(existing.id);
  }
  const list = await recipients();
  if (!list.length) throw badRequest('شماره مشتری معتبری برای ارسال وجود ندارد.');
  const campaignId = id('camp'), ts = nowIso();
  await tx(async () => {
    const inserted = await run("INSERT INTO sms_campaigns (id,request_key,message,created_by,status,total,created_at,updated_at) VALUES (?,?,?,?, 'draft',?,?,?) ON CONFLICT(request_key) DO NOTHING", [campaignId, requestKey, message, actor.id, list.length, ts, ts]);
    if (!inserted.changes) throw conflict('این درخواست قبلاً ثبت شده است؛ فهرست ارسال‌ها را بررسی کنید.');
    for (const recipient of list) await run("INSERT INTO sms_campaign_recipients (id,campaign_id,user_id,mobile,status,updated_at) VALUES (?,?,?,?,'pending',?)", [id('scr'),campaignId,recipient.id,recipient.mobile,ts]);
    await writeAudit({actorId:actor.id, actorName:actor.name, action:'sms.campaign_draft', entityType:'sms_campaign', entityId:campaignId, after:{total:list.length}, ip:actor.ip});
  });
  return campaignDetails(campaignId);
}
export async function campaignDetails(campaignId:string) {
  const campaign = await one<Campaign>('SELECT * FROM sms_campaigns WHERE id=?',[campaignId]);
  if (!campaign) throw notFound('ارسال گروهی یافت نشد.');
  const counts = await q<{status:string;c:number}>('SELECT status, COUNT(*) AS c FROM sms_campaign_recipients WHERE campaign_id=? GROUP BY status',[campaignId]);
  const byStatus:Record<string,number> = Object.fromEntries(counts.map((x)=>[x.status,Number(x.c)]));
  // Deleted customer accounts cascade their snapshot (including phone); retain
  // the aggregate count without retaining deleted customers' personal data.
  byStatus.deleted = Math.max(0, Number(campaign.total) - counts.reduce((n,x)=>n+Number(x.c),0));
  return {id:campaign.id, message:campaign.message, status:campaign.status, total:Number(campaign.total), createdAt:(campaign as any).created_at, updatedAt:(campaign as any).updated_at, pauseReason:(campaign as any).pause_reason, counts:byStatus};
}
/** Issue reports are limited to the super-admin route and never expose full numbers. */
export async function campaignIssues(campaignId:string, offset:number) {
  if (!await one('SELECT id FROM sms_campaigns WHERE id=?',[campaignId])) throw notFound('ارسال گروهی یافت نشد.');
  const safeOffset = Math.min(1_000_000, Math.max(0, Math.floor(Number(offset)) || 0));
  const rows = await q<{full_name:string;mobile:string;status:string;error:string|null}>("SELECT u.full_name,r.mobile,r.status,r.error FROM sms_campaign_recipients r JOIN users u ON u.id=r.user_id WHERE r.campaign_id=? AND r.status IN ('unknown','skipped') ORDER BY r.id LIMIT 20 OFFSET ?",[campaignId,safeOffset]);
  return rows.map((r)=>({name:r.full_name,mobile:maskMobile(r.mobile),status:r.status,error:r.error}));
}
export async function listCampaigns() {
  const rows = await q<{id:string}>('SELECT id FROM sms_campaigns ORDER BY created_at DESC LIMIT 30');
  return Promise.all(rows.map((r)=>campaignDetails(r.id)));
}
export async function setCampaignState(campaignId:string, action:'start'|'pause'|'resume'|'cancel', actor:Actor, count?:number) {
  const campaign = await one<Campaign>('SELECT * FROM sms_campaigns WHERE id=?',[campaignId]);
  if (!campaign) throw notFound('ارسال گروهی یافت نشد.');
  if (action === 'start' && count !== Number(campaign.total)) throw conflict('تعداد تأییدشده با فهرست این ارسال مطابقت ندارد.');
  const transitions = {start:['draft','running'], pause:['running','paused'], resume:['paused','running'], cancel:['draft','cancelled']} as const;
  let [from,to] = transitions[action];
  if (action === 'cancel' && campaign.status === 'paused') from = 'paused';
  if (action === 'cancel' && campaign.status === 'running') from = 'running';
  const result = await run('UPDATE sms_campaigns SET status=?, pause_reason=NULL, updated_at=? WHERE id=? AND status=?',[to,nowIso(),campaignId,from]);
  if (!result.changes) throw conflict('وضعیت ارسال تغییر کرده است؛ دوباره بررسی کنید.');
  await writeAudit({actorId:actor.id,actorName:actor.name,action:`sms.campaign_${action}`,entityType:'sms_campaign',entityId:campaignId,after:{total:campaign.total},ip:actor.ip});
  return campaignDetails(campaignId);
}

/** Claim a campaign across processes; interrupted attempts are never resent. */
export async function processCampaignTick() {
  const candidate = await one<{id:string}>("SELECT id FROM sms_campaigns WHERE status='running' AND (lock_until IS NULL OR lock_until<?) ORDER BY created_at LIMIT 1", [nowIso()]);
  if (!candidate) return;
  const token = randomToken(20), leaseUntil = new Date(Date.now()+60_000).toISOString();
  const claim = await run("UPDATE sms_campaigns SET lock_token=?,lock_until=? WHERE id=? AND status='running' AND (lock_until IS NULL OR lock_until<?)",[token,leaseUntil,candidate.id,nowIso()]);
  if (!claim.changes) return;
  try {
    const interrupted = await run("UPDATE sms_campaign_recipients SET status='unknown', error=?,updated_at=? WHERE campaign_id=? AND status='sending'",['وضعیت ارسال پس از قطع پردازش نامشخص است؛ تکرار خودکار انجام نشد.',nowIso(),candidate.id]);
    if (interrupted.changes) {
      await run("UPDATE sms_campaigns SET status='paused',pause_reason=?,updated_at=? WHERE id=? AND lock_token=? AND status='running'",['یک ارسال نیمه‌کاره بود؛ نتیجه نامشخص است و تکرار نشد.',nowIso(),candidate.id,token]);
      return;
    }
    const row = await one<{id:string;user_id:string;mobile:string;message:string}>("SELECT r.id,r.user_id,r.mobile,c.message FROM sms_campaign_recipients r JOIN sms_campaigns c ON c.id=r.campaign_id WHERE r.campaign_id=? AND r.status='pending' AND c.status='running' ORDER BY r.id LIMIT 1",[candidate.id]);
    if (!row) {
      await run("UPDATE sms_campaigns SET status='completed',updated_at=? WHERE id=? AND status='running' AND lock_token=?",[nowIso(),candidate.id,token]);
      return;
    }
    const user = await one<{mobile:string|null;status:string;kind:string;sms_marketing_opt_out:number}>('SELECT mobile,status,kind,sms_marketing_opt_out FROM users WHERE id=?',[row.user_id]);
    if (!user || user.kind !== 'customer' || user.status === 'suspended' || user.sms_marketing_opt_out || !user.mobile || normalizeMobile(user.mobile) !== row.mobile || (await suppressedMobiles()).has(row.mobile)) {
      await run("UPDATE sms_campaign_recipients SET status='skipped',error=?,updated_at=? WHERE id=? AND status='pending'",['شماره، وضعیت حساب یا تنظیم دریافت پیامک تغییر کرده است.',nowIso(),row.id]);
      return;
    }
    const marked = await run("UPDATE sms_campaign_recipients SET status='sending',updated_at=? WHERE id=? AND status='pending' AND EXISTS (SELECT 1 FROM sms_campaigns WHERE id=? AND status='running' AND lock_token=?)",[nowIso(),row.id,candidate.id,token]);
    if (!marked.changes) return;
    const result = await sendCampaignSms(row.mobile,row.message);
    const state = result.ok ? 'accepted' : result.notAttempted ? 'pending' : 'unknown';
    await run("UPDATE sms_campaign_recipients SET status=?,provider_message_id=?,error=?,updated_at=? WHERE id=? AND status='sending'",[state,result.messageId ?? null,result.error ?? null,nowIso(),row.id]);
    if (!result.ok) await run("UPDATE sms_campaigns SET status='paused',pause_reason=?,updated_at=? WHERE id=? AND lock_token=? AND status='running'",[result.error ?? 'وضعیت ارسال نامشخص است.',nowIso(),candidate.id,token]);
  } catch {
    // If a provider call or its logging threw, the durable 'sending' marker
    // remains. The next tick converts it to unknown and pauses, never retries.
  } finally {
    await run('UPDATE sms_campaigns SET lock_token=NULL,lock_until=NULL WHERE id=? AND lock_token=?',[candidate.id,token]);
  }
}
let timer:ReturnType<typeof setInterval>|null = null;
let busy = false;
export function startCampaignWorker() {
  if (timer) return;
  timer = setInterval(() => { if (busy) return; busy=true; void processCampaignTick().finally(()=>{busy=false;}).catch(()=>undefined); }, 2_000);
  timer.unref();
}
export function stopCampaignWorker() { if (timer) clearInterval(timer); timer=null; }
