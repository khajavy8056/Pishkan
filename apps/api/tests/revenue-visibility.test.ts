import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { adminSession, app, customerSession } from './helpers.js';
import { run } from '../src/db/index.js';
import { confirmPayment, createInvoice, createPayment, financeSummary } from '../src/modules/accounting/service.js';

/**
 * The number the owner checks first: «درآمد کل سیستم» on the admin dashboard
 * and the revenue line of the accounting report. Both must move together and
 * only for money that is actually in: a confirmed, non-topup, service payment.
 * Everything else the ledger happily stores — pending gateway attempts,
 * wallet top-ups, pass-through organization fees — must stay out of revenue.
 */
async function createInvoiceForCustomer(admin: any) {
  const server = await app();
  const customer = await customerSession();
  const me = await request(server).get('/api/auth/me').set('Cookie', customer.cookie);
  const invoice = await request(server)
    .post('/api/accounting/invoices')
    .set('Cookie', admin.cookie)
    .send({
      customerId: me.body.data.id,
      title: 'فاکتور تست درآمد',
      items: [{ title: 'خدمت تست', qty: 1, unitPrice: 750000 }],
    });
  expect(invoice.status).toBe(201);
  return { invoice: invoice.body.data, customerId: me.body.data.id };
}

describe('revenue visibility', () => {
  it('dashboard and report revenue count confirmed service payments only', async () => {
    const server = await app();
    const admin = await adminSession();
    const actor = { id: 'system', name: 'revenue-visibility-test' };

    const dashboardBefore = await request(server).get('/api/dashboard/summary').set('Cookie', admin.cookie).expect(200);
    const reportBefore = await request(server).get('/api/accounting/reports/summary').set('Cookie', admin.cookie).expect(200);
    const dashBefore = Number(dashboardBefore.body.data.finance?.revenue ?? 0);
    const reportBeforeRevenue = Number(reportBefore.body.data.summary.revenue);
    // Both screens read the same ledger — one number, two doors.
    expect(dashBefore).toBe(reportBeforeRevenue);

    const { invoice, customerId } = await createInvoiceForCustomer(admin);

    // 1. Pending gateway attempt on its own invoice: money not in yet →
    //    revenue untouched (and the reservation rule keeps it off invoice A).
    const pendingInvoice = await request(server)
      .post('/api/accounting/invoices')
      .set('Cookie', admin.cookie)
      .send({ customerId, title: 'فاکتور پرداخت معلق', items: [{ title: 'خدمت معلق', qty: 1, unitPrice: 250000 }] });
    expect(pendingInvoice.status).toBe(201);
    await createPayment({ customerId, invoiceId: pendingInvoice.body.data.id, amount: 250000, method: 'online', gateway: 'zarinpal', status: 'pending' }, actor);

    // 2. Wallet top-up: customer custody, never office revenue.
    await run(
      `INSERT INTO wallets (id, customer_id, currency, balance, status, created_at, updated_at)
       VALUES (?, ?, 'IRR', 0, 'active', ?, ?)`,
      [`wal-rev-${customerId}`, customerId, new Date().toISOString(), new Date().toISOString()],
    );
    await createPayment({ customerId, amount: 500000, method: 'online', gateway: 'zarinpal', status: 'confirmed', purpose: 'wallet_topup', walletId: `wal-rev-${customerId}` }, actor);

    let dashboard = await request(server).get('/api/dashboard/summary').set('Cookie', admin.cookie).expect(200);
    expect(Number(dashboard.body.data.finance.revenue)).toBe(dashBefore);

    // 3. Verified settlement → revenue grows by exactly the payment.
    const payment = await createPayment({ customerId, invoiceId: invoice.id, amount: 750000, method: 'online', gateway: 'zarinpal', status: 'pending' }, actor);
    await confirmPayment(payment.id, actor, 'GW-REV-1');

    dashboard = await request(server).get('/api/dashboard/summary').set('Cookie', admin.cookie).expect(200);
    const report = await request(server).get('/api/accounting/reports/summary').set('Cookie', admin.cookie).expect(200);
    expect(Number(dashboard.body.data.finance.revenue)).toBe(dashBefore + 750000);
    expect(Number(report.body.data.summary.revenue)).toBe(reportBeforeRevenue + 750000);
    expect(Number(dashboard.body.data.finance.paymentsCount)).toBeGreaterThanOrEqual(1);

    // 4. The direct service function agrees with both HTTP surfaces.
    const summary = await financeSummary({});
    expect(Number(summary.revenue)).toBe(dashBefore + 750000);

    // 5. An organization (pass-through) fee is not revenue either.
    const externalInvoice = await createInvoice({
      customerId, title: 'هزینه سازمانی', purpose: 'external_cost',
      items: [{ title: 'هزینه', qty: 1, unitPrice: 100000 }],
    });
    const externalPayment = await createPayment({ customerId, invoiceId: externalInvoice.id, amount: 100000, method: 'online', gateway: 'zarinpal', status: 'pending' }, actor);
    await confirmPayment(externalPayment.id, actor, 'GW-REV-2');
    const afterExternal = await financeSummary({});
    expect(Number(afterExternal.revenue)).toBe(dashBefore + 750000);
    expect(Number(afterExternal.externalCostReceived)).toBe(100000);
  });
});
