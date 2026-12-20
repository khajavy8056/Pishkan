import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app, customerSession } from './helpers.js';
import { one } from '../src/db/index.js';
import { notifyUser } from '../src/modules/notifications/service.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { getEnabledSmsTemplate, listSmsTemplates, saveSmsTemplate, saveSmsTemplateGroup, setSmsTemplateEnabled, SMS_EVENT_DEFINITIONS, SMS_TEMPLATE_GROUPS } from '../src/modules/sms/templates.js';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? sourceFiles(path.join(dir, entry.name))
    : entry.name.endsWith('.ts') ? [path.join(dir, entry.name)] : []);
}

describe('event SMS coverage', () => {
  it('requires a deliberate SMS policy at each application notification call site', () => {
    const missing: string[] = [];
    for (const file of sourceFiles(path.resolve('src'))) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node) {
        if (ts.isCallExpression(node) && ['notifyUser', 'notifyRole', 'notifyCreator'].includes(node.expression.getText(source))) {
          const input = node.arguments[1];
          if (input && ts.isObjectLiteralExpression(input)) {
            const hasSms = input.properties.some((property) => ts.isSpreadAssignment(property) || ('name' in property && property.name?.getText(source) === 'sms'));
            // This route is specifically a push-delivery diagnostic; triggering a paid SMS would be misleading.
            const diagnostic = file.endsWith('/routes/notifications.ts') && input.getText(source).includes("eventType: 'notification.test'");
            if (!hasSms && !diagnostic) missing.push(`${path.relative(process.cwd(), file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(missing).toEqual([]);
  });

  it('provides correctly ordered Payam suggestions for every registered event', async () => {
    await app();
    const verificationEvent = SMS_EVENT_DEFINITIONS.find((event) => event.eventCode === 'request_verification_code');
    expect(verificationEvent?.variables).toEqual(['service_title', 'tracking_code', 'stage_title']);
    expect(verificationEvent?.description).toContain('هرگز خود کد را ارسال نمی‌کند');
    const templates = await listSmsTemplates('payam_resan');
    expect(templates).toHaveLength(SMS_EVENT_DEFINITIONS.length);
    for (const template of templates) {
      const slots = [...template.suggestedPattern.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort((a, b) => a - b);
      expect(slots, template.eventCode).toEqual(template.parameters.map((_, i) => i + 1));
    }
  });

  it('groups every event into a shared positional pattern without merging event toggles', async () => {
    await app();
    const members = SMS_TEMPLATE_GROUPS.flatMap((group) => group.events.map((event) => ({group, event})));
    expect(members).toHaveLength(SMS_EVENT_DEFINITIONS.length);
    expect(new Set(members.map(({event}) => event.eventCode)).size).toBe(SMS_EVENT_DEFINITIONS.length);
    for (const {group, event} of members) {
      expect(event.recipientType).toBe(group.recipientType);
      expect(event.variables).toHaveLength(group.slotCount);
    }

    const unconfigured = await listSmsTemplates('payam_resan');
    expect(unconfigured.find((item) => item.eventCode === 'request_status')).toMatchObject({ enabled: true, validationStatus: 'incomplete' });
    expect(await getEnabledSmsTemplate('request_status', 'payam_resan')).toBeNull();

    const actor = {id:'group-test'};
    const saved = await saveSmsTemplateGroup({
      groupCode:'customer_case', bodyId:'sharedCase', patternText:'پرونده {1}: {2}', provider:'payam_resan',
    }, actor);
    expect(saved.length).toBeGreaterThan(1);
    expect(new Set(saved.map((item) => item.bodyId))).toEqual(new Set(['sharedCase']));
    expect(new Set(saved.map((item) => item.patternText))).toEqual(new Set(['پرونده {1}: {2}']));
    // Registering a provider-backed group enables its new event rows by
    // default; a missing event row alone still cannot send (asserted above).
    expect(saved.every((item) => item.enabled)).toBe(true);

    await setSmsTemplateEnabled({eventCode:'request_status', enabled:true, provider:'payam_resan'}, actor);
    await setSmsTemplateEnabled({eventCode:'request_stage', enabled:true, provider:'payam_resan'}, actor);
    await setSmsTemplateEnabled({eventCode:'request_status', enabled:false, provider:'payam_resan'}, actor);
    const rows = await listSmsTemplates('payam_resan');
    expect(rows.find((item) => item.eventCode === 'request_status')).toMatchObject({bodyId:'sharedCase', enabled:false});
    expect(rows.find((item) => item.eventCode === 'request_stage')).toMatchObject({bodyId:'sharedCase', enabled:true});
    expect(rows.find((item) => item.eventCode === 'document_status')).toMatchObject({bodyId:'sharedCase', enabled:true});
    expect(await getEnabledSmsTemplate('request_status', 'payam_resan')).toBeNull();
    expect(await getEnabledSmsTemplate('request_stage', 'payam_resan')).toMatchObject({bodyId:'sharedCase'});
  });

  it('independently enables events and never logs private notification content', async () => {
    const server = await app();
    const customer = await customerSession();
    const me = await request(server).get('/api/auth/me').set('Cookie', customer.cookie).expect(200);
    const actor = { id: 'test', name: 'test' };
    await updateSettings({ 'sms.enabled': true, 'sms.notify_enabled': true, 'sms.provider': 'console', 'sms.log_body': true }, actor);
    await saveSmsTemplate({ eventCode: 'customer_message', bodyId: '12345', patternText: 'پیام {notice}', enabled: true }, actor);
    await saveSmsTemplate({ eventCode: 'customer_banner', bodyId: '12346', patternText: 'اطلاعیه {notice}', enabled: false }, actor);
    const secret = 'متن خصوصی هرگز در پیامک درج نشود';
    await notifyUser(me.body.data.id, {title:'message', body:secret, idempotencyKey:'test-sms-message', sms:{eventCode:'customer_message', variables:{notice:'پیام جدید دفتر'}}});
    await notifyUser(me.body.data.id, {title:'banner', body:secret, idempotencyKey:'test-sms-banner', sms:{eventCode:'customer_banner', variables:{notice:'منتشر شد'}}});
    const sent = await one<any>('SELECT * FROM sms_logs WHERE idempotency_key=?', ['test-sms-message:sms']);
    expect(sent).toMatchObject({ purpose:'customer_message', status:'sent' });
    expect(JSON.stringify(sent)).not.toContain(secret);
    expect(await one('SELECT * FROM sms_logs WHERE idempotency_key=?', ['test-sms-banner:sms'])).toBeNull();
    await saveSmsTemplate({ eventCode: 'customer_banner', bodyId: '12346', patternText: 'اطلاعیه {notice}', enabled: true }, actor);
    await notifyUser(me.body.data.id, {title:'banner', body:secret, idempotencyKey:'test-sms-banner-2', sms:{eventCode:'customer_banner', variables:{notice:'منتشر شد'}}});
    expect(await one<any>('SELECT status FROM sms_logs WHERE idempotency_key=?', ['test-sms-banner-2:sms'])).toMatchObject({ status:'sent' });

    await notifyUser(me.body.data.id, {
      title: 'request-created', body: secret, idempotencyKey: 'test-sms-additional',
      sms: { eventCode: 'customer_message', variables: { notice: 'درخواست ثبت شد' } },
      smsAdditional: [{ eventCode: 'customer_banner', variables: { notice: 'فاکتور صادر شد' } }],
    });
    expect(await one<any>('SELECT status FROM sms_logs WHERE idempotency_key=?', ['test-sms-additional:sms']))
      .toMatchObject({ status: 'sent' });
    expect(await one<any>('SELECT status,purpose FROM sms_logs WHERE idempotency_key=?', ['test-sms-additional:sms:customer_banner']))
      .toMatchObject({ status: 'sent', purpose: 'customer_banner' });
  });
});
