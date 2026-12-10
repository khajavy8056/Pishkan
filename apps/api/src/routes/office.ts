import { Router } from 'express';
import { z } from 'zod';
import { asyncRoute, requireAuth } from '../http/middleware.js';
import { badRequest, conflict, forbidden, notFound } from '../http/errors.js';
import { created, ok } from '../http/respond.js';
import { param } from '../http/params.js';
import { id } from '../lib/crypto.js';
import { nowIso, one, q, run, tx } from '../db/index.js';
import { notifyUser } from '../modules/notifications/service.js';
import { hasPermission } from '../lib/permissions.js';
import { officeScope } from '../lib/scope.js';
import { writeAudit } from '../modules/audit/service.js';

export const officeRouter = Router();
officeRouter.use(requireAuth, (req, _res, next) => {
  if (req.auth!.user.kind === 'customer') return next(forbidden());
  next();
});

type Auth = { user: { id: string; fullName: string; kind: string; roleCode: string | null } };
const management = (role: string | null) => role === 'super_admin' || role === 'manager';
function destinations(role: string | null): string[] {
  return management(role) ? ['technical_lead', 'accountant', 'super_admin', 'manager'] : ['super_admin', 'manager'];
}
async function targetFor(auth: Auth, targetId: string) {
  const target = await one<any>(`SELECT u.id,u.full_name,u.kind,r.code AS role_code FROM users u
    JOIN roles r ON r.id=u.role_id WHERE u.id=? AND u.kind IN ('staff','admin') AND u.status='active'`, [targetId]);
  if (!target || target.id === auth.user.id || !destinations(auth.user.roleCode).includes(target.role_code)) {
    throw badRequest('مقصد انتخابی برای ارجاع مجاز یا فعال نیست.');
  }
  return target;
}
async function memberTicket(ticketId: string, userId: string) {
  const ticket = await one<any>(`SELECT t.*,u.full_name AS assignee_name FROM office_tickets t
    JOIN office_ticket_members m ON m.ticket_id=t.id AND m.user_id=?
    JOIN users u ON u.id=t.assigned_to WHERE t.id=?`, [userId, ticketId]);
  if (!ticket) throw notFound('تیکت یافت نشد.');
  return ticket;
}
async function alertUser(userId: string, ticketId: string) {
  const user = await one<any>('SELECT kind FROM users WHERE id=? AND status=?', [userId, 'active']);
  if (!user) return;
  await notifyUser(userId, { title: 'به‌روزرسانی تیکت داخلی', body: 'یک تیکت در کارتابل داخلی شما به‌روزرسانی شد.',
    // No SMS: internal ticket notifications must not create an unreviewed paid
    // out-of-band message or disclose a confidential workflow by phone.
    sms: undefined,
    link: `${user.kind === 'admin' ? '/admin/automation' : '/staff/automation'}?tab=tickets&ticket=${encodeURIComponent(ticketId)}` }).catch(() => undefined);
}
const note = z.string().trim().min(1).max(4000);

officeRouter.get('/destinations', asyncRoute(async (req, res) => {
  const roles = destinations(req.auth!.user.roleCode);
  const rows = await q<any>(`SELECT u.id,u.full_name,r.code AS role_code,r.name AS role_name FROM users u JOIN roles r ON r.id=u.role_id
    WHERE u.kind IN ('staff','admin') AND u.status='active' AND u.id<>? AND r.code IN (${roles.map(() => '?').join(',')}) ORDER BY r.name,u.full_name`, [req.auth!.user.id, ...roles]);
  ok(res, rows.map((r) => ({ id:r.id, name:r.full_name, roleCode:r.role_code, roleName:r.role_name })));
}));

officeRouter.get('/tickets', asyncRoute(async (req, res) => {
  const page = Math.max(1, Math.min(100000, Math.floor(Number(req.query.page) || 1)));
  const pageSize = 25;
  const uid=req.auth!.user.id;
  const totals=await one<any>(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN t.status='open' AND t.assigned_to=? THEN 1 ELSE 0 END),0) AS mine
    FROM office_tickets t JOIN office_ticket_members m ON m.ticket_id=t.id WHERE m.user_id=?`, [uid,uid]);
  const rows = await q<any>(`SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,t.created_by,t.assigned_to,
      u.full_name AS assignee_name FROM office_tickets t
    JOIN office_ticket_members m ON m.ticket_id=t.id AND m.user_id=? JOIN users u ON u.id=t.assigned_to
    ORDER BY CASE WHEN t.status='open' AND t.assigned_to=? THEN 0 ELSE 1 END,t.updated_at DESC,t.id DESC LIMIT ? OFFSET ?`, [uid,uid,pageSize,(page-1)*pageSize]);
  ok(res, rows.map((r) => ({id:r.id,subject:r.subject,status:r.status,createdAt:r.created_at,updatedAt:r.updated_at,createdBy:r.created_by,assignedTo:r.assigned_to,assigneeName:r.assignee_name})), {total:Number(totals?.total ?? 0),pendingMine:Number(totals?.mine ?? 0),page,pageSize});
}));

officeRouter.post('/tickets', asyncRoute(async (req, res) => {
  const body = z.object({subject:z.string().trim().min(2).max(160), body:note, targetId:z.string().min(1).max(120), requestId:z.string().min(1).max(120).optional()}).strict().parse(req.body);
  const target = await targetFor(req.auth!, body.targetId);
  if (body.requestId) {
    const item=await one<any>('SELECT assigned_to FROM requests WHERE id=?',[body.requestId]);
    if (!item || !hasPermission(req.auth!.permissions,'requests.view') || (!officeScope(req.auth!) && item.assigned_to!==req.auth!.user.id)) throw notFound('پرونده یافت نشد.');
    if (target.role_code !== 'technical_lead') throw badRequest('ارجاع فنی پرونده فقط برای مسئول فنی است.');
  }
  const ticketId=id('otk'), ts=nowIso(), user=req.auth!.user;
  await tx(async () => {
    await run("INSERT INTO office_tickets(id,subject,created_by,assigned_to,request_id,status,created_at,updated_at) VALUES(?,?,?,?,?,'open',?,?)", [ticketId,body.subject,user.id,target.id,body.requestId ?? null,ts,ts]);
    for (const member of [user.id,target.id]) await run('INSERT INTO office_ticket_members(ticket_id,user_id) VALUES(?,?)', [ticketId,member]);
    await run("INSERT INTO office_ticket_events(id,ticket_id,actor_id,kind,sequence,body,created_at) VALUES(?,?,?,'message',0,?,?)", [id('ote'),ticketId,user.id,body.body,ts]);
    await writeAudit({actorId:user.id,actorName:user.fullName,action:'office_ticket.create',entityType:'office_ticket',entityId:ticketId,after:{targetId:target.id}});
  });
  await alertUser(target.id,ticketId);
  created(res,{id:ticketId});
}));

officeRouter.get('/tickets/:id', asyncRoute(async (req,res) => {
  const ticket=await memberTicket(param(req,'id'),req.auth!.user.id);
  const events=await q<any>(`SELECT e.*,u.full_name AS actor_name,v.full_name AS target_name FROM office_ticket_events e
    JOIN users u ON u.id=e.actor_id LEFT JOIN users v ON v.id=e.target_id WHERE e.ticket_id=? ORDER BY e.sequence`, [ticket.id]);
  const related=ticket.request_id ? await one<any>(`SELECT r.tracking_code,r.status,s.title AS service_title FROM requests r JOIN services s ON s.id=r.service_id WHERE r.id=?`,[ticket.request_id]) : null;
  ok(res,{id:ticket.id,subject:ticket.subject,status:ticket.status,createdBy:ticket.created_by,assignedTo:ticket.assigned_to,assigneeName:ticket.assignee_name,caseSummary:related ? {trackingCode:related.tracking_code,status:related.status,serviceTitle:related.service_title} : null,
    events:events.map((e)=>({id:e.id,kind:e.kind,body:e.body,actorName:e.actor_name,targetName:e.target_name,createdAt:e.created_at}))});
}));

officeRouter.post('/tickets/:id/actions', asyncRoute(async (req,res) => {
  const body=z.object({kind:z.enum(['message','forward','approved','returned','closed','reopened']),body:note,targetId:z.string().min(1).max(120).optional()}).strict().parse(req.body);
  const user=req.auth!.user, ticketId=param(req,'id');
  let notifyIds:string[]=[];
  await tx(async () => {
    // Row lock serializes simultaneous decisions and forwarding on PostgreSQL;
    // SQLite transactions serialize writers.
    await run('UPDATE office_tickets SET updated_at=updated_at WHERE id=?', [ticketId]);
    const ticket=await memberTicket(ticketId,user.id);
    if (body.kind === 'reopened') {
      if (ticket.status !== 'closed' || (ticket.created_by !== user.id && ticket.assigned_to !== user.id)) throw conflict('بازگشایی این تیکت مجاز نیست.');
    } else if (ticket.status !== 'open') throw conflict('تیکت بسته است.');
    if (body.kind !== 'message' && body.kind !== 'reopened' && ticket.assigned_to !== user.id) throw forbidden('این اقدام فقط توسط مسئول فعلی تیکت مجاز است.');
    if ((body.kind === 'approved' || body.kind === 'returned') && !management(user.roleCode)) throw forbidden('ثبت تصمیم فقط برای مدیریت مجاز است.');
    let target:any=null;
    if (body.kind === 'forward') {
      if (!body.targetId) throw badRequest('گیرنده ارجاع را انتخاب کنید.');
      target=await targetFor(req.auth!,body.targetId);
      await run('INSERT INTO office_ticket_members(ticket_id,user_id) VALUES(?,?) ON CONFLICT(ticket_id,user_id) DO NOTHING',[ticketId,target.id]);
    } else if (body.targetId) throw badRequest('گیرنده فقط برای ارجاع قابل انتخاب است.');
    const ts=nowIso();
    await run('UPDATE office_tickets SET assigned_to=?,status=?,updated_at=?,revision=revision+1 WHERE id=?', [target?.id ?? ticket.assigned_to,body.kind==='closed'?'closed':body.kind==='reopened'?'open':ticket.status,ts,ticketId]);
    await run('INSERT INTO office_ticket_events(id,ticket_id,actor_id,kind,sequence,body,target_id,created_at) VALUES(?,?,?,?,?,?,?,?)',[id('ote'),ticketId,user.id,body.kind,Number(ticket.revision)+1,body.body,target?.id ?? null,ts]);
    await writeAudit({actorId:user.id,actorName:user.fullName,action:`office_ticket.${body.kind}`,entityType:'office_ticket',entityId:ticketId,after:{targetId:target?.id ?? null}});
    const members=await q<any>('SELECT user_id FROM office_ticket_members WHERE ticket_id=? AND user_id<>?', [ticketId,user.id]);
    notifyIds=members.map((m)=>m.user_id);
  });
  await Promise.all(notifyIds.map((uid)=>alertUser(uid,ticketId)));
  ok(res,{message:'عملیات ثبت شد.'});
}));

officeRouter.get('/announcements', asyncRoute(async (_req,res) => {
  const rows=await q<any>('SELECT a.*,u.full_name AS author_name FROM office_announcements a JOIN users u ON u.id=a.author_id ORDER BY a.created_at DESC,a.id DESC LIMIT 50');
  ok(res,rows.map((r)=>({id:r.id,title:r.title,body:r.body,source:r.source,authorName:r.author_name,createdAt:r.created_at})));
}));
officeRouter.post('/announcements', asyncRoute(async (req,res) => {
  const user=req.auth!.user;
  if (!management(user.roleCode) && user.roleCode !== 'technical_lead') throw forbidden();
  const body=z.object({title:z.string().trim().min(2).max(160),body:note}).strict().parse(req.body);
  const announcementId=id('oan'), source=management(user.roleCode)?'management':'technical';
  await tx(async()=>{
    await run('INSERT INTO office_announcements(id,author_id,source,title,body,created_at) VALUES(?,?,?,?,?,?)',[announcementId,user.id,source,body.title,body.body,nowIso()]);
    await writeAudit({actorId:user.id,actorName:user.fullName,action:'office_announcement.create',entityType:'office_announcement',entityId:announcementId,after:{source}});
  });
  created(res,{id:announcementId});
}));
