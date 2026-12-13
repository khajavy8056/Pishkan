import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, newCustomer, solveCaptcha } from './helpers.js';
import { one, run } from '../src/db/index.js';
import { updateSettings } from '../src/modules/settings/service.js';

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
const randomMobile = () => `0936${Math.floor(1000000 + Math.random() * 8999999)}`;
async function makeCampaign(params: Record<string, unknown> = {}) {
  const response = await request(server).post('/api/referrals/admin').set('Cookie',admin.cookie).send({title:'دعوت دوستان',threshold:2,rewardAmount:250000,maxRewards:5,isActive:true,...params}).expect(201);
  return response.body.data;
}
async function link(campaignId: string, session:any) {
  const response = await request(server).post(`/api/referrals/mine/${campaignId}/link`).set('Cookie',session.cookie).expect(200);
  return response.body.data.token as string;
}
async function pendingOtpRegistration(mobile: string) {
  const sent = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer' }).expect(200);
  const verified = await request(server).post('/api/auth/otp/registration/verify').send({ mobile, code: sent.body.data.debugCode }).expect(200);
  return verified.body.data.registrationToken as string;
}
describe('referral campaigns', () => {
  beforeAll(async () => { server=await app(); admin=await adminSession(); await updateSettings({'wallet.enabled':true,'auth.customer_registration_open':true,'auth.customer_otp_enabled':true,'auth.customer_require_mobile_verification':false}, {id:'system',name:'test'}, {confirmCritical:true}); });
  it('counts only new OTP-verified accounts and credits once, even on retries', async () => {
    const inviter=await newCustomer('دعوت کننده');
    const campaign=await makeCampaign();
    const code=await link(campaign.id,inviter.session);
    expect(await link(campaign.id,inviter.session)).toBe(code);
    const a=await newCustomer('مشتری دعوت‌شده اول',{referralCode:code});
    let mine=await request(server).get('/api/referrals/mine').set('Cookie',inviter.session.cookie).expect(200);
    expect(mine.body.data.find((x:any)=>x.id===campaign.id).qualified).toBe(1);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?',[campaign.id]))!.n)).toBe(0);
    await newCustomer('مشتری دعوت‌شده دوم',{referralCode:code});
    mine=await request(server).get('/api/referrals/mine').set('Cookie',inviter.session.cookie).expect(200);
    expect(mine.body.data.find((x:any)=>x.id===campaign.id).qualified).toBe(2);
    const results=await Promise.all([1,2,3].map(()=>request(server).post(`/api/referrals/admin/${campaign.id}/retry`).set('Cookie',admin.cookie).send({inviterId:inviter.id})));
    expect(results.every(r=>r.status===200)).toBe(true);
    const wallet=await request(server).get('/api/wallet/my').set('Cookie',inviter.session.cookie).expect(200);
    expect(wallet.body.data.balance).toBe(250000);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?',[campaign.id]))!.n)).toBe(1);
    expect(Number((await one<any>("SELECT COUNT(*) AS n FROM wallet_transactions WHERE customer_id=? AND type='gift'",[inviter.id]))!.n)).toBe(1);
    expect(await one('SELECT id FROM users WHERE id=?',[a.id])).not.toBeNull();
  });
  it('attributes a new OTP registration only after code verification and profile completion', async () => {
    const inviter=await newCustomer(); await run('UPDATE users SET mobile_verified=1 WHERE id=?',[inviter.id]);
    const campaign=await makeCampaign({threshold:1}); const code=await link(campaign.id,inviter.session);
    const mobile=randomMobile();
    const sent=await request(server).post('/api/auth/otp/request').send({mobile,kind:'customer',purpose:'register'}).expect(200);
    const verified=await request(server).post('/api/auth/otp/registration/verify').send({mobile,code:sent.body.data.debugCode}).expect(200);
    expect(await one('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'',[mobile])).toBeNull();
    const completed=await request(server).post('/api/auth/otp/registration/complete').send({
      registrationToken:verified.body.data.registrationToken,
      fullName:'مشتری دعوت‌شده',
      referralCode:code,
    }).expect(201);
    expect(completed.body.data.requiresApproval).toBe(false);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?',[campaign.id]))!.n)).toBe(1);
    const invitee=await one<any>('SELECT id,mobile_verified FROM users WHERE mobile=? AND kind=\'customer\'',[mobile]);
    expect(invitee).toMatchObject({mobile_verified:1});
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_attributions WHERE invitee_id=?',[invitee.id]))!.n)).toBe(1);
  });
  it('allows a verified new customer to enter a referral code on profile completion exactly once', async () => {
    const inviter = await newCustomer('دعوت‌کننده پروفایل');
    await run('UPDATE users SET mobile_verified=1 WHERE id=?', [inviter.id]);
    const campaign = await makeCampaign({ threshold: 1 });
    const code = await link(campaign.id, inviter.session);
    const mobile = randomMobile();
    const sent = await request(server).post('/api/auth/otp/request').send({ mobile, kind: 'customer', purpose: 'customer' }).expect(200);
    expect(sent.body.data.flow).toBe('register');
    const verified = await request(server).post('/api/auth/otp/customer/verify').send({ mobile, code: sent.body.data.debugCode }).expect(200);
    const completed = await request(server).post('/api/auth/otp/registration/complete').send({ registrationToken: verified.body.data.registrationToken }).expect(201);
    const cookie = completed.headers['set-cookie'] as unknown as string[];
    await request(server).post('/api/referrals/apply').set('Cookie', cookie).send({ referralCode: code }).expect(200);
    await request(server).post('/api/referrals/apply').set('Cookie', cookie).send({ referralCode: code }).expect(409);
    const invitee = await one<any>('SELECT id FROM users WHERE mobile=? AND kind=\'customer\'', [mobile]);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_attributions WHERE invitee_id=?', [invitee.id]))!.n)).toBe(1);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?', [campaign.id]))!.n)).toBe(1);
  });

  it('enforces campaign capacity and rejects invalid referral without creating an account', async () => {
    const inviter=await newCustomer();
    const campaign=await makeCampaign({threshold:1,maxRewards:1}); const code=await link(campaign.id,inviter.session);
    const invalidMobile=randomMobile();
    const invalidToken=await pendingOtpRegistration(invalidMobile);
    await request(server).post('/api/auth/otp/registration/complete').send({
      registrationToken:invalidToken,fullName:'آزمون نامعتبر',referralCode:'invalid_token_12345',
    }).expect(400);
    expect(await one('SELECT id FROM users WHERE mobile=?',[invalidMobile])).toBeNull();
    await newCustomer('کاربر ظرفیت اول',{referralCode:code});
    const capacityMobile=randomMobile();
    const capacityToken=await pendingOtpRegistration(capacityMobile);
    await request(server).post('/api/auth/otp/registration/complete').send({
      registrationToken:capacityToken,fullName:'کاربر ظرفیت دوم',referralCode:code,
    }).expect(400);
    expect(await one('SELECT id FROM users WHERE mobile=?',[capacityMobile])).toBeNull();
    await request(server).post('/api/referrals/admin').set('Cookie',inviter.session.cookie).send({title:'x'}).expect(403);
  });
  it('keeps verification successful when wallet is frozen and allows an idempotent administrator retry', async () => {
    const inviter=await newCustomer(); await run('UPDATE users SET mobile_verified=1 WHERE id=?',[inviter.id]);
    const c=await makeCampaign({threshold:1}); const code=await link(c.id,inviter.session);
    await request(server).get('/api/wallet/my').set('Cookie',inviter.session.cookie).expect(200);
    await run("UPDATE wallets SET status='frozen' WHERE customer_id=?",[inviter.id]);
    await newCustomer('مشتری کیف پول مسدود',{referralCode:code});
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?',[c.id]))!.n)).toBe(0);
    const status=await request(server).get(`/api/referrals/admin/${c.id}/progress`).set('Cookie',admin.cookie).expect(200);
    expect(Number(status.body.data.find((x:any)=>x.inviterId===inviter.id).qualified)).toBe(1);
    await run("UPDATE wallets SET status='active' WHERE customer_id=?",[inviter.id]);
    const retry=await request(server).post(`/api/referrals/admin/${c.id}/retry`).set('Cookie',admin.cookie).send({inviterId:inviter.id}).expect(200);
    expect(retry.body.data.paid).toBe(true);
    const again=await request(server).post(`/api/referrals/admin/${c.id}/retry`).set('Cookie',admin.cookie).send({inviterId:inviter.id}).expect(200);
    expect(again.body.data.reason).toBe('already_paid');
    expect(Number((await one<any>('SELECT balance FROM wallets WHERE customer_id=?',[inviter.id]))!.balance)).toBe(250000);
  });
  it('keeps referral fields out of OTP login and does not attach an existing account', async () => {
    const existing=await newCustomer();
    const sent=await request(server).post('/api/auth/otp/request').send({mobile:existing.mobile,kind:'customer',purpose:'login'}).expect(200);
    await request(server).post('/api/auth/otp/verify').send({
      mobile:existing.mobile,
      code:sent.body.data.debugCode,
      kind:'customer',
      purpose:'login',
      referralCode:'invalid_token_12345',
    }).expect(400);
    const captcha=await solveCaptcha(server,'login_customer','customer',existing.mobile);
    const login=await request(server).post('/api/auth/otp/verify').send({
      mobile:existing.mobile,
      code:sent.body.data.debugCode,
      kind:'customer',
      purpose:'login',
      ...(captcha?{captcha}:{}),
    }).expect(200);
    expect(login.body.data.user.id).toBe(existing.id);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_attributions WHERE invitee_id=?',[existing.id]))!.n)).toBe(0);
  });
  it('caps rewards across two simultaneous qualifying inviters', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const c = await makeCampaign({ threshold: 1, maxRewards: 1 });
    const [inviteeA, inviteeB] = await Promise.all([
      newCustomer('مشتری معرفی‌شده الف'),
      newCustomer('مشتری معرفی‌شده ب'),
    ]);
    const createdAt = new Date().toISOString();
    await Promise.all([
      run('INSERT INTO referral_attributions(id,campaign_id,inviter_id,invitee_id,created_at) VALUES(?,?,?,?,?)',
        [`rfa_test_${Math.random().toString(36).slice(2)}`, c.id, a.id, inviteeA.id, createdAt]),
      run('INSERT INTO referral_attributions(id,campaign_id,inviter_id,invitee_id,created_at) VALUES(?,?,?,?,?)',
        [`rfa_test_${Math.random().toString(36).slice(2)}`, c.id, b.id, inviteeB.id, createdAt]),
    ]);
    const attempts = await Promise.all([a.id, b.id].map((inviterId) => request(server)
      .post(`/api/referrals/admin/${c.id}/retry`).set('Cookie', admin.cookie).send({ inviterId })));
    expect(attempts.every((response) => response.status === 200)).toBe(true);
    expect(attempts.filter((response) => response.body.data.paid).length).toBe(1);
    expect(Number((await one<any>('SELECT COUNT(*) AS n FROM referral_rewards WHERE campaign_id=?', [c.id]))!.n)).toBe(1);
    expect(Number((await one<any>('SELECT paid_count AS n FROM referral_campaigns WHERE id=?', [c.id]))!.n)).toBe(1);
  });

});
