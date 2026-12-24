import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession, createStaff } from './helpers.js';
import { updateSettings } from '../src/modules/settings/service.js';
import { one, q } from '../src/db/index.js';

const SANDBOX = {
  'payments.enabled': true,
  'payments.internal_sandbox.enabled': true,
  'payments.zarinpal.sandbox': true,
  'accounting.min_online_payment': 1000,
  'wallet.enabled': true,
  'wallet.allow_wallet_payment': true,
} as const;

let server: Awaited<ReturnType<typeof app>>;
let admin: any;
let customer: any;
let customerId: string;
let serviceId: string;

async function sandboxSettings(extra: Record<string, unknown> = {}) {
  await updateSettings({ ...SANDBOX, ...extra } as any, { id: 'system', name: 'payments-test-setup' }, { confirmCritical: true });
}

async function createOnlineRequest(amount = 45000) {
  const service = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
    title: `خدمت پرداخت آنلاین ${amount}`, slug: `online-${amount}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    baseFee: amount, paymentMethods: ['online'], form: [], documents: [], workflow: [],
  }).expect(201);
  const created = await request(server).post('/api/requests').set('Cookie', customer.cookie)
    .send({ serviceId: service.body.data.id, formData: {}, paymentMethod: 'online' }).expect(201);
  return {
    serviceId: service.body.data.id as string,
    request: created.body.data,
    invoiceId: created.body.data.invoices[0].id as string,
  };
}

async function startPayment(invoiceId: string) {
  const res = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`).set('Cookie', customer.cookie);
  expect(res.status).toBe(200);
  return res.body.data as { paymentId: string; paymentUrl: string; provider: string; sandbox: boolean };
}

function tokenOf(paymentUrl: string) {
  return new URL(paymentUrl, 'http://localhost').searchParams.get('token') ?? '';
}

async function finish(paymentUrl: string, decision: 'paid' | 'cancelled' = 'paid') {
  const id = new URL(paymentUrl, 'http://localhost').pathname.split('/').pop()!;
  return request(server).post(`/api/payments/sandbox/${id}/finish`)
    .type('form').send({ token: tokenOf(paymentUrl), decision });
}

async function ledgerFor(paymentId: string) {
  return q<any>('SELECT * FROM ledger_entries WHERE ref_id=?', [paymentId]);
}

beforeAll(async () => {
  server = await app();
  admin = await adminSession();
  customer = await customerSession();
  customerId = (await request(server).get('/api/auth/me').set('Cookie', customer.cookie)).body.data.id;
  await sandboxSettings();
  const svc = await request(server).post('/api/catalog/services').set('Cookie', admin.cookie).send({
    title: 'خدمت پایهٔ پرداخت آنلاین', slug: `online-base-${Date.now()}`, baseFee: 45000,
    paymentMethods: ['online'], form: [], documents: [], workflow: [],
  }).expect(201);
  serviceId = svc.body.data.id;
});

afterAll(async () => {
  await updateSettings({
    'payments.enabled': false,
    'payments.internal_sandbox.enabled': false, 'payments.zarinpal.enabled': false, 'payments.zibal.enabled': false,
    'payments.zarinpal.sandbox': true,
  } as any, { id: 'system', name: 'payments-test-cleanup' }, { confirmCritical: true });
});

describe('online gateway payments', () => {
  it('offers only online and wallet methods to the customer UI', async () => {
    const policy = await request(server).get('/api/accounting/payment-policy').set('Cookie', customer.cookie).expect(200);
    expect(policy.body.data.allowedMethods).toEqual(['online', 'wallet']);
    expect(policy.body.data.retiredMethods).toEqual(expect.arrayContaining(['cash', 'pos', 'transfer']));

    const rejected = await request(server).post('/api/requests').set('Cookie', customer.cookie)
      .send({ serviceId, formData: {}, paymentMethod: 'cash' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.message).toContain('حذف');
    const pos = await request(server).post('/api/requests').set('Cookie', customer.cookie)
      .send({ serviceId, formData: {}, paymentMethod: 'pos' });
    expect(pos.status).toBe(400);
    const transfer = await request(server).post('/api/requests').set('Cookie', customer.cookie)
      .send({ serviceId, formData: {}, paymentMethod: 'transfer' });
    expect(transfer.status).toBe(400);
  });

  it('starts a payment, verifies it server-side and marks the invoice paid', async () => {
    const { request: created, invoiceId } = await createOnlineRequest();
    expect(created.paymentStatus).toBe('unpaid');
    const started = await startPayment(invoiceId);
    expect(started.sandbox).toBe(true);
    expect(started.provider).toBe('sandbox');
    expect(started.paymentUrl).toContain('/api/payments/sandbox/');
    // The browser only ever receives a redirect URL, never a gateway secret.
    expect(JSON.stringify(started)).not.toMatch(/merchant|secret|password/i);

    const page = await request(server).get(started.paymentUrl);
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain('شبیه‌ساز درگاه');

    const finished = await finish(started.paymentUrl);
    expect(finished.status).toBe(303);
    expect(finished.headers.location).toContain('payment=confirmed');

    const requestLog = await one<any>("SELECT * FROM system_logs WHERE action='request.create' AND entity_id=?", [created.id]);
    const startLog = await one<any>("SELECT * FROM system_logs WHERE action='payment.start' AND entity_id=?", [started.paymentId]);
    const confirmedLog = await one<any>("SELECT * FROM system_logs WHERE action='payment.confirmed' AND entity_id=?", [started.paymentId]);
    expect(requestLog?.request_id).toMatch(/^[a-f0-9]{32}$/);
    expect(startLog?.request_id).toMatch(/^[a-f0-9]{32}$/);
    expect(confirmedLog?.request_id).toBe(finished.headers['x-request-id']);
    expect(JSON.stringify([requestLog, startLog, confirmedLog])).not.toContain(tokenOf(started.paymentUrl));
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('confirmed');
    expect(payment.purpose).toBe('invoice');
    expect(payment.request_id).toBe(created.id);
    expect(payment.provider_reference).toMatch(/^SBX-/);
    expect(payment.paid_at).toBeTruthy();

    const invoice = await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie).expect(200);
    expect(invoice.body.data.status).toBe('paid');
    expect(invoice.body.data.remaining).toBe(0);

    const after = await request(server).get(`/api/requests/${created.id}`).set('Cookie', admin.cookie).expect(200);
    expect(after.body.data.paymentStatus).toBe('paid');

    const ledger = await ledgerFor(started.paymentId);
    expect(ledger.length).toBeGreaterThanOrEqual(2);
    const debit = ledger.reduce((sum, row) => sum + (row.direction === 'debit' ? Number(row.amount) : 0), 0);
    const credit = ledger.reduce((sum, row) => sum + (row.direction === 'credit' ? Number(row.amount) : 0), 0);
    expect(debit).toBe(credit);
    expect(debit).toBe(45000);

    const callbacks = await request(server).get(`/api/payments/admin/callbacks?paymentId=${started.paymentId}`)
      .set('Cookie', admin.cookie).expect(200);
    expect(callbacks.body.data.map((row: any) => row.event)).toEqual(expect.arrayContaining(['start', 'verify']));
    expect(callbacks.body.data.some((row: any) => row.status === 'accepted')).toBe(true);
  });

  it('returns Android deep links from the internal sandbox callback to the originating request', async () => {
    const { invoiceId, request: created } = await createOnlineRequest(45500);
    const started = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'android' }).expect(200);
    const finished = await finish(started.body.data.paymentUrl);
    expect(finished.status).toBe(303);
    const location = new URL(finished.headers.location);
    expect(location.protocol).toBe('pishkan:');
    expect(location.host).toBe('payment');
    expect(location.pathname).toBe('/return');
    expect(location.searchParams.get('paymentId')).toBe(started.body.data.paymentId);
    expect(location.searchParams.get('purpose')).toBe('invoice');
    expect(location.searchParams.get('result')).toBe('confirmed');
    expect(location.searchParams.get('requestId')).toBe(created.id);
  });

  it('ignores duplicate and replayed callbacks without double-charging', async () => {
    const { invoiceId } = await createOnlineRequest(60000);
    const started = await startPayment(invoiceId);
    await finish(started.paymentUrl);

    const paymentAfter = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    const ledgerCount = (await ledgerFor(started.paymentId)).length;
    const invoice = await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie);
    const paid = invoice.body.data.paidAmount;

    for (let i = 0; i < 3; i += 1) {
      const replay = await finish(started.paymentUrl);
      expect(replay.status).toBe(303);
      expect(replay.headers.location).toContain('payment=confirmed');
    }
    expect((await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId])).status).toBe(paymentAfter.status);
    expect((await ledgerFor(started.paymentId)).length).toBe(ledgerCount);
    const refreshed = await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie);
    expect(refreshed.body.data.paidAmount).toBe(paid);

    const callbacks = await q<any>("SELECT * FROM payment_callbacks WHERE payment_id=? AND status='duplicate'", [started.paymentId]);
    expect(callbacks.length).toBeGreaterThanOrEqual(3);
    const duplicateLogs = await q<any>("SELECT * FROM system_logs WHERE action='payment.callback.duplicate' AND entity_id=?", [started.paymentId]);
    expect(duplicateLogs.length).toBeGreaterThanOrEqual(1);
  });

  it('keeps a forged or unsigned callback from confirming or failing the payment', async () => {
    const { invoiceId } = await createOnlineRequest(23000);
    const started = await startPayment(invoiceId);

    // A browser-only "success" redirect proves nothing: no signed token.
    const forged = await request(server).get(`/api/payments/callback/sandbox?paymentId=${started.paymentId}&status=OK&Authority=forged`);
    expect(forged.status).toBe(303);
    expect(forged.headers.location).toContain('payment=failed');
    expect((await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId])).status).toBe('pending');

    const badToken = await request(server).post(`/api/payments/sandbox/${started.paymentId}/finish`)
      .type('form').send({ token: 'x'.repeat(40), decision: 'paid' });
    expect(badToken.status).toBe(403);
    expect((await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId])).status).toBe('pending');

    const invoice = await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie);
    expect(invoice.body.data.status).toBe('issued');
    expect(await ledgerFor(started.paymentId)).toHaveLength(0);

    const security = await q<any>("SELECT * FROM system_logs WHERE level='SECURITY' AND action='payment.callback.invalid' AND entity_id=?", [started.paymentId]);
    expect(security.length).toBeGreaterThanOrEqual(1);
    const rejected = await q<any>("SELECT * FROM payment_callbacks WHERE payment_id=? AND status='rejected'", [started.paymentId]);
    expect(rejected.length).toBeGreaterThanOrEqual(1);

    // The genuine attempt still works afterwards.
    const finished = await finish(started.paymentUrl);
    expect(finished.status).toBe(303);
    expect((await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId])).status).toBe('confirmed');
  });

  it('marks a cancelled checkout as failed with no invoice or ledger effect', async () => {
    const { request: created, invoiceId } = await createOnlineRequest(31000);
    const started = await startPayment(invoiceId);
    const cancelled = await finish(started.paymentUrl, 'cancelled');
    expect(cancelled.status).toBe(303);
    expect(cancelled.headers.location).toContain('payment=failed');

    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('failed');
    expect(payment.paid_at).toBeNull();
    expect(await ledgerFor(started.paymentId)).toHaveLength(0);

    const invoice = await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie);
    expect(invoice.body.data.status).toBe('issued');
    expect(invoice.body.data.paidAmount).toBe(0);

    const refreshed = await request(server).get(`/api/requests/${created.id}`).set('Cookie', admin.cookie);
    expect(refreshed.body.data.paymentStatus).toBe('unpaid');
  });

  it('resumes the same pending payment instead of stacking reservations', async () => {
    const { invoiceId } = await createOnlineRequest(77000);
    const first = await startPayment(invoiceId);
    const second = await startPayment(invoiceId);
    expect(second.paymentId).toBe(first.paymentId);
    expect(second.reused).toBe(true);
    const reserved = await one<any>("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=? AND status='pending'", [invoiceId]);
    expect(Number(reserved.total)).toBe(77000);
  });

  it('refuses to start a payment when the gateway is disabled or unconfigured', async () => {
    const { invoiceId } = await createOnlineRequest(5000);
    await sandboxSettings({ 'payments.enabled': false });
    const disabled = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`).set('Cookie', customer.cookie);
    expect(disabled.status).toBe(400);
    expect(disabled.body.error.message).toContain('فعال نیست');
    const failure = await one<any>("SELECT * FROM system_logs WHERE action='api.rejected' AND request_id=?", [disabled.headers['x-request-id']]);
    expect(JSON.parse(failure.details)).toMatchObject({ stage: 'payment_precheck', reason: 'payment_disabled' });

    await sandboxSettings({ 'payments.internal_sandbox.enabled': false, 'payments.zarinpal.enabled': false, 'payments.zibal.enabled': false });
    const unconfigured = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`).set('Cookie', customer.cookie);
    expect(unconfigured.status).toBe(400);
    await sandboxSettings();
  });

  it('reports gateway health without ever exposing credentials', async () => {
    const diagnostics = await request(server).get('/api/payments/admin/diagnostics').set('Cookie', admin.cookie).expect(200);
    expect(diagnostics.body.data.configured).toBe(true);
    expect(diagnostics.body.data.providerLabel).toContain('شبیه‌ساز');
    expect(diagnostics.body.data.secretsExposed).toBe(false);
    expect(JSON.stringify(diagnostics.body.data)).not.toMatch(/merchant|api[_-]?key|password|private[_-]?key/i);
    expect(diagnostics.body.data).not.toHaveProperty('merchantId');
    expect(diagnostics.body.data).not.toHaveProperty('accessToken');

    const accountant = await createStaff('accountant', { username: `gw_acc_${Date.now() % 100000}`, password: 'Accountant#12345', fullName: 'حسابدار درگاه' });
    await request(server).get('/api/payments/admin/diagnostics').set('Cookie', accountant.cookie).expect(200);
    const expert = await createStaff('service_expert', { username: `gw_exp_${Date.now() % 100000}`, password: 'Expert#12345', fullName: 'کارشناس درگاه' });
    await request(server).get('/api/payments/admin/diagnostics').set('Cookie', expert.cookie).expect(403);
  });

  it('stores the Zarinpal merchant id as a masked secret and never logs it', async () => {
    const merchant = '12345678-1234-1234-1234-123456789abc';
    await sandboxSettings({ 'payments.zarinpal.enabled': true, 'payments.zarinpal.merchant_id': merchant });
    const settings = await request(server).get('/api/settings/admin').set('Cookie', admin.cookie).expect(200);
    expect(JSON.stringify(settings.body.data)).not.toContain(merchant);

    const diagnostics = await request(server).get('/api/payments/admin/diagnostics').set('Cookie', admin.cookie).expect(200);
    expect(diagnostics.body.data.code).toBe('zarinpal');
    expect(diagnostics.body.data.configured).toBe(true);
    expect(JSON.stringify(diagnostics.body.data)).not.toContain(merchant);

    const logs = await q<any>('SELECT * FROM system_logs WHERE message LIKE ? OR details LIKE ?', [`%${merchant}%`, `%${merchant}%`]);
    expect(logs).toHaveLength(0);
    const audits = await q<any>('SELECT * FROM audit_logs WHERE after_data LIKE ?', [`%${merchant}%`]);
    expect(audits).toHaveLength(0);
    await sandboxSettings({ 'payments.zarinpal.merchant_id': '' });
  });

  it('blocks customers from operator payment endpoints', async () => {
    await request(server).get('/api/payments/admin/callbacks').set('Cookie', customer.cookie).expect(403);
    await request(server).get('/api/payments/admin/diagnostics').set('Cookie', customer.cookie).expect(403);
    await request(server).post('/api/payments/admin/pay_1/cancel').set('Cookie', customer.cookie).send({ reason: 'تلاش مشتری' }).expect(403);
    // A customer can only read its own payment status.
    await request(server).get('/api/payments/my/pay_missing').set('Cookie', customer.cookie).expect(404);
  });
});

describe('zarinpal gateway (mocked)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const MERCHANT = '12345678-1234-1234-1234-123456789abc';
  const AUTH = 'A00000000000000000000000000012345678';
  let authSeq = 1;
  const nextAuth = () => `A${String(authSeq++).padStart(35, '0')}`;

  async function zarinpalSettings(extra: Record<string, unknown> = {}) {
    await sandboxSettings({
      'payments.zarinpal.enabled': true,
      'payments.zarinpal.sandbox': true,
      'payments.zarinpal.merchant_id': MERCHANT,
      ...extra,
    } as any);
  }

  function mockZarinpal(handlers: { request?: any; verify?: any }) {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchMock = vi.fn(async (url: string, init?: any) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url: String(url), body });
      const isRequest = String(url).includes('/payment/request.json');
      const isVerify = String(url).includes('/payment/verify.json');
      const payload = isRequest ? handlers.request : isVerify ? handlers.verify : undefined;
      const data = typeof payload === 'function' ? payload({ url: String(url), body }) : payload;
      if (!data) return new Response(JSON.stringify({ errors: { code: -9, message: 'unexpected call' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ data, errors: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { calls, fetchMock };
  }

  it('verifies sandbox payment using stored payment sandbox even when callback has no sandbox param', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': true });
    const { invoiceId } = await createOnlineRequest(54000);
    const AUTH1 = nextAuth();
    const mock = mockZarinpal({
      request: { code: 100, authority: AUTH1, fee_type: 'Merchant', fee: 0 },
      verify: ({ body }: any) => {
        expect(body.merchant_id).toBe(MERCHANT);
        expect(body.amount).toBe(54000);
        expect(body.authority).toBe(AUTH1);
        return { code: 100, ref_id: 987654321, card_pan: '6274****1234', fee: 0 };
      },
    });

    const started = await startPayment(invoiceId);
    expect(started.provider).toBe('zarinpal');
    expect(started.sandbox).toBe(true);
    expect(started.paymentUrl).toContain('sandbox.zarinpal.com/pg/StartPay/' + AUTH1);
    expect(mock.calls[0].url).toContain('https://sandbox.zarinpal.com/pg/v4/payment/request.json');

    // Callback intentionally omits sandbox param; verify must still use stored sandbox=true.
    const callback = await request(server)
      .get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=${AUTH1}&Status=OK`);
    expect(callback.status).toBe(303);
    expect(callback.headers.location).toContain('payment=confirmed');

    expect(mock.calls[1].url).toContain('https://sandbox.zarinpal.com/pg/v4/payment/verify.json');
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('confirmed');
    expect(payment.gateway).toBe('zarinpal');
    expect(Number(payment.gateway_sandbox)).toBe(1);
    expect(payment.provider_reference).toBe('987654321');
    const ledger = await ledgerFor(started.paymentId);
    expect(ledger.reduce((s: number, r: any) => s + (r.direction === 'debit' ? Number(r.amount) : 0), 0)).toBe(54000);
  });

  it('verifies production payment against production endpoint (no sandbox leak)', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(65000);
    const AUTH2 = nextAuth();
    const mock = mockZarinpal({
      request: { code: 100, authority: AUTH2, fee_type: 'Merchant', fee: 0 },
      verify: { code: 100, ref_id: 222333444, fee: 0 },
    });

    const started = await startPayment(invoiceId);
    expect(started.sandbox).toBe(false);
    expect(started.paymentUrl).toContain('https://payment.zarinpal.com/pg/StartPay/' + AUTH2);
    expect(mock.calls[0].url).toContain('https://payment.zarinpal.com/pg/v4/payment/request.json');

    // Even if callback includes a tampered sandbox=1, stored production flag must win.
    const callback = await request(server)
      .get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=${AUTH2}&Status=OK&sandbox=1`);
    expect(callback.status).toBe(303);
    expect(callback.headers.location).toContain('payment=confirmed');
    expect(mock.calls[1].url).toContain('https://payment.zarinpal.com/pg/v4/payment/verify.json');
    expect(mock.calls[1].url).not.toContain('sandbox.zarinpal.com/pg/v4/payment/verify.json');

    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(Number(payment.gateway_sandbox)).toBe(0);
    expect(payment.status).toBe('confirmed');
  });

  it('accepts valid verification codes (100/101) and rejects unsuccessful verification', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    // code 101 (already verified) should be accepted
    const ok101 = await createOnlineRequest(12000);
    const mock101 = mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345001' },
      verify: { code: 101, fee: 0 },
    });
    const started101 = await startPayment(ok101.invoiceId);
    const cb101 = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${started101.paymentId}&Authority=A00000000000000000000000000012345001&Status=OK`);
    expect(cb101.headers.location).toContain('payment=confirmed');
    expect((await one<any>('SELECT * FROM payments WHERE id=?', [started101.paymentId])).status).toBe('confirmed');

    // unsuccessful verification code
    const fail = await createOnlineRequest(13000);
    mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345002' },
      verify: { code: -51, ref_id: 0, fee: 0 },
    });
    const startedFail = await startPayment(fail.invoiceId);
    const cbFail = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${startedFail.paymentId}&Authority=A00000000000000000000000000012345002&Status=OK`);
    expect(cbFail.headers.location).toContain('payment=failed');
    const pFail = await one<any>('SELECT * FROM payments WHERE id=?', [startedFail.paymentId]);
    expect(pFail.status).toBe('failed');
    expect(pFail.paid_at).toBeNull();
    expect(await ledgerFor(startedFail.paymentId)).toHaveLength(0);
  });

  it('treats gateway cancel (Status=NOK) as failed without calling verify and without side effects', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(14000);
    const mock = mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345003' },
      verify: { code: 100, ref_id: 1, fee: 0 },
    });
    const started = await startPayment(invoiceId);
    const cb = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=A00000000000000000000000000012345003&Status=NOK`);
    expect(cb.status).toBe(303);
    expect(cb.headers.location).toContain('payment=failed');
    // only request call, no verify call
    expect(mock.calls.filter((c) => c.url.includes('/verify.json'))).toHaveLength(0);
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('failed');
    expect(await ledgerFor(started.paymentId)).toHaveLength(0);
  });

  it('does not double-apply a repeated Zarinpal callback', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(15000);
    mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345004' },
      verify: { code: 100, ref_id: 777001, fee: 0 },
    });
    const started = await startPayment(invoiceId);
    for (let i = 0; i < 3; i++) {
      const cb = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=A00000000000000000000000000012345004&Status=OK`);
      expect(cb.headers.location).toContain('payment=confirmed');
    }
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('confirmed');
    expect((await ledgerFor(started.paymentId)).length).toBe(2); // one balanced pair
    const callbacks = await q<any>("SELECT * FROM payment_callbacks WHERE payment_id=? AND status='duplicate'", [started.paymentId]);
    expect(callbacks.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects authority mismatch and keeps payment pending', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(16000);
    const mock = mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345005' },
      verify: { code: 100, ref_id: 1, fee: 0 },
    });
    const started = await startPayment(invoiceId);
    const cb = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=A_WRONG_AUTHORITY_0000000000000000&Status=OK`);
    expect(cb.status).toBe(303);
    expect(cb.headers.location).toContain('payment=failed'); // browser redirect
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('pending'); // actual money state unchanged
    expect(mock.calls.filter((c) => c.url.includes('/verify.json'))).toHaveLength(0);
    const sec = await q<any>("SELECT * FROM system_logs WHERE action='payment.callback.invalid' AND entity_id=?", [started.paymentId]);
    expect(sec.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects callback when provider does not match stored payment provider', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(17000);
    mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345006' },
      verify: { code: 100, ref_id: 1, fee: 0 },
    });
    const started = await startPayment(invoiceId);
    // Try to hit callback as sandbox provider for a zarinpal payment
    const cb = await request(server).get(`/api/payments/callback/sandbox?paymentId=${started.paymentId}&Authority=A00000000000000000000000000012345006&Status=OK&token=fake`);
    expect(cb.status).toBe(303);
    expect(cb.headers.location).toContain('payment=failed');
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.paymentId]);
    expect(payment.status).toBe('pending');
  });

  it('uses stored amount (rials) for verify and does not trust callback amount', async () => {
    await zarinpalSettings({ 'payments.zarinpal.sandbox': false });
    const { invoiceId } = await createOnlineRequest(99000);
    const mock = mockZarinpal({
      request: { code: 100, authority: 'A00000000000000000000000000012345007' },
      verify: ({ body }: any) => {
        // verify must be called with the stored rial amount, not any callback-supplied amount
        expect(body.amount).toBe(99000);
        expect(body.merchant_id).toBe(MERCHANT);
        return { code: 100, ref_id: 9001, fee: 0 };
      },
    });
    const started = await startPayment(invoiceId);
    // callback has no amount field; even if tampered in URL it should not affect verification
    const cb = await request(server).get(`/api/payments/callback/zarinpal?paymentId=${started.paymentId}&Authority=A00000000000000000000000000012345007&Status=OK&Amount=1`);
    expect(cb.headers.location).toContain('payment=confirmed');
    const verifyCall = mock.calls.find((c) => c.url.includes('/verify.json'));
    expect(verifyCall?.body.amount).toBe(99000);
  });
});

describe('zibal gateway and multi-provider routing (mocked)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const MERCHANT = 'zibal';
  const TRACK_ID = '15966442233311';

  async function zibalSettings(extra: Record<string, unknown> = {}) {
    await sandboxSettings({
      'payments.enabled': true,
      'payments.selection_mode': 'automatic',
      'payments.provider_order': '["zarinpal","zibal","sandbox"]',
      'payments.zarinpal.enabled': false,
      'payments.zibal.enabled': true,
      'payments.zibal.merchant': MERCHANT,
      'payments.internal_sandbox.enabled': false,
      ...extra,
    });
  }

  function mockZibal(options: { request?: any; verify?: any; inquiry?: any; requestThrows?: boolean }) {
    const calls: Array<{ url: string; init?: any; body?: any }> = [];
    let orderId = '';
    let amount = 45000;
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      const urlText = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: urlText, init, body });
      if (urlText.endsWith('/v1/request')) {
        if (options.requestThrows) throw new Error('network timeout');
        orderId = String(body?.orderId ?? '');
        amount = Number(body?.amount ?? amount);
        return new Response(JSON.stringify(options.request ?? { trackId: Number(TRACK_ID), result: 100, message: 'success' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (urlText.endsWith('/v1/verify')) {
        const verify = typeof options.verify === 'function' ? options.verify({ body, calls, orderId, amount }) : options.verify;
        return new Response(JSON.stringify(verify ?? { result: 100, status: 1, amount, refNumber: 789456, orderId, message: 'success' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      if (urlText.endsWith('/v1/inquiry')) {
        return new Response(JSON.stringify(options.inquiry ?? { result: 100, status: 1, amount, refNumber: 789456, orderId, message: 'success' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ result: 404 }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  it('returns Zibal hosted checkout directly to Android and deep-links back to the same request', async () => {
    await zibalSettings();
    const calls = mockZibal({});
    const { invoiceId } = await createOnlineRequest(45000);
    const start = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'android' }).expect(200);
    expect(start.body.data.provider).toBe('zibal');
    expect(start.body.data.paymentUrl).toBe(`https://gateway.zibal.ir/start/${TRACK_ID}`);
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [start.body.data.paymentId]);
    expect(payment.gateway).toBe('zibal');
    expect(payment.gateway_authority).toBe(TRACK_ID);
    expect(payment.client_platform).toBe('android');
    expect(calls).toHaveLength(1); // Android opens the gateway URL on-device; the API does not probe /start.
    expect(calls[0].url).toBe('https://gateway.zibal.ir/v1/request');
    expect(calls[0].body).toMatchObject({ merchant: MERCHANT, amount: 45000, orderId: payment.id });
    expect(calls[0].body.callbackUrl).toContain('/api/payments/callback/zibal?paymentId=');

    const callback = await request(server).get('/api/payments/callback/zibal')
      .query({ paymentId: payment.id, trackId: TRACK_ID, success: '1', status: '1', orderId: payment.id }).expect(303);
    const returned = new URL(callback.headers.location);
    expect(returned.protocol).toBe('pishkan:');
    expect(returned.host).toBe('payment');
    expect(returned.pathname).toBe('/return');
    expect(returned.searchParams.get('paymentId')).toBe(payment.id);
    expect(returned.searchParams.get('purpose')).toBe('invoice');
    expect(returned.searchParams.get('result')).toBe('confirmed');
    expect(returned.searchParams.get('requestId')).toBe(payment.request_id);
    expect(calls[1].url).toBe('https://gateway.zibal.ir/v1/verify');
    expect(calls[1].body).toEqual({ merchant: MERCHANT, trackId: Number(TRACK_ID) });
    expect((await one<any>('SELECT status FROM payments WHERE id=?', [payment.id])).status).toBe('confirmed');
    const mobileStatus = await request(server).get(`/api/accounting/my/payments/${payment.id}`).set('Cookie', customer.cookie).expect(200);
    expect(mobileStatus.body.data).toMatchObject({ id: payment.id, status: 'confirmed', purpose: 'invoice', amount: 45000 });
    await request(server).get(`/api/accounting/my/payments/${payment.id}`).set('Cookie', admin.cookie).expect(403);
    expect((await request(server).get(`/api/accounting/invoices/${invoiceId}`).set('Cookie', admin.cookie)).body.data.status).toBe('paid');
    await sandboxSettings();
  });

  it('resumes an existing Zibal payment for Android without probing the gateway from the API server', async () => {
    await zibalSettings();
    const resumeTrackId = 15966442233316;
    const calls = mockZibal({ request: { trackId: resumeTrackId, result: 100, message: 'success' } });
    const { invoiceId } = await createOnlineRequest(45200);
    const webStart = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(200);
    const androidResume = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'android' }).expect(200);

    expect(androidResume.body.data.paymentId).toBe(webStart.body.data.paymentId);
    expect(androidResume.body.data.reused).toBe(true);
    expect(androidResume.body.data.paymentUrl).toBe(`https://gateway.zibal.ir/start/${resumeTrackId}`);
    expect((await one<any>('SELECT client_platform FROM payments WHERE id=?', [webStart.body.data.paymentId])).client_platform).toBe('android');
    expect(calls.map((call) => call.url)).toEqual(['https://gateway.zibal.ir/v1/request']);
    await sandboxSettings();
  });

  it('recovers Zibal repeat verification (201) through inquiry before settling', async () => {
    await zibalSettings();
    const calls = mockZibal({
      request: { trackId: 15966442233313, result: 100, message: 'success' },
      verify: { result: 201, message: 'already verified' },
    });
    const { invoiceId } = await createOnlineRequest(46000);
    const started = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(200);
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.body.data.paymentId]);
    await request(server).get('/api/payments/callback/zibal')
      .query({ paymentId: payment.id, trackId: payment.gateway_authority, success: '1', orderId: payment.id }).expect(303);
    expect(calls[calls.length - 2].url).toBe('https://gateway.zibal.ir/v1/verify');
    expect(calls[calls.length - 1].url).toBe('https://gateway.zibal.ir/v1/inquiry');
    expect(calls[calls.length - 1].body).toEqual({ merchant: MERCHANT, trackId: 15966442233313 });
    expect((await one<any>('SELECT status FROM payments WHERE id=?', [payment.id])).status).toBe('confirmed');
    await sandboxSettings();
  });

  it('keeps a Zibal verification-in-progress result pending for safe retry', async () => {
    await zibalSettings();
    let verifyAttempt = 0;
    const calls = mockZibal({
      request: { trackId: 15966442233315, result: 100, message: 'success' },
      verify: ({ orderId, amount }: any) => ++verifyAttempt === 1
        ? { result: -1, message: 'verification in progress' }
        : { result: 100, status: 1, amount, refNumber: 789460, orderId, message: 'success' },
    });
    const { invoiceId } = await createOnlineRequest(46500);
    const started = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(200);
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.body.data.paymentId]);
    const paymentId = payment.id as string;
    await request(server).get('/api/payments/callback/zibal')
      .query({ paymentId, trackId: payment.gateway_authority, success: '1', orderId: paymentId }).expect(303);
    expect((await one<any>('SELECT status FROM payments WHERE id=?', [paymentId])).status).toBe('pending');
    await request(server).get('/api/payments/callback/zibal')
      .query({ paymentId, trackId: payment.gateway_authority, success: '1', orderId: paymentId }).expect(303);
    expect((await one<any>('SELECT status FROM payments WHERE id=?', [paymentId])).status).toBe('confirmed');
    await sandboxSettings();
  });

  it('uses server verification, not the callback success flag, to classify a cancellation', async () => {
    await zibalSettings();
    const calls = mockZibal({
      request: { trackId: 15966442233314, result: 100, message: 'success' },
      verify: { result: 202, status: 3, message: 'cancelled' },
    });
    const { invoiceId } = await createOnlineRequest(47000);
    const started = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(200);
    const payment = await one<any>('SELECT * FROM payments WHERE id=?', [started.body.data.paymentId]);
    await request(server).get('/api/payments/callback/zibal')
      .query({ paymentId: payment.id, trackId: payment.gateway_authority, success: '0', status: '3', orderId: payment.id }).expect(303);
    expect(calls.some((call) => call.url.endsWith('/v1/verify'))).toBe(true);
    expect((await one<any>('SELECT status FROM payments WHERE id=?', [payment.id])).status).toBe('failed');
    await sandboxSettings();
  });

  it('requires explicit choice when policy requests it and does not reserve a payment before selection', async () => {
    await zibalSettings({
      'payments.zarinpal.enabled': true,
      'payments.zarinpal.merchant_id': '12345678-1234-1234-1234-123456789abc',
      'payments.selection_mode': 'customer_choice',
    });
    const calls = mockZibal({});
    const { invoiceId } = await createOnlineRequest(48000);
    const choice = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'android' }).expect(200);
    expect(choice.body.data.selectionRequired).toBe(true);
    expect(choice.body.data.providers.map((provider: any) => provider.code)).toEqual(['zarinpal', 'zibal']);
    expect(await one<any>("SELECT COUNT(*) AS c FROM payments WHERE invoice_id=? AND status='pending'", [invoiceId])).toMatchObject({ c: 0 });
    expect(calls).toHaveLength(0);
    await sandboxSettings();
  });

  it('fails over only after a definite provider rejection, never after an ambiguous network error', async () => {
    await zibalSettings({
      'payments.zarinpal.enabled': true,
      'payments.zarinpal.merchant_id': '12345678-1234-1234-1234-123456789abc',
      'payments.zarinpal.sandbox': true,
    });
    const failoverFetch = vi.fn(async (url: any) => {
      const text = String(url);
      if (text.includes('/payment/request.json')) return new Response(JSON.stringify({ data: { code: 104 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (text.endsWith('/v1/request')) return new Response(JSON.stringify({ trackId: 15966442233312, result: 100 }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (text.includes('/start/')) return new Response(null, { status: 302, headers: { location: 'https://checkout.zibal.example/pay/secure' } });
      throw new Error(`unexpected gateway call: ${text}`);
    });
    vi.stubGlobal('fetch', failoverFetch);
    const { invoiceId } = await createOnlineRequest(49000);
    const started = await request(server).post(`/api/accounting/my/invoices/${invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(200);
    expect(started.body.data.provider).toBe('zibal');
    expect((await one<any>('SELECT gateway FROM payments WHERE id=?', [started.body.data.paymentId])).gateway).toBe('zibal');
    const attempts = await q<any>('SELECT provider, status FROM payment_callbacks WHERE payment_id=? AND event=\'start\' ORDER BY created_at', [started.body.data.paymentId]);
    expect(attempts.map((row) => row.provider)).toContain('zarinpal');
    expect(attempts.some((row) => row.provider === 'zarinpal' && row.status === 'rejected')).toBe(true);
    await sandboxSettings();

    await zibalSettings({
      'payments.zarinpal.enabled': true,
      'payments.zarinpal.merchant_id': '12345678-1234-1234-1234-123456789abc',
    });
    const uncertain = vi.fn(async (url: any) => {
      if (String(url).includes('/payment/request.json')) throw new Error('timeout after remote request');
      throw new Error(`should not attempt fallback: ${url}`);
    });
    vi.stubGlobal('fetch', uncertain);
    const another = await createOnlineRequest(50000);
    const failed = await request(server).post(`/api/accounting/my/invoices/${another.invoiceId}/pay`)
      .set('Cookie', customer.cookie).send({ clientPlatform: 'web' }).expect(400);
    expect(failed.body.error.message).toContain('نامشخص');
    expect(uncertain).toHaveBeenCalledTimes(1);
    await sandboxSettings();
  });
});
