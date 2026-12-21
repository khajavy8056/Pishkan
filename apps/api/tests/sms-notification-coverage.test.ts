import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app, customerSession } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { notifyUser } from '../src/modules/notifications/service.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { getEnabledSmsTemplate, listSmsTemplates, saveSmsTemplate, saveSmsTemplateGroup, setSmsTemplateEnabled, SMS_EVENT_DEFINITIONS, SMS_TEMPLATE_CONTENT_REVISION, SMS_TEMPLATE_GROUPS } from '../src/modules/sms/templates.js';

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
    expect(verificationEvent?.description).toContain('خود کد هرگز پیامک نمی‌شود');
    const templates = await listSmsTemplates('payam_resan');
    expect(templates).toHaveLength(SMS_EVENT_DEFINITIONS.length);
    for (const template of templates) {
      const slots = [...template.suggestedPattern.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort((a, b) => a - b);
      expect(slots, template.eventCode).toEqual(template.parameters.map((_, i) => i + 1));
    }
  });

  it('keeps semantically different events on independent positional patterns and toggles', async () => {
    await app();
    const members = SMS_TEMPLATE_GROUPS.flatMap((group) => group.events.map((event) => ({group, event})));
    expect(members).toHaveLength(SMS_EVENT_DEFINITIONS.length);
    expect(new Set(members.map(({event}) => event.eventCode)).size).toBe(SMS_EVENT_DEFINITIONS.length);
    for (const {group, event} of members) {
      expect(group.events).toHaveLength(1);
      expect(group.groupCode).toBe(event.eventCode);
      expect(event.recipientType).toBe(group.recipientType);
      expect(event.variables).toHaveLength(group.slotCount);
      const slots = [...group.suggestedPattern.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort((a, b) => a - b);
      expect(slots, event.eventCode).toEqual(event.variables.map((_, index) => index + 1));
    }

    const byCode = new Map(SMS_EVENT_DEFINITIONS.map((event) => [event.eventCode, event]));
    expect(byCode.get('document_status')?.suggestedPattern).toContain('بررسی مدرک');
    expect(byCode.get('document_rejected')?.suggestedPattern).toContain('رد شد');
    expect(byCode.get('document_rejected')?.suggestedPattern).toContain('دیدن دلیل و اصلاح');
    expect(byCode.get('invoice_created')?.suggestedPattern).toContain('برای پرداخت');
    expect(byCode.get('service_delivered')?.suggestedPattern).toContain('با موفقیت تکمیل شد');
    expect(byCode.get('service_delivered')?.suggestedPattern).toContain('به شما تحویل شد');

    const unconfigured = await listSmsTemplates('payam_resan');
    expect(unconfigured.find((item) => item.eventCode === 'request_status')).toMatchObject({ enabled: true, validationStatus: 'incomplete' });
    expect(await getEnabledSmsTemplate('request_status', 'payam_resan')).toBeNull();

    const actor = {id:'event-template-test'};
    const savedStatus = await saveSmsTemplateGroup({
      groupCode:'request_status', bodyId:'requestStatus',
      patternText:'وضعیت پروندهٔ {1} تغییر کرد: {2}. برای جزئیات وارد پنل شوید.', provider:'payam_resan',
    }, actor);
    expect(savedStatus).toHaveLength(1);
    expect(savedStatus[0]).toMatchObject({ eventCode:'request_status', bodyId:'requestStatus', enabled:true, contentRevision:SMS_TEMPLATE_CONTENT_REVISION });
    const savedStage = await saveSmsTemplateGroup({
      groupCode:'request_stage', bodyId:'requestStage',
      patternText:'پروندهٔ {1} به مرحلهٔ {2} رسید؛ جزئیات در پنل.', provider:'payam_resan',
    }, actor);
    expect(savedStage).toHaveLength(1);

    await setSmsTemplateEnabled({eventCode:'request_status', enabled:false, provider:'payam_resan'}, actor);
    const rows = await listSmsTemplates('payam_resan');
    expect(rows.find((item) => item.eventCode === 'request_status')).toMatchObject({bodyId:'requestStatus', enabled:false});
    expect(rows.find((item) => item.eventCode === 'request_stage')).toMatchObject({bodyId:'requestStage', enabled:true});
    expect(rows.find((item) => item.eventCode === 'document_status')).toMatchObject({bodyId:'', enabled:true, validationStatus:'incomplete'});
    expect(await getEnabledSmsTemplate('request_status', 'payam_resan')).toBeNull();
    expect(await getEnabledSmsTemplate('request_stage', 'payam_resan')).toMatchObject({bodyId:'requestStage'});
  });

  it('withholds an old provider pattern until it is explicitly refreshed to the current copy', async () => {
    await app();
    const actor = { id: 'stale-template-test' };
    await saveSmsTemplateGroup({
      groupCode: 'invoice_created', bodyId: 'oldInvoice', patternText: 'فاکتور {1} مبلغ {2}', provider: 'payam_resan',
    }, actor);
    await run('UPDATE payam_event_templates SET content_revision=1 WHERE event_code=?', ['invoice_created']);

    const stale = (await listSmsTemplates('payam_resan')).find((item) => item.eventCode === 'invoice_created');
    expect(stale).toMatchObject({ enabled: true, validationStatus: 'outdated' });
    expect(stale?.validationError).toContain('متن این رویداد تغییر کرده است');
    expect(await getEnabledSmsTemplate('invoice_created', 'payam_resan')).toBeNull();
    await expect(setSmsTemplateEnabled({ eventCode: 'invoice_created', enabled: true, provider: 'payam_resan' }, actor)).rejects.toThrow('متن این رویداد تغییر کرده است');

    await saveSmsTemplateGroup({
      groupCode: 'invoice_created', bodyId: 'newInvoice', patternText: 'فاکتور {1} به مبلغ {2} ریال صادر شد؛ برای پرداخت وارد پنل شوید.', provider: 'payam_resan',
    }, actor);
    expect(await getEnabledSmsTemplate('invoice_created', 'payam_resan')).toMatchObject({ bodyId: 'newInvoice' });
  });

  it('independently enables events and never logs private notification content', async () => {
    const server = await app();
    const customer = await customerSession();
    const me = await request(server).get('/api/auth/me').set('Cookie', customer.cookie).expect(200);
    const actor = { id: 'test', name: 'test' };
    await updateSettings({ 'sms.enabled': true, 'sms.notify_enabled': true, 'sms.provider': 'console', 'sms.log_body': true }, actor);
    await saveSmsTemplate({ eventCode: 'customer_message', bodyId: '12345', patternText: 'پیام جدید از دفتر؛ {action}', enabled: true }, actor);
    await saveSmsTemplate({ eventCode: 'customer_banner', bodyId: '12346', patternText: 'اطلاعیهٔ تازه: {banner_title}', enabled: false }, actor);
    const secret = 'متن خصوصی هرگز در پیامک درج نشود';
    await notifyUser(me.body.data.id, {title:'message', body:secret, idempotencyKey:'test-sms-message', sms:{eventCode:'customer_message', variables:{action:'برای خواندن به پنل پیام‌ها مراجعه کنید'}}});
    await notifyUser(me.body.data.id, {title:'banner', body:secret, idempotencyKey:'test-sms-banner', sms:{eventCode:'customer_banner', variables:{banner_title:'اطلاعیه نمونه'}}});
    const sent = await one<any>('SELECT * FROM sms_logs WHERE idempotency_key=?', ['test-sms-message:sms']);
    expect(sent).toMatchObject({ purpose:'customer_message', status:'sent' });
    expect(JSON.stringify(sent)).not.toContain(secret);
    expect(await one('SELECT * FROM sms_logs WHERE idempotency_key=?', ['test-sms-banner:sms'])).toBeNull();
    await saveSmsTemplate({ eventCode: 'customer_banner', bodyId: '12346', patternText: 'اطلاعیهٔ تازه: {banner_title}', enabled: true }, actor);
    await notifyUser(me.body.data.id, {title:'banner', body:secret, idempotencyKey:'test-sms-banner-2', sms:{eventCode:'customer_banner', variables:{banner_title:'اطلاعیه نمونه'}}});
    expect(await one<any>('SELECT status FROM sms_logs WHERE idempotency_key=?', ['test-sms-banner-2:sms'])).toMatchObject({ status:'sent' });

    await notifyUser(me.body.data.id, {
      title: 'request-created', body: secret, idempotencyKey: 'test-sms-additional',
      sms: { eventCode: 'customer_message', variables: { action: 'برای خواندن وارد بخش پیام‌ها شوید' } },
      smsAdditional: [{ eventCode: 'customer_banner', variables: { banner_title: 'اطلاعیهٔ آزمایشی' } }],
    });
    expect(await one<any>('SELECT status FROM sms_logs WHERE idempotency_key=?', ['test-sms-additional:sms']))
      .toMatchObject({ status: 'sent' });
    expect(await one<any>('SELECT status,purpose FROM sms_logs WHERE idempotency_key=?', ['test-sms-additional:sms:customer_banner']))
      .toMatchObject({ status: 'sent', purpose: 'customer_banner' });
  });
});
