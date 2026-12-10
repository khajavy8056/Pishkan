import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
const operationKey = () => randomBytes(24).toString('hex');
import { adminSession, app, createStaff, customerSession } from './helpers.js';
import { createInvoice, createPayment, refundPayment } from '../src/modules/accounting/service.js';
import { one, run } from '../src/db/index.js';

describe('financial analytics and recorded organization payments', () => {
  it('separates fee, tax and external funds, records and reverses disbursements safely', async () => {
    const server=await app(); const admin=await adminSession(); const customer=await customerSession();
    const customerId=(await request(server).get('/api/auth/me').set('Cookie',customer.cookie)).body.data.id;
    const actor={id:'system',name:'test'};
    const serviceId=(await one<any>('SELECT id FROM services WHERE category_id IS NOT NULL LIMIT 1'))!.id;
    const svc=await createInvoice({customerId,serviceId,title:'حق الزحمه',subtotal:100000,taxPercent:10},actor);
    const ext=await createInvoice({customerId,serviceId,title:'هزینه سازمان',subtotal:80000,purpose:'external_cost'},actor);
    const servicePayment=await createPayment({customerId,invoiceId:svc!.id,amount:55000,method:'online',status:'confirmed',reference:'service-ref'},actor);
    const externalPayment=await createPayment({customerId,invoiceId:ext!.id,amount:80000,method:'online',status:'confirmed',reference:'external-ref'},actor);
    const date=new Date().toISOString().slice(0,10);
    const timestamp=new Date().toISOString();
    await run("INSERT INTO payments(id,customer_id,amount,method,status,purpose,created_at,updated_at) VALUES(?, ?, 40000, 'online', 'confirmed', 'wallet_topup', ?, ?)",['wallet_analytics',customerId,timestamp,timestamp]);
    const get=()=>request(server).get('/api/accounting/reports/analytics').query({from:date,to:date}).set('Cookie',admin.cookie);
    let result=await get().expect(200);
    expect(result.body.data.totals).toMatchObject({collected:135000,service:55000,tax:5000,fee:50000,external:80000});
    expect(result.body.data.funding).toMatchObject({walletTopups:40000,walletSpend:0,directReceipts:135000});
    expect(result.body.data.byService.find((r:any)=>r.id===serviceId)).toMatchObject({collected:135000,fee:50000,external:80000});
    const receipts=await request(server).get('/api/accounting/reports/receipts').query({from:date,to:date,pageSize:1}).set('Cookie',admin.cookie).expect(200);
    expect(receipts.body.meta.total).toBe(2); expect(receipts.body.data).toHaveLength(1);
    expect((await request(server).get('/api/accounting/reports/analytics').query({from:'2026-02-30'}).set('Cookie',admin.cookie)).status).toBe(400);

    const body={operationKey:operationKey(),invoiceId:ext!.id,amount:30000,date,recipient:'سازمان آزمون',method:'transfer',reference:'BANK-1'};
    await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send({...body,invoiceId:svc!.id}).expect(400);
    const created=await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send(body).expect(201);
    const retry=await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send(body).expect(201);
    expect(retry.body.data).toMatchObject({id:created.body.data.id,duplicate:true});
    await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send({...body,amount:30001}).expect(409);
    await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send({...body,operationKey:operationKey()}).expect(409);
    result=await get().expect(200); expect(result.body.data.organization.recordedPaid).toBe(30000);
    expect(result.body.data.totals.fee).toBe(50000);
    const ledgerBefore=await request(server).get('/api/accounting/reports/transactions').query({from:date,to:date,pageSize:200}).set('Cookie',admin.cookie).expect(200);
    expect(ledgerBefore.body.data.filter((r:any)=>r.refType==='organization_disbursement' && r.refId===created.body.data.id).map((r:any)=>[r.account,r.direction,r.amount]).sort()).toEqual([['cash:transfer','credit',30000],['external:liability','debit',30000]]);
    const summary=await request(server).get('/api/accounting/reports/summary').query({from:date,to:date}).set('Cookie',admin.cookie).expect(200);
    expect(summary.body.data.summary).toMatchObject({revenue:55000,feeReceived:50000,taxReceived:5000,operatingProfit:50000});
    expect(summary.body.data.monthly).toHaveLength(1);
    const adminId=(await request(server).get('/api/auth/me').set('Cookie',admin.cookie).expect(200)).body.data.id;
    for (const [key,amount] of [['split1',2000],['split2',3000]] as const) {
      await run(`INSERT INTO compensation_entries(id,operation_key,user_id,kind,amount,payment_id,created_by,created_at) VALUES(?,?,?,'commission',?,?,?,?)`,[key,key,adminId,amount,servicePayment.id,'system',new Date().toISOString()]);
    }
    const split=(await get().expect(200)).body.data;
    expect(split.totals).toMatchObject({count:2,collected:135000,fee:50000,commission:5000,contribution:45000});
    expect(split.byService.find((r:any)=>r.id===serviceId)).toMatchObject({count:2,collected:135000,commission:5000,contribution:45000});
    await request(server).post(`/api/accounting/organization-disbursements/${created.body.data.id}/reverse`).set('Cookie',admin.cookie).send({reason:'اصلاح ثبت اشتباه'}).expect(200);
    await request(server).post(`/api/accounting/organization-disbursements/${created.body.data.id}/reverse`).set('Cookie',admin.cookie).send({reason:'اصلاح ثبت اشتباه'}).expect(409);
    result=await get().expect(200); expect(result.body.data.organization.recordedPaid).toBe(0);
    const entries=await request(server).get('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).expect(200);
    const receiptCsv=await request(server).get('/api/accounting/reports/export').query({type:'receipts',from:date,to:date}).set('Cookie',admin.cookie).expect(200);
    expect(receiptCsv.text).toContain('external-ref'); expect(receiptCsv.text).not.toContain('wallet_analytics');
    const organizationCsv=await request(server).get('/api/accounting/reports/export').query({type:'organization',from:date,to:date}).set('Cookie',admin.cookie).expect(200);
    expect(organizationCsv.text).toContain('BANK-1');
    expect(entries.body.data).toHaveLength(2); expect(entries.body.data.find((r:any)=>r.id===created.body.data.id).reversed).toBe(true);
    const concurrent=await Promise.all([1,2].map(()=>request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send({...body,operationKey:operationKey()})));
    expect(concurrent.map(r=>r.status).sort()).toEqual([201,409]);
    const replacement=concurrent.find(r=>r.status===201)!;
    await request(server).post(`/api/accounting/organization-disbursements/${replacement.body.data.id}/reverse`).set('Cookie',admin.cookie).send({reason:'اصلاح مجدد'}).expect(200);
    const large=await request(server).post('/api/accounting/organization-disbursements').set('Cookie',admin.cookie).send({...body,operationKey:operationKey(),reference:'LARGE-REF',amount:3_000_000_000}).expect(201);
    expect((await get().expect(200)).body.data.organization.recordedPaid).toBe(3_000_000_000);
    await request(server).post(`/api/accounting/organization-disbursements/${large.body.data.id}/reverse`).set('Cookie',admin.cookie).send({reason:'اصلاح عدد آزمایشی'}).expect(200);
    await refundPayment(externalPayment.id,'اصلاح آزمایش',actor);
    result=await get().expect(200); expect(result.body.data.totals).toMatchObject({collected:55000,fee:50000,external:0});
    const expert=await createStaff('technical_lead',{username:'analytics_tech',password:'Expert#12345',fullName:'فنی آزمون'});
    await request(server).get('/api/accounting/reports/analytics').set('Cookie',expert.cookie).expect(403);
    await request(server).post('/api/accounting/organization-disbursements').set('Cookie',expert.cookie).send({...body,operationKey:operationKey()}).expect(403);
    await request(server).get('/api/accounting/reports/staff-compensation').set('Cookie',expert.cookie).expect(403);
    await run('UPDATE payments SET created_at=? WHERE id=?',['2024-01-01T00:00:00.000Z',externalPayment.id]);
  });

  it('reports fixed and percentage entries with separate payroll permissions and period', async()=>{
    const server=await app();
    const employee=await createStaff('service_expert',{username:'financial_staff',password:'Expert#12345',fullName:'کارمند درصدی'});
    const accountant=await createStaff('accountant',{username:'restricted_finance',password:'Accountant#12345',fullName:'حسابدار محدود'});
    await createStaff('service_expert',{username:'financial_fixed',password:'Expert#12345',fullName:'کارمند ثابت'});
    const staffId=(await one<any>("SELECT id FROM users WHERE username='financial_staff'"))!.id;
    const fixedId=(await one<any>("SELECT id FROM users WHERE username='financial_fixed'"))!.id;
    const date=new Date().toISOString().slice(0,10), now=new Date().toISOString();
    await run("INSERT INTO compensation_contracts(id,user_id,kind,monthly_amount,commission_percent,starts_on,created_by,created_at) VALUES(?,?,'commission',0,18,?,'system',?)",['analytics_contract',staffId,'2020-01-01',now]);
    for(const [key,kind,amount] of [['a','commission',10000],['b','salary',20000],['c','settlement',-5000],['d','adjustment',2000]] as const) {
      await run('INSERT INTO compensation_entries(id,operation_key,user_id,kind,amount,created_by,created_at) VALUES(?,?,?,?,?,?,?)',[`analytics_${key}`,`analytics_${key}`,staffId,kind,amount,'system',now]);
    }
    await run("INSERT INTO compensation_contracts(id,user_id,kind,monthly_amount,commission_percent,starts_on,created_by,created_at) VALUES(?,?,'monthly',3000000,0,?,'system',?)",['analytics_fixed_contract',fixedId,'2020-01-01',now]);
    await run("INSERT INTO compensation_entries(id,operation_key,user_id,kind,amount,created_by,created_at) VALUES(?,?,?,'salary',2500000,'system',?)",['fixed_salary','fixed_salary',fixedId,now]);
    const admin=await adminSession();
    const report=await request(server).get('/api/accounting/reports/staff-compensation').query({from:date,to:date}).set('Cookie',admin.cookie).expect(200);
    expect(report.body.data.find((r:any)=>r.id===staffId)).toMatchObject({kind:'commission',percent:18,commission:10000,salary:20000,adjustments:2000,paid:5000});
    expect(report.body.data.find((r:any)=>r.id===fixedId)).toMatchObject({kind:'monthly',monthlyAmount:3000000,salary:2500000,commission:0});
    const outside=await request(server).get('/api/accounting/reports/staff-compensation').query({from:'2020-01-01',to:'2020-01-01'}).set('Cookie',admin.cookie).expect(200);
    expect(outside.body.data.find((r:any)=>r.id===staffId)).toMatchObject({commission:0,salary:0,paid:0});
    await run("UPDATE roles SET permissions=? WHERE code='accountant'",[JSON.stringify(['reports.view'])]);
    await request(server).get('/api/accounting/reports/analytics').set('Cookie',accountant.cookie).expect(200);
    await request(server).get('/api/accounting/reports/staff-compensation').set('Cookie',accountant.cookie).expect(403);
    await request(server).get('/api/accounting/reports/staff-compensation').set('Cookie',employee.cookie).expect(403);
  });
});
