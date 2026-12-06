import { describe, expect, it } from 'vitest';
import { newCustomer } from './helpers.js';
import { notifyDocumentApproval, listNotifications, markRead } from '../src/modules/notifications/service.js';
import { id } from '../src/lib/crypto.js';
import { one } from '../src/db/index.js';
import { saveSmsTemplate } from '../src/modules/sms/templates.js';
import { updateSettings } from '../src/modules/settings/service.js';

describe('document approval aggregation', () => {
  it('is atomic and idempotent, scoped to customer and case, and only reopens on new events', async () => {
    const a = await newCustomer('مشتری الف');
    const b = await newCustomer('مشتری ب');
    const request = id('case');
    const first = id('review');
    await Promise.all(Array.from({ length: 5 }, () => notifyDocumentApproval(a.id, request, 'PK-1', first)));
    let notes = (await listNotifications(a.id, { limit: 100 })).items.filter(n => n.eventType === 'document_approved');
    expect(notes).toHaveLength(1);
    expect(notes[0].revision).toBe(1);
    await markRead(a.id, notes[0].id);
    await notifyDocumentApproval(a.id, request, 'PK-1', first);
    notes = (await listNotifications(a.id, { limit: 100 })).items.filter(n => n.eventType === 'document_approved');
    expect(notes[0].readAt).not.toBeNull();
    await Promise.all(Array.from({ length: 4 }, () => notifyDocumentApproval(a.id, request, 'PK-1', id('review'))));
    await notifyDocumentApproval(a.id, id('case'), 'PK-2', id('review'));
    await notifyDocumentApproval(b.id, request, 'PK-1', id('review'));
    notes = (await listNotifications(a.id, { limit: 100 })).items.filter(n => n.eventType === 'document_approved');
    expect(notes).toHaveLength(2);
    expect(notes.find(n => n.link === `/app/requests/${request}`)).toMatchObject({ revision: 5, readAt: null });
    expect((await listNotifications(b.id)).items.filter(n => n.eventType === 'document_approved')).toHaveLength(1);
  });
  it('sends one event SMS for a duplicate approval, not one for every replay', async () => {
    const customer = await newCustomer('مشتری تأیید');
    await updateSettings({'sms.enabled':true,'sms.notify_enabled':true,'sms.provider':'console'}, {id:'test',name:'test'});
    await saveSmsTemplate({eventCode:'document_status',bodyId:'12345',patternText:'پرونده {tracking_code} مدرک {document_status}',enabled:true}, {id:'test'});
    const review = id('review');
    await Promise.all(Array.from({length: 4}, () => notifyDocumentApproval(customer.id, id('case'), 'PK-3', review)));
    const log = await one<any>('SELECT status,purpose FROM sms_logs WHERE idempotency_key=?', [`document-review:${review}:sms`]);
    expect(log).toMatchObject({status:'sent',purpose:'document_status'});
  });

});
