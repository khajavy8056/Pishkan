import { describe, expect, it } from 'vitest';
import { app, adminSession } from './helpers.js';
import request from 'supertest';
import { updateSettings } from '../src/modules/settings/service.js';
import { notifyUser } from '../src/modules/notifications/service.js';
import { claimEscalation, escalationCandidates, markDelivered } from '../src/modules/notifications/delivery.js';
import { run, one } from '../src/db/index.js';

describe('event based SMS fallback', () => {
  it('selects events independently of severity and does not claim delivered notifications', async () => {
    const server = await app();
    const admin = await adminSession();
    const me = await request(server).get('/api/auth/me').set('Cookie', admin.cookie).expect(200);
    const actor = { id: me.body.data.id, name: 'test' };
    await updateSettings({ 'push.sms_fallback_enabled': true, 'push.sms_fallback_template_id': '123', 'push.sms_fallback_after_min': 5, 'push.sms_fallback_kinds': 'error', 'push.sms_fallback_event_invoice_created': true, 'push.sms_fallback_event_ticket_message': false }, actor);
    await notifyUser(me.body.data.id, {title:'invoice', kind:'info', sms:{eventCode:'invoice_created',variables:{invoice_number:'123',amount:'100'}}, idempotencyKey:'fallback-test-invoice'});
    await notifyUser(me.body.data.id, {title:'ticket', kind:'error', eventType:'ticket_message', idempotencyKey:'fallback-test-ticket'});
    const invoice = await one<any>('SELECT id, event_type FROM notifications WHERE dedupe_key=?', ['fallback-test-invoice']);
    const ticket = await one<any>('SELECT id FROM notifications WHERE dedupe_key=?', ['fallback-test-ticket']);
    expect(invoice.event_type).toBe('invoice_created');
    await run('UPDATE notifications SET created_at=? WHERE id IN (?, ?)', [new Date(Date.now()-10*60_000).toISOString(), invoice.id, ticket.id]);
    const candidates = await escalationCandidates();
    expect(candidates.some((row) => row.notificationId === invoice.id)).toBe(true);
    expect(candidates.some((row) => row.notificationId === ticket.id)).toBe(false);
    await markDelivered(me.body.data.id, [invoice.id], 'web', 'fallback-test');
    expect(await claimEscalation(invoice.id)).toBe(false);
  });
});
