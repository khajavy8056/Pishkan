import { describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../src/modules/settings/service.js';
import request from 'supertest';
import { ADMIN, adminSession, app, createStaff, newCustomer } from './helpers.js';
import { processCampaignTick } from '../src/modules/sms/campaigns.js';
import { one, run } from '../src/db/index.js';

describe('promotional SMS campaigns', () => {
  it('requires explicit super-admin confirmation and honors opt-outs and changed accounts', async () => {
    const server = await app(), admin = await adminSession();
    const staff = await createStaff('service_expert',{username:'sms_campaign_staff',password:'Staff#12345',fullName:'کارمند پیامک'});
    const a = await newCustomer('مشتری اول'), b = await newCustomer('مشتری دوم'), c = await newCustomer('مشتری سوم');
    await request(server).get('/api/settings/sms/campaigns').set('Cookie',staff.cookie).expect(403);
    await request(server).put('/api/auth/sms-marketing-preference').set('Cookie',b.session.cookie).send({optOut:true}).expect(200);
    expect((await request(server).get('/api/auth/me').set('Cookie',b.session.cookie).expect(200)).body.data.smsMarketingOptOut).toBe(true);
    expect((await request(server).get('/api/settings/sms/campaigns/preview').set('Cookie',admin.cookie).expect(200)).body.data.count).toBe(2);
    const key = '9c61f136-d5ac-469c-a55e-6525eb172014';
    const draft = await request(server).post('/api/settings/sms/campaigns').set('Cookie',admin.cookie).send({requestKey:key,message:'خدمت تازه و تخفیف'}).expect(200);
    const id = draft.body.data.id;
    expect(draft.body.data.total).toBe(2);
    expect((await request(server).post('/api/settings/sms/campaigns').set('Cookie',admin.cookie).send({requestKey:key,message:'خدمت تازه و تخفیف'}).expect(200)).body.data.id).toBe(id);
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:2,password:ADMIN.password}).expect(400);
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:1,consent:true,password:ADMIN.password}).expect(409);
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:2,consent:true,password:'wrong'}).expect(400);
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:2,consent:true,password:ADMIN.password}).expect(200);
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:2,consent:true,password:ADMIN.password}).expect(409);
    await request(server).put('/api/auth/sms-marketing-preference').set('Cookie',c.session.cookie).send({optOut:true}).expect(200);
    for(let i=0;i<4;i++) await processCampaignTick();
    const completed = await request(server).get(`/api/settings/sms/campaigns/${id}`).set('Cookie',admin.cookie).expect(200);
    expect(completed.body.data).toMatchObject({status:'completed',total:2,counts:{accepted:1,skipped:1}});
    expect((await one<{c:number}>("SELECT COUNT(*) c FROM sms_logs WHERE purpose='campaign'"))?.c).toBe(1);
    expect((await one<{c:number}>("SELECT COUNT(*) c FROM sms_campaign_recipients WHERE campaign_id=? AND mobile=?",[id,b.mobile]))?.c).toBe(0);
    expect(a.id).toBeTruthy();
  },30000);
  it('never automatically resends a previously interrupted attempt', async () => {
    const server = await app(), admin = await adminSession();
    await request(server).put('/api/auth/sms-marketing-preference').set('Cookie',(await newCustomer('مشتری تازه')).session.cookie).send({optOut:false}).expect(200);
    const draft = await request(server).post('/api/settings/sms/campaigns').set('Cookie',admin.cookie).send({requestKey:'33c8adce-6033-4720-bc8d-5c8f060beeed',message:'اطلاعیه'}).expect(200);
    const id=draft.body.data.id;
    await request(server).post(`/api/settings/sms/campaigns/${id}/start`).set('Cookie',admin.cookie).send({confirm:true,count:draft.body.data.total,consent:true,password:ADMIN.password}).expect(200);
    await run("UPDATE sms_campaign_recipients SET status='sending' WHERE id=(SELECT id FROM sms_campaign_recipients WHERE campaign_id=? LIMIT 1)",[id]);
    await processCampaignTick();
    const paused = (await request(server).get(`/api/settings/sms/campaigns/${id}`).set('Cookie',admin.cookie).expect(200)).body.data;
    expect(paused.status).toBe('paused'); expect(paused.counts.unknown).toBe(1);
    const issues=(await request(server).get(`/api/settings/sms/campaigns/${id}/issues`).set('Cookie',admin.cookie).expect(200)).body.data;
    expect(issues).toHaveLength(1); expect(issues[0].mobile).toMatch(/\*\*\*/); expect(issues[0].status).toBe('unknown');

    await processCampaignTick();
    expect((await request(server).get(`/api/settings/sms/campaigns/${id}`).set('Cookie',admin.cookie).expect(200)).body.data.counts.unknown).toBe(1);
    await request(server).post(`/api/settings/sms/campaigns/${id}/cancel`).set('Cookie',admin.cookie).send({confirm:true}).expect(200);
  },30000);
  it('pauses on disabled SMS and on ambiguous provider errors without retrying', async () => {
    const server = await app(), admin = await adminSession();
    const actor={id:'system',name:'test'};
    const draft = (await request(server).post('/api/settings/sms/campaigns').set('Cookie',admin.cookie).send({requestKey:'b01ecba3-6686-46c6-aa07-0a302cd87551',message:'خبر تخفیف'}).expect(200)).body.data;
    const url=`/api/settings/sms/campaigns/${draft.id}`;
    await request(server).post(`${url}/start`).set('Cookie',admin.cookie).send({confirm:true,count:draft.total,consent:true,password:ADMIN.password}).expect(200);
    await updateSettings({'sms.enabled':false},actor);
    await processCampaignTick();
    let state=(await request(server).get(url).set('Cookie',admin.cookie).expect(200)).body.data;
    expect(state.status).toBe('paused'); expect(state.counts.pending).toBe(draft.total);
    await updateSettings({'sms.enabled':true,'sms.provider':'payam_resan','sms.payam_resan_api_key':'fake-campaign-key','sms.payam_resan_sender':'10001234'},actor);
    const fetchMock=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('network timeout'));
    try {
      await request(server).post(`${url}/resume`).set('Cookie',admin.cookie).send({confirm:true,consent:true,password:ADMIN.password}).expect(200);
      await Promise.all([processCampaignTick(),processCampaignTick()]);
      state=(await request(server).get(url).set('Cookie',admin.cookie).expect(200)).body.data;
      expect(state.status).toBe('paused'); expect(state.counts.unknown).toBe(1); expect(fetchMock).toHaveBeenCalledTimes(1);
      await processCampaignTick(); expect(fetchMock).toHaveBeenCalledTimes(1);
      await request(server).post(`${url}/cancel`).set('Cookie',admin.cookie).send({confirm:true}).expect(200);
    } finally {
      fetchMock.mockRestore(); await updateSettings({'sms.provider':'console'},actor);
    }
  },30000);

  it('does not block deleting a customer and removes its stored campaign phone', async () => {
    const server=await app(), admin=await adminSession();
    const customer=await newCustomer('مشتری قابل حذف');
    const draft=(await request(server).post('/api/settings/sms/campaigns').set('Cookie',admin.cookie).send({requestKey:'e8891f6e-232a-4481-97ab-aaf51f0d4bbf',message:'اطلاعیه حذف'}).expect(200)).body.data;
    await request(server).delete(`/api/customers/${customer.id}`).set('Cookie',admin.cookie).expect(200);
    expect(await one('SELECT id FROM sms_campaign_recipients WHERE campaign_id=? AND user_id=?',[draft.id,customer.id])).toBeNull();
    const after=(await request(server).get(`/api/settings/sms/campaigns/${draft.id}`).set('Cookie',admin.cookie).expect(200)).body.data;
    expect(after.counts.deleted).toBe(1);
    await request(server).post(`/api/settings/sms/campaigns/${draft.id}/cancel`).set('Cookie',admin.cookie).send({confirm:true}).expect(200);
  },30000);

});
