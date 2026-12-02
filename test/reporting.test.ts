/** Report totals against the records, the admin's customer screens and the audit log (task 18). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Browser, createHarness, type Harness } from './helpers';
import { buyer, deliver, newKey, newRequest, placedOrder, quotationInput, submit, type Shop } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { LOG_LEVEL: 'silent' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const ADMIN = 'http://localhost:3002';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const pay = (s: Shop, orderId: string, amountPaise: number, method = 'cash') =>
  s.owner
    .raw('post', '/admin/payments')
    .set('X-CSRF-Token', s.owner.cookie('nat_admin_csrf')!)
    .set('Origin', ADMIN)
    .set('Idempotency-Key', newKey())
    .send({ orderId, kind: 'advance', method, amountPaise, receivedAt: new Date().toISOString() });

/** A delivered shop order paid in full with a refund, a part-paid custom order and a cancelled order. */
async function books() {
  const s = await placedOrder(harness);
  await deliver(s.owner, s.ref);
  await pay(s, s.ref, s.totalPaise);
  await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: 10_000, status: 'processed', reason: 'Loose thread agreed' });
  const ref = (await submit(s.b, newRequest())).body.data.request.ref as string;
  await s.owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ amountPaise: 600_000, discountPaise: 50_000 }));
  await s.owner.post(`/admin/custom-orders/${ref}/quotations/1/send`);
  await s.b.browser.post(`/custom-orders/${ref}/quotations/1/accept`, { addressId: s.b.addressId });
  await pay(s, ref, 200_000, 'upi_offline');
  await s.b.browser.put('/cart/items', { variantId: s.variantId, quantity: 2 });
  const quote = (await s.b.browser.post('/checkout/quote', { addressId: s.b.addressId })).body.data;
  const third = await s.b.browser.raw('post', '/orders').set('X-CSRF-Token', s.b.browser.cookie('nat_csrf')!).set('Origin', 'http://localhost:3000').set('Idempotency-Key', newKey()).send({ addressId: s.b.addressId, quoteToken: quote.quoteToken, paymentMethod: 'cod' });
  await s.b.browser.post(`/orders/${third.body.data.ref}/cancel`, {});
  return { s, customRef: ref };
}

const summary = async (s: Shop, query = '') => (await s.owner.get(`/admin/reports/summary${query}`)).body.data;

describe('report totals', () => {
  it('match the orders, payments and refunds they come from', async () => {
    const { s } = await books();
    const all = await summary(s);
    const [truth] = await harness.sql<Record<string, string>>(
      `SELECT sum(total_paise) FILTER (WHERE status <> 'cancelled') AS sales,
              sum(discount_paise) FILTER (WHERE status <> 'cancelled') AS discount,
              sum(subtotal_paise + delivery_charge_paise) FILTER (WHERE status <> 'cancelled') AS gross,
              sum(greatest(total_paise - paid_paise, 0)) FILTER (WHERE status <> 'cancelled') AS outstanding,
              (SELECT sum(amount_paise) FROM payments WHERE status = 'recorded') AS collected,
              (SELECT sum(amount_paise) FROM refunds WHERE status = 'processed') AS refunded
       FROM orders`,
    );
    expect(all).toMatchObject({
      orders: 3,
      salesPaise: Number(truth!.sales),
      discountPaise: Number(truth!.discount),
      grossPaise: Number(truth!.gross),
      outstandingPaise: Number(truth!.outstanding),
      collectedPaise: Number(truth!.collected),
      refundedPaise: Number(truth!.refunded),
    });
    expect(all.salesPaise).toBe(s.totalPaise + 550_000);
    expect(all.outstandingPaise).toBe(350_000);
    expect(all.grossPaise - all.discountPaise).toBe(all.salesPaise);
    expect(all.byStatus).toMatchObject({ delivered: 1, placed: 1, cancelled: 1 });
    expect(all.byMethod).toEqual([{ method: 'upi_offline', paise: 200_000 }, { method: 'cash', paise: s.totalPaise }].sort((a, b) => b.paise - a.paise));
    expect(all.months).toHaveLength(1);
    expect(all.months[0]).toMatchObject({ orders: 2, salesPaise: all.salesPaise });
    expect(all.bestSellers.map((row: { product: string }) => row.product)).toContain('Plum Coaster');
  });

  it('filter by day and order type', async () => {
    const { s } = await books();
    const custom = await summary(s, '?type=custom');
    expect(custom).toMatchObject({ orders: 1, salesPaise: 550_000, collectedPaise: 200_000, refundedPaise: 0, discountPaise: 50_000 });
    const regular = await summary(s, '?type=regular');
    expect(regular).toMatchObject({ orders: 2, salesPaise: s.totalPaise, collectedPaise: s.totalPaise, refundedPaise: 10_000, outstandingPaise: 0 });
    expect(await summary(s, `?from=${today()}&to=${today()}`)).toMatchObject({ orders: 3 });
    expect(await summary(s, '?from=2020-01-01&to=2020-12-31')).toMatchObject({ orders: 0, salesPaise: 0, collectedPaise: 0, months: [] });
    expect((await s.owner.get('/admin/reports/summary?from=yesterday')).status).toBe(400);
    expect((await s.owner.get('/admin/reports/orders')).body.data).toHaveLength(3);
    expect((await s.owner.get('/admin/reports/best-sellers')).body.data.length).toBeGreaterThan(0);
    expect((await s.owner.get('/admin/reports/sales-monthly')).body.data).toHaveLength(1);
    expect((await s.owner.get('/admin/reports/payments-summary')).body.data.collectedPaise).toBe(s.totalPaise + 200_000);
  });

  it('count what waits for the admin and total each customer, for the admin only', async () => {
    const { s } = await books();
    expect((await s.owner.get('/admin/reports/attention')).body.data).toMatchObject({ newOrders: 1, openRequests: 0, pendingReviews: 0 });
    const totals = (await s.owner.get('/admin/reports/customers')).body.data;
    expect(totals).toMatchObject([{ userId: s.b.user.id, orders: 2, requests: 1, duePaise: 350_000, spentPaise: s.totalPaise + 200_000 - 10_000 }]);
    for (const path of ['/admin/reports/summary', '/admin/reports/attention', '/admin/reports/orders', '/admin/audit-logs', '/admin/customers']) {
      expect((await s.b.browser.get(path)).status, path).toBe(401);
      expect((await new Browser(harness).get(path)).status, path).toBe(401);
    }
  });
});

describe('customers', () => {
  it('are listed and searched, can be disabled with a reason, enabled and sent a reset link', async () => {
    const { s } = await books();
    const other = await buyer(harness);
    const list = await s.owner.get('/admin/customers');
    expect(list.body.data).toHaveLength(2);
    expect(JSON.stringify(list.body.data)).not.toMatch(/password_hash|passwordHash/);
    expect((await s.owner.get(`/admin/customers?q=${other.details.email}`)).body.data).toHaveLength(1);
    const one = (await s.owner.get(`/admin/customers/${s.b.user.id}`)).body.data;
    expect(one).toMatchObject({ status: 'active', addresses: [{ pinCode: '530001' }] });
    expect(one.lastSeenAt).toBeTruthy();

    expect((await s.owner.patch(`/admin/customers/${s.b.user.id}/status`, { status: 'disabled', reason: 'no' })).status).toBe(400);
    const off = await s.owner.patch(`/admin/customers/${s.b.user.id}/status`, { status: 'disabled', reason: 'Asked by the owner' });
    expect(off.body.data.status).toBe('disabled');
    expect((await s.b.browser.get('/orders')).status).toBe(401);
    expect((await new Browser(harness).post('/auth/login', { mobile: s.b.details.mobile, password: s.b.details.password })).status).toBe(401);
    expect((await s.owner.patch(`/admin/customers/${s.b.user.id}/status`, { status: 'disabled', reason: 'Again please' })).status).toBe(409);
    expect((await s.owner.post(`/admin/customers/${s.b.user.id}/reset-password`, { reason: 'They asked' })).status).toBe(409);
    await s.owner.patch(`/admin/customers/${s.b.user.id}/status`, { status: 'active', reason: 'Sorted out' });
    expect((await s.owner.post(`/admin/customers/${s.b.user.id}/reset-password`, { reason: 'They asked' })).status).toBe(200);
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'password_reset'")).toHaveLength(1);
    expect((await s.owner.get(`/admin/customers/${s.ownerId}`)).status).toBe(404);
    expect((await s.owner.delete(`/admin/customers/${s.b.user.id}`)).status).toBe(404);
    expect((await other.browser.patch(`/admin/customers/${s.b.user.id}/status`, { status: 'disabled', reason: 'Not allowed' })).status).toBe(401);

    const log = await s.owner.get('/admin/audit-logs?pageSize=200');
    const actions = log.body.data.map((item: { action: string }) => item.action);
    expect(actions).toEqual(expect.arrayContaining(['customer.disabled', 'customer.enabled', 'customer.reset_sent', 'payment.recorded', 'refund.recorded']));
    const refund = log.body.data.find((item: { action: string }) => item.action === 'refund.recorded');
    expect(refund).toMatchObject({ target: s.ref, reason: 'Loose thread agreed', actor: 'Shop Owner' });
    expect(JSON.stringify(log.body.data)).not.toMatch(/Beach Road|9876543210/);
    expect((await s.owner.get('/admin/audit-logs?entityType=user')).body.data.every((item: { target: string }) => item.target.length > 0)).toBe(true);
    await expect(harness.sql('DELETE FROM audit_logs')).rejects.toThrow(/cannot be changed or removed/);
  });
});
