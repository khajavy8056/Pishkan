import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, createStaff, customerSession, resetDb } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { createSession } from '../src/modules/auth/service.js';
import { env } from '../src/env.js';

let server: Awaited<ReturnType<typeof app>>;
let admin:any, tech:any, accountant:any, employee:any, other:any, customer:any;
let techId:string, accountantId:string, employeeId:string, adminId:string;
let ticketId:string;
beforeAll(async()=>{
  server=await app(); admin=await adminSession(); customer=await customerSession();
  tech=await createStaff('technical_lead',{username:'office_tech',password:'Expert#12345',fullName:'مسئول فنی آزمون'});
  accountant=await createStaff('accountant',{username:'office_acc',password:'Expert#12345',fullName:'حسابدار آزمون'});
  employee=await createStaff('operator',{username:'office_operator',password:'Expert#12345',fullName:'کارمند آزمون'});
  other=await createStaff('operator',{username:'office_other',password:'Expert#12345',fullName:'کارمند دیگر آزمون'});
  const getId=async(username:string)=>(await one<any>('SELECT id FROM users WHERE username=?',[username]))!.id;
  techId=await getId('office_tech'); accountantId=await getId('office_acc'); employeeId=await getId('office_operator');
  adminId=(await request(server).get('/api/auth/me').set('Cookie',admin.cookie)).body.data.id;
});
afterAll(async()=>{await resetDb()});
describe('private office communications and technical role',()=>{
  it('caps technical privileges even after wildcard role modification',async()=>{
    await run("UPDATE roles SET permissions=? WHERE code='technical_lead'",[JSON.stringify('*')]);
    await request(server).get('/api/accounting/reports/summary').set('Cookie',tech.cookie).expect(403);
    await request(server).get('/api/monitoring/overview').set('Cookie',tech.cookie).expect(403);
    await request(server).get('/api/payroll/me/summary').set('Cookie',tech.cookie).expect(403);
    await request(server).post('/api/requests/not-a-case/external-invoices').set('Cookie',tech.cookie).send({title:'هزینه سازمان',amount:2000}).expect(403);
    await request(server).get('/api/settings/admin').set('Cookie',tech.cookie).expect(403);
    const diagnostics=await request(server).get('/api/settings/technical/diagnostics').set('Cookie',tech.cookie).expect(200);
    expect(diagnostics.body.data.database.ok).toBe(true);
    expect(diagnostics.body.data).not.toHaveProperty('finance');
    expect(diagnostics.body.data.logs.every((row:any)=>!('details' in row) && !('message' in row) && !('actorId' in row))).toBe(true);
    await request(server).post('/api/staff/meta/roles').set('Cookie',tech.cookie).send({code:'evil',name:'evil',permissions:['*']}).expect(403);
    await request(server).patch(`/api/staff/${techId}`).set('Cookie',tech.cookie).send({roleCode:'accountant'}).expect(403);
    const view=await request(server).get('/api/settings/technical').set('Cookie',tech.cookie).expect(200);
    expect(view.body.data.settings.some((s:any)=>s.key.startsWith('accounting.'))).toBe(false);
    await request(server).put('/api/settings/technical').set('Cookie',tech.cookie).send({values:{'accounting.allow_refund':true}}).expect(403);
    await request(server).put('/api/settings/technical').set('Cookie',tech.cookie).send({values:{'services.max_active_cases_per_staff':21}}).expect(200);
  });
  it('publishes authenticated notices with server-selected origin',async()=>{
    await request(server).post('/api/office/announcements').set('Cookie',tech.cookie).send({title:'اطلاع فنی',body:'آزمون فنی'}).expect(201);
    await request(server).post('/api/office/announcements').set('Cookie',admin.cookie).send({title:'اطلاع مدیریت',body:'آزمون مدیریت'}).expect(201);
    await request(server).post('/api/office/announcements').set('Cookie',employee.cookie).send({title:'غیر مجاز',body:'آزمون'}).expect(403);
    await request(server).get('/api/office/announcements').set('Cookie',customer.cookie).expect(403);
    const list=await request(server).get('/api/office/announcements').set('Cookie',employee.cookie).expect(200);
    expect(list.body.data.map((a:any)=>a.source)).toEqual(expect.arrayContaining(['technical','management']));
  });
  it('routes a private employee expense ticket through management and accounting without payment',async()=>{
    await request(server).post('/api/office/tickets').set('Cookie',employee.cookie).send({subject:'هزینه دفتر',body:'خرید کاغذ',targetId:accountantId}).expect(400);
    const before=await one<any>('SELECT COUNT(*) AS c FROM payments');
    const created=await request(server).post('/api/office/tickets').set('Cookie',employee.cookie).send({subject:'هزینه دفتر',body:'خرید کاغذ',targetId:adminId}).expect(201);
    ticketId=created.body.data.id;
    const notification=await one<any>("SELECT link,body FROM notifications WHERE user_id=? AND title=? ORDER BY created_at DESC LIMIT 1",[adminId,'به‌روزرسانی تیکت داخلی']);
    expect(notification.link).toBe(`/admin/automation?tab=tickets&ticket=${ticketId}`);
    expect(notification.body).not.toContain('خرید کاغذ');
    await request(server).get(`/api/office/tickets/${ticketId}`).set('Cookie',other.cookie).expect(404);
    await request(server).get(`/api/office/tickets/${ticketId}`).set('Cookie',accountant.cookie).expect(404);
    await request(server).get(`/api/office/tickets/${ticketId}`).set('Cookie',customer.cookie).expect(403);
    await request(server).post(`/api/office/tickets/${ticketId}/actions`).set('Cookie',employee.cookie).send({kind:'approved',body:'تأیید'}).expect(403);
    await request(server).post(`/api/office/tickets/${ticketId}/actions`).set('Cookie',admin.cookie).send({kind:'approved',body:'خرید تأیید شد'}).expect(200);
    await request(server).post(`/api/office/tickets/${ticketId}/actions`).set('Cookie',admin.cookie).send({kind:'forward',body:'ارجاع برای پیگیری',targetId:accountantId}).expect(200);
    const detail=await request(server).get(`/api/office/tickets/${ticketId}`).set('Cookie',accountant.cookie).expect(200);
    expect(detail.body.data.events.map((e:any)=>e.kind)).toEqual(expect.arrayContaining(['message','approved','forward']));
    await request(server).post(`/api/office/tickets/${ticketId}/actions`).set('Cookie',admin.cookie).send({kind:'forward',body:'دوباره',targetId:techId}).expect(403);
    await request(server).post(`/api/office/tickets/${ticketId}/actions`).set('Cookie',accountant.cookie).send({kind:'message',body:'در دست بررسی'}).expect(200);
    await request(server).get(`/api/office/tickets/${ticketId}`).set('Cookie',employee.cookie).expect(200);
    expect(Number((await one<any>('SELECT COUNT(*) AS c FROM payments'))!.c)).toBe(Number(before!.c));
  });
  it('allows a scoped case referral without granting access to the whole case',async()=>{
    const service=await request(server).post('/api/catalog/services').set('Cookie',admin.cookie).send({title:'ارجاع فنی آزمایشی',slug:'office-technical-case',baseFee:1000,paymentMethods:['online'],form:[],documents:[],workflow:[]}).expect(201);
    const item=await request(server).post('/api/requests').set('Cookie',customer.cookie).send({serviceId:service.body.data.id,formData:{},paymentMethod:'online'}).expect(201);
    const caseId=item.body.data.id;
    await request(server).patch(`/api/requests/${caseId}/assign`).set('Cookie',admin.cookie).send({staffId:employeeId}).expect(200);
    const referral=await request(server).post('/api/office/tickets').set('Cookie',admin.cookie).send({subject:'بررسی فنی',body:'خطای اتصال',targetId:techId,requestId:caseId}).expect(201);
    const view=await request(server).get(`/api/office/tickets/${referral.body.data.id}`).set('Cookie',tech.cookie).expect(200);
    expect(view.body.data.caseSummary.trackingCode).toBe(item.body.data.trackingCode);
    expect(view.body.data.caseSummary).not.toHaveProperty('customerId');
    await request(server).get(`/api/requests/${caseId}`).set('Cookie',tech.cookie).expect(403);
    await request(server).post('/api/office/tickets').set('Cookie',other.cookie).send({subject:'ارجاع غیرمجاز',body:'متن',targetId:adminId,requestId:caseId}).expect(404);
    // Actual case assignment is separate from ticket referral. Operational data
    // remains accessible, while structured financial values stay server-side.
    await request(server).patch(`/api/requests/${caseId}/assign`).set('Cookie',admin.cookie).send({staffId:techId}).expect(200);
    const detail=(await request(server).get(`/api/requests/${caseId}`).set('Cookie',tech.cookie).expect(200)).body.data;
    expect(detail.trackingCode).toBe(item.body.data.trackingCode);
    for (const field of ['fee','total','discount','paymentMethod','paymentStatus','earnings','externalCosts']) expect(detail).not.toHaveProperty(field);
    expect(detail.invoices).toEqual([]);
    expect(detail.snapshot.service).not.toHaveProperty('baseFee');
    expect(detail.events.every((e:any)=>!['invoice','payment','discount','refund'].includes(e.type) && Object.keys(e.metadata).length===0)).toBe(true);
    const list=(await request(server).get('/api/requests').set('Cookie',tech.cookie).expect(200)).body.data;
    expect(list.find((x:any)=>x.id===caseId)).not.toHaveProperty('total');
    const stats=(await request(server).get('/api/requests/stats').set('Cookie',tech.cookie).expect(200)).body.data;
    expect(stats).not.toHaveProperty('outstandingAmount');
    const dash=(await request(server).get('/api/dashboard/summary').set('Cookie',tech.cookie).expect(200)).body.data;
    expect(dash.stats).not.toHaveProperty('outstandingAmount');
    const customerDetail=(await request(server).get(`/api/customers/${detail.customerId}`).set('Cookie',tech.cookie).expect(200)).body.data;
    expect(customerDetail.stats).not.toHaveProperty('outstandingAmount');
    expect(customerDetail.requests.find((x:any)=>x.id===caseId)).not.toHaveProperty('total');
    const updated=(await request(server).post(`/api/requests/${caseId}/notes`).set('Cookie',tech.cookie).send({message:'پیگیری فنی'}).expect(200)).body.data;
    expect(updated).not.toHaveProperty('total');
  });
  it('allows management to route to technical and technical to management',async()=>{
    const created=await request(server).post('/api/office/tickets').set('Cookie',admin.cookie).send({subject:'درخواست فنی',body:'بررسی مورد',targetId:techId}).expect(201);
    const id=created.body.data.id;
    const notice=await one<any>("SELECT link FROM notifications WHERE user_id=? AND link=?",[techId,`/staff/automation?tab=tickets&ticket=${id}`]);
    expect(notice?.link).toBe(`/staff/automation?tab=tickets&ticket=${id}`);
    await request(server).post(`/api/office/tickets/${id}/actions`).set('Cookie',tech.cookie).send({kind:'forward',body:'پاسخ به مدیریت',targetId:adminId}).expect(200);
    await request(server).post('/api/office/tickets').set('Cookie',tech.cookie).send({subject:'مورد فنی',body:'درخواست تصمیم',targetId:adminId}).expect(201);
  });
  it('serializes competing forwards and preserves event order',async()=>{
    const created=await request(server).post('/api/office/tickets').set('Cookie',employee.cookie).send({subject:'ارجاع هم‌زمان',body:'پیام آغاز',targetId:adminId}).expect(201);
    const id=created.body.data.id;
    const results=await Promise.all([techId,accountantId].map(targetId=>request(server).post(`/api/office/tickets/${id}/actions`).set('Cookie',admin.cookie).send({kind:'forward',body:'ارجاع',targetId})));
    expect(results.map(r=>r.status).sort()).toEqual([200,403]);
    const view=await request(server).get(`/api/office/tickets/${id}`).set('Cookie',admin.cookie).expect(200);
    expect(view.body.data.events.map((e:any)=>e.kind)).toEqual(['message','forward']);
  });
  it('paginates member tickets and counts every open assignment, not just the page',async()=>{
    const baseline=(await request(server).get('/api/office/tickets').set('Cookie',employee.cookie).expect(200)).body.meta;
    const ts=new Date().toISOString();
    for(let i=0;i<30;i++) {
      const id=`pagination_ticket_${i}`;
      await run("INSERT INTO office_tickets(id,subject,created_by,assigned_to,status,created_at,updated_at) VALUES(?,?,?,?,'open',?,?)",[id,`صفحه ${i}`,adminId,employeeId,ts,ts]);
      await run('INSERT INTO office_ticket_members(ticket_id,user_id) VALUES(?,?)',[id,employeeId]);
    }
    const first=(await request(server).get('/api/office/tickets?page=1').set('Cookie',employee.cookie).expect(200)).body;
    const second=(await request(server).get('/api/office/tickets?page=2').set('Cookie',employee.cookie).expect(200)).body;
    expect(first.meta.total).toBe(baseline.total+30);
    expect(first.meta.pendingMine).toBe(baseline.pendingMine+30);
    expect(first.data).toHaveLength(25);
    expect(second.data.length).toBeGreaterThanOrEqual(5);
    expect(new Set([...first.data,...second.data].map((t:any)=>t.id)).size).toBe(first.data.length+second.data.length);
  });
  it('serves 50 distinct simulated customer sessions concurrently without exposing staff communications',async()=>{
    const sessions:string[]=[];
    for (let i=0;i<50;i++) {
      const uid=`load_customer_${i}`, ts=new Date().toISOString();
      await run("INSERT INTO users(id,kind,full_name,status,created_at,updated_at) VALUES(?,'customer',?,'active',?,?)",[uid,`مشتری ${i}`,ts,ts]);
      const session=await createSession(uid,{ip:'127.0.0.1',userAgent:'simulated-load-test'});
      sessions.push(`${env.sessionCookie}=${session.token}`);
    }
    const results=await Promise.all(sessions.map(cookie=>request(server).get('/api/dashboard/summary').set('Cookie',cookie)));
    expect(results).toHaveLength(50);
    expect(results.every(r=>r.status===200 && r.body.data.kind==='customer')).toBe(true);
    expect(results.every(r=>!('officeTickets' in r.body.data))).toBe(true);
  },30000);
  it('reserves role changes for super admin and keeps account kind in sync',async()=>{
    const manager=await createStaff('manager',{username:'office_manager',password:'Expert#12345',fullName:'مدیر آزمون'});
    admin=await adminSession(); // createStaff opens another admin session; respect session limits.
    await request(server).patch(`/api/staff/${employeeId}`).set('Cookie',manager.cookie).send({roleCode:'accountant'}).expect(403);
    await request(server).post('/api/staff').set('Cookie',manager.cookie).send({fullName:'فرد تازه',mobile:'09129998877',username:'new_office_user',password:'Expert#12345',roleCode:'accountant'}).expect(403);
    await request(server).patch(`/api/staff/${employeeId}`).set('Cookie',admin.cookie).send({roleCode:'manager'}).expect(200);
    expect((await one<any>('SELECT kind FROM users WHERE id=?',[employeeId]))?.kind).toBe('admin');
    await request(server).get('/api/auth/me').set('Cookie',employee.cookie).expect(401);
    await request(server).patch(`/api/staff/${employeeId}`).set('Cookie',admin.cookie).send({roleCode:'technical_lead'}).expect(200);
    expect((await one<any>('SELECT kind FROM users WHERE id=?',[employeeId]))?.kind).toBe('staff');
  });
});
