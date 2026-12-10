import { one, q, run, nowIso, tx } from '../../db/index.js';
import { id } from '../../lib/crypto.js';
import { badRequest, conflict, notFound } from '../../http/errors.js';
import { writeAudit } from '../audit/service.js';
import type { ReportRange } from './service.js';

export function reportBounds(range: ReportRange) {
  const from = range.from ?? '1970-01-01';
  const to = range.to ?? '2999-12-31';
  for (const value of [from, to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) throw badRequest('تاریخ گزارش معتبر نیست.');
  }
  if (from > to) throw badRequest('تاریخ شروع نمی‌تواند بعد از تاریخ پایان باشد.');
  return { from, to, end: `${to}T23:59:59.999Z` };
}

// Current confirmed status, grouped by payment creation date in UTC, consistent
// with financeSummary. Refunds change the historical snapshot, not a cash-flow
// statement as of the selected date. Wallet top-ups are excluded to avoid
// double counting when the wallet is later spent on an invoice.
const joins = `FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id
 LEFT JOIN requests r ON r.id=COALESCE(p.request_id,i.request_id)
 LEFT JOIN services s ON s.id=COALESCE(i.service_id,r.service_id)
 LEFT JOIN service_categories c ON c.id=s.category_id`;
const where = `p.status='confirmed' AND p.purpose <> 'wallet_topup' AND p.created_at >= ? AND p.created_at <= ?`;
// Pre-aggregate each payment's split shares before joining: a payment can have
// several recipients and must never multiply its customer receipt.
const compensationJoin = `LEFT JOIN (SELECT payment_id,SUM(amount) AS amount FROM compensation_entries WHERE payment_id IS NOT NULL AND kind IN ('commission','reversal') GROUP BY payment_id) comp ON comp.payment_id=p.id`;
const amounts = `COUNT(p.id) AS payment_count,
 COALESCE(SUM(p.amount),0) AS collected,
 COALESCE(SUM(CASE WHEN i.purpose='external_cost' THEN p.amount ELSE 0 END),0) AS external,
 COALESCE(SUM(CASE WHEN COALESCE(i.purpose,'service')='service' THEN p.amount ELSE 0 END),0) AS service,
 COALESCE(SUM(CASE WHEN COALESCE(i.purpose,'service')='service' AND i.total>0 THEN ROUND(1.0*p.amount*i.tax/i.total) ELSE 0 END),0) AS tax,
 COALESCE(SUM(CASE WHEN COALESCE(i.purpose,'service')='service' THEN COALESCE(comp.amount,0) ELSE 0 END),0) AS commission`;
const map = (r: any) => ({ id: r.id ?? null, title: r.title ?? 'نامشخص / سایر', count: Number(r.payment_count), collected: Number(r.collected), external: Number(r.external), service: Number(r.service), tax: Number(r.tax), fee: Number(r.service) - Number(r.tax), commission: Number(r.commission), contribution: Number(r.service) - Number(r.tax) - Number(r.commission) });

export async function accountingAnalytics(range: ReportRange) {
  const { from, to, end } = reportBounds(range);
  const args = [from, end];
  const [totals, services, categories, daily, monthly, hourly, organization, funding] = await Promise.all([
    one<any>(`SELECT ${amounts} ${joins} ${compensationJoin} WHERE ${where}`, args),
    q<any>(`SELECT * FROM (SELECT s.id AS id, s.title AS title, ${amounts} ${joins} ${compensationJoin} WHERE ${where} GROUP BY s.id,s.title) grouped ORDER BY (service-tax-commission) DESC,id LIMIT 200`, args),
    q<any>(`SELECT * FROM (SELECT c.id AS id, c.title AS title, ${amounts} ${joins} ${compensationJoin} WHERE ${where} GROUP BY c.id,c.title) grouped ORDER BY (service-tax-commission) DESC,id LIMIT 200`, args),
    q<any>(`SELECT substr(p.created_at,1,10) AS title, ${amounts} ${joins} ${compensationJoin} WHERE ${where} GROUP BY substr(p.created_at,1,10) ORDER BY title DESC LIMIT 366`, args),
    q<any>(`SELECT substr(p.created_at,1,7) AS title, ${amounts} ${joins} ${compensationJoin} WHERE ${where} GROUP BY substr(p.created_at,1,7) ORDER BY title DESC LIMIT 120`, args),
    q<any>(`SELECT substr(p.created_at,12,2) AS title, ${amounts} ${joins} ${compensationJoin} WHERE ${where} GROUP BY substr(p.created_at,12,2) ORDER BY title`, args),
    one<any>('SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS count FROM organization_disbursements WHERE paid_on>=? AND paid_on<=?', [from, to]),
    one<any>(`SELECT COALESCE(SUM(CASE WHEN purpose='wallet_topup' THEN amount ELSE 0 END),0) AS topups,
      COALESCE(SUM(CASE WHEN purpose <> 'wallet_topup' AND method='wallet' THEN amount ELSE 0 END),0) AS wallet_spend,
      COALESCE(SUM(CASE WHEN purpose <> 'wallet_topup' AND method<>'wallet' THEN amount ELSE 0 END),0) AS direct_receipts
      FROM payments WHERE status='confirmed' AND created_at>=? AND created_at<=?`, args),
  ]);
  return {
    range: { from, to }, totals: map(totals ?? {}),
    byService: services.map(map), byCategory: categories.map(map), daily: daily.map(map), monthly: monthly.map(map), hourlyUtc: hourly.map(map),
    organization: { recordedPaid: Number(organization?.total ?? 0), entries: Number(organization?.count ?? 0) },
    funding: { walletTopups: Number(funding?.topups ?? 0), walletSpend: Number(funding?.wallet_spend ?? 0), directReceipts: Number(funding?.direct_receipts ?? 0) },
    limits: { services: 200, categories: 200, days: 366, months: 120 },
  };
}

export async function reportReceipts(range: ReportRange, page: number, pageSize: number) {
  const { from, end } = reportBounds(range);
  const args = [from, end];
  const total = await one<any>(`SELECT COUNT(*) AS c ${joins} WHERE ${where}`, args);
  const rows = await q<any>(`SELECT p.id,p.created_at,p.amount,p.method,p.reference,p.provider_reference,
    i.number AS invoice_number,i.purpose,u.full_name AS customer_name,r.tracking_code,s.title AS service_title
    ${joins} JOIN users u ON u.id=p.customer_id WHERE ${where} ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?`, [...args,pageSize,(page-1)*pageSize]);
  return { total: Number(total?.c ?? 0), items: rows.map((r:any)=>({ id:r.id, date:r.created_at, amount:Number(r.amount), method:r.method, reference:r.provider_reference || r.reference || null, invoiceNumber:r.invoice_number, purpose:r.purpose ?? 'service', customer:r.customer_name, trackingCode:r.tracking_code, service:r.service_title })) };
}

export async function staffCompensationReport(range: ReportRange) {
  const { from, end } = reportBounds(range);
  const rows = await q<any>(`SELECT u.id,u.full_name,c.kind,c.commission_percent,c.monthly_amount,
     COALESCE(SUM(CASE WHEN ce.kind='commission' THEN ce.amount ELSE 0 END),0) AS commission,
     COALESCE(SUM(CASE WHEN ce.kind='salary' THEN ce.amount ELSE 0 END),0) AS salary,
     COALESCE(SUM(CASE WHEN ce.kind IN ('reversal','adjustment') THEN ce.amount ELSE 0 END),0) AS adjustments,
     COALESCE(SUM(CASE WHEN ce.kind='settlement' THEN -ce.amount ELSE 0 END),0) AS paid
    FROM users u LEFT JOIN compensation_entries ce ON ce.user_id=u.id AND ce.created_at>=? AND ce.created_at<=?
    LEFT JOIN compensation_contracts c ON c.id=(SELECT cc.id FROM compensation_contracts cc WHERE cc.user_id=u.id AND cc.is_active=1 AND cc.starts_on<=? AND (cc.ends_on IS NULL OR cc.ends_on>=?) ORDER BY cc.starts_on DESC,cc.id DESC LIMIT 1)
    WHERE u.kind IN ('staff','admin') AND (c.id IS NOT NULL OR ce.id IS NOT NULL)
    GROUP BY u.id,u.full_name,c.kind,c.commission_percent,c.monthly_amount ORDER BY u.full_name`, [from,end,new Date().toISOString().slice(0,10),new Date().toISOString().slice(0,10)]);
  return rows.map((r:any)=>({id:r.id,name:r.full_name,kind:r.kind,percent:r.commission_percent === null ? null : Number(r.commission_percent),monthlyAmount:r.monthly_amount === null ? null : Number(r.monthly_amount),commission:Number(r.commission),salary:Number(r.salary),adjustments:Number(r.adjustments),paid:Number(r.paid)}));
}

export async function listOrganizationDisbursements(range: ReportRange, page: number, pageSize: number) {
  const { from, to } = reportBounds(range);
  const count = await one<any>('SELECT COUNT(*) AS c FROM organization_disbursements WHERE paid_on>=? AND paid_on<=?', [from,to]);
  const rows = await q<any>(`SELECT d.*,i.number AS invoice_number,u.full_name AS actor_name,
   (SELECT COUNT(*) FROM organization_disbursements reversal WHERE reversal.reversal_of=d.id) AS reversed
   FROM organization_disbursements d JOIN invoices i ON i.id=d.invoice_id JOIN users u ON u.id=d.created_by
   WHERE d.paid_on>=? AND d.paid_on<=? ORDER BY d.paid_on DESC,d.created_at DESC,d.id DESC LIMIT ? OFFSET ?`, [from,to,pageSize,(page-1)*pageSize]);
  return { total:Number(count?.c ?? 0),items:rows.map((r:any)=>({id:r.id,invoiceId:r.invoice_id,invoiceNumber:r.invoice_number,amount:Number(r.amount),date:r.paid_on,recipient:r.recipient,method:r.method,reference:r.reference,note:r.note,reversalOf:r.reversal_of,reversed:Number(r.reversed)>0,actor:r.actor_name,createdAt:r.created_at})) };
}

async function recordOrganizationLedger(entryId:string, invoiceId:string, amount:number, date:string, method:string, reversal:boolean) {
  const timestamp=`${date}T12:00:00.000Z`;
  for (const [account,direction] of [['external:liability',reversal?'credit':'debit'],[`cash:${method}`,reversal?'debit':'credit']]) {
    await run(`INSERT INTO ledger_entries (id,entry_date,account,direction,amount,ref_type,ref_id,description,created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id('led'),timestamp,account,direction,amount,'organization_disbursement',entryId,`${reversal?'اصلاح':'ثبت'} پرداخت سازمان بابت فاکتور ${invoiceId}`,nowIso()]);
  }
}

type Actor = { id:string; name:string; ip?:string };
export async function recordOrganizationDisbursement(input:{operationKey:string;invoiceId:string;amount:number;date:string;recipient:string;method:string;reference:string;note?:string}, actor:Actor) {
  reportBounds({from:input.date,to:input.date});
  return tx(async()=>{
    await run('UPDATE invoices SET updated_at=updated_at WHERE id=?',[input.invoiceId]);
    const invoice = await one<any>('SELECT id,purpose,status FROM invoices WHERE id=?',[input.invoiceId]);
    if (!invoice) throw notFound('فاکتور یافت نشد.');
    if (invoice.purpose!=='external_cost' || ['draft','void'].includes(invoice.status)) throw badRequest('پرداخت سازمان فقط برای فاکتور صادرشده هزینه سازمانی ثبت می‌شود.');
    const entryId=id('orgpay');
    const inserted=await run(`INSERT INTO organization_disbursements (id,operation_key,invoice_id,amount,paid_on,recipient,method,reference,note,created_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(operation_key) DO NOTHING`,[entryId,input.operationKey,input.invoiceId,input.amount,input.date,input.recipient,input.method,input.reference,input.note ?? null,actor.id,nowIso()]);
    if (!inserted.changes) {
      const existing=await one<any>('SELECT * FROM organization_disbursements WHERE operation_key=?',[input.operationKey]);
      if (!existing || existing.created_by!==actor.id || existing.invoice_id!==input.invoiceId || Number(existing.amount)!==input.amount || existing.paid_on!==input.date || existing.recipient!==input.recipient || existing.method!==input.method || existing.reference!==input.reference || (existing.note ?? '')!==(input.note ?? '')) throw conflict('شناسه ثبت قبلاً برای عملیات دیگری استفاده شده است.');
      return { id:existing.id,duplicate:true };
    }
    const claim=await run('INSERT INTO organization_disbursement_claims(invoice_id,method,reference,disbursement_id) VALUES(?,?,?,?) ON CONFLICT(invoice_id,method,reference) DO NOTHING',[input.invoiceId,input.method,input.reference,entryId]);
    if (!claim.changes) throw conflict('این مرجع پرداخت قبلاً برای همین فاکتور و روش ثبت شده است؛ ابتدا سوابق را بررسی کنید.');
    await recordOrganizationLedger(entryId,input.invoiceId,input.amount,input.date,input.method,false);
    await writeAudit({actorId:actor.id,actorName:actor.name,action:'accounting.organization_disbursement',entityType:'organization_disbursement',entityId:entryId,after:{...input},ip:actor.ip});
    return {id:entryId,duplicate:false};
  });
}

export async function reverseOrganizationDisbursement(entryId:string, reason:string, actor:Actor) {
  return tx(async()=>{
    const original=await one<any>('SELECT * FROM organization_disbursements WHERE id=?',[entryId]);
    if (!original) throw notFound('پرداخت یافت نشد.');
    if (original.reversal_of || Number(original.amount)<=0) throw badRequest('تنها ثبت اصلی قابل برگشت است.');
    const reversalId=id('orgpay'); const now=nowIso();
    const inserted=await run(`INSERT INTO organization_disbursements (id,operation_key,invoice_id,amount,paid_on,recipient,method,reference,note,reversal_of,created_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,[reversalId,`reverse:${entryId}`,original.invoice_id,-Number(original.amount),now.slice(0,10),original.recipient,original.method,original.reference,reason,entryId,actor.id,now]);
    if (!inserted.changes) throw conflict('این ثبت قبلاً اصلاح شده است.');
    await run('DELETE FROM organization_disbursement_claims WHERE disbursement_id=?',[entryId]);
    await recordOrganizationLedger(reversalId,original.invoice_id,Number(original.amount),now.slice(0,10),original.method,true);
    await writeAudit({actorId:actor.id,actorName:actor.name,action:'accounting.organization_disbursement_reverse',entityType:'organization_disbursement',entityId:entryId,after:{reversalId,reason},ip:actor.ip});
    return {id:reversalId};
  });
}
