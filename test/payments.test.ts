/** Payments, voids, refunds and balances (task 14). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { paymentStatusOf, REFUND_TRANSITIONS } from '../src/contracts/payments';
import type { RefundStatus } from '../src/contracts/enums';
import { admin, Browser, createHarness, type Harness } from './helpers';
import { newKey, placedOrder, withKey, type Shop } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { LOG_LEVEL: 'silent' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const ADMIN = 'http://localhost:3002';

const paymentBody = (orderId: string, amountPaise: number, extra: object = {}) => ({
  orderId,
  kind: 'advance',
  method: 'cash',
  amountPaise,
  receivedAt: new Date().toISOString(),
  ...extra,
});

function pay(owner: Browser, body: object, key = newKey()) {
  return owner.raw('post', '/admin/payments').set('X-CSRF-Token', owner.cookie('nat_admin_csrf')!).set('Origin', ADMIN).set('Idempotency-Key', key).send(body);
}

const ledger = async (s: Shop) => (await s.owner.get(`/admin/orders/${s.ref}/payments`)).body.data;

describe('payment status', () => {
  it('follows from the figures', () => {
    expect(paymentStatusOf(1000, 0, 0)).toBe('unpaid');
    expect(paymentStatusOf(1000, 400, 0)).toBe('partially_paid');
    expect(paymentStatusOf(1000, 1000, 0)).toBe('paid');
    expect(paymentStatusOf(1000, 1000, 300)).toBe('partially_refunded');
    expect(paymentStatusOf(1000, 1000, 1000)).toBe('refunded');
  });
});

describe('recording money', () => {
  it('adds an advance and a balance, keeps the order status, and shows the customer', async () => {
    const s = await placedOrder(harness);
    const first = await pay(s.owner, paymentBody(s.ref, 40_000));
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ totalPaise: s.totalPaise, paidPaise: 40_000, balancePaise: s.totalPaise - 40_000, paymentStatus: 'partially_paid' });
    const second = await pay(s.owner, paymentBody(s.ref, s.totalPaise - 40_000, { kind: 'balance', method: 'upi_offline', reference: 'UPI 1' }));
    expect(second.body.data).toMatchObject({ paidPaise: s.totalPaise, balancePaise: 0, paymentStatus: 'paid', canRecordPayment: false });
    const mine = (await s.b.browser.get(`/orders/${s.ref}`)).body.data;
    expect(mine).toMatchObject({ status: 'placed', paymentStatus: 'paid', paidPaise: s.totalPaise, balancePaise: 0 });
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'payment.recorded'")).toHaveLength(2);
    expect(await harness.sql("SELECT 1 FROM notifications WHERE type = 'payment_recorded'")).toHaveLength(2);
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'payment_recorded'")).toHaveLength(2);
  });

  it('refuses too much, bad input, a future date, and repeats a key only once', async () => {
    const s = await placedOrder(harness);
    expect((await pay(s.owner, paymentBody(s.ref, s.totalPaise + 1))).status).toBe(409);
    for (const bad of [paymentBody(s.ref, 0), paymentBody(s.ref, 10.5), paymentBody(s.ref, 100, { method: 'card' }), paymentBody(s.ref, 100, { receivedAt: new Date(Date.now() + 5 * 86_400_000).toISOString() })]) {
      expect((await pay(s.owner, bad)).status).toBe(400);
    }
    expect((await pay(s.owner, paymentBody('NAT-ORD-999999', 100))).status).toBe(404);
    expect((await s.owner.post('/admin/payments', paymentBody(s.ref, 100))).status).toBe(400);
    const body = paymentBody(s.ref, 100);
    const [a, b] = await Promise.all([pay(s.owner, body, 'one-payment-key'), pay(s.owner, body, 'one-payment-key')]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await ledger(s)).payments).toHaveLength(1);
    expect((await pay(s.owner, paymentBody(s.ref, 200), 'one-payment-key')).status).toBe(409);
  });

  it('never lets two payments at once pass the total', async () => {
    const s = await placedOrder(harness);
    const results = await Promise.all([1, 2, 3].map(() => pay(s.owner, paymentBody(s.ref, s.totalPaise))));
    expect(results.map((item) => item.status).sort()).toEqual([201, 409, 409]);
    expect((await ledger(s)).paidPaise).toBe(s.totalPaise);
  });

  it('voids a wrong entry with a reason, and never deletes it', async () => {
    const s = await placedOrder(harness);
    const made = (await pay(s.owner, paymentBody(s.ref, 50_000))).body.data;
    const id = made.payments[0].id;
    expect((await s.owner.post(`/admin/payments/${id}/void`, { reason: 'x' })).status).toBe(400);
    const voided = await s.owner.post(`/admin/payments/${id}/void`, { reason: 'Entered on the wrong order' });
    expect(voided.body.data).toMatchObject({ paidPaise: 0, paymentStatus: 'unpaid' });
    expect(voided.body.data.payments[0]).toMatchObject({ status: 'voided', voidReason: 'Entered on the wrong order' });
    expect((await s.owner.post(`/admin/payments/${id}/void`, { reason: 'Again please' })).status).toBe(409);
    await expect(harness.sql('DELETE FROM payments')).rejects.toThrow(/cannot be changed or removed/);
    expect(await harness.sql("SELECT reason FROM audit_logs WHERE action = 'payment.voided'")).toEqual([{ reason: 'Entered on the wrong order' }]);
  });

  it('is closed to visitors, customers, and requests without the CSRF token', async () => {
    const s = await placedOrder(harness);
    const visitor = new Browser(harness);
    expect((await visitor.get(`/admin/orders/${s.ref}/payments`)).status).toBe(401);
    expect((await s.b.browser.get(`/admin/orders/${s.ref}/payments`)).status).toBe(401);
    expect((await s.b.browser.post('/admin/payments', paymentBody(s.ref, 100))).status).toBe(401);
    expect((await s.b.browser.post('/admin/refunds', { orderId: s.ref, amountPaise: 1, reason: 'please' })).status).toBe(401);
    expect((await s.owner.raw('post', '/admin/payments').set('Origin', ADMIN).send(paymentBody(s.ref, 100))).status).toBe(403);
  });
});

describe('refunds', () => {
  it('stay within the money received and follow their status steps', async () => {
    const s = await placedOrder(harness);
    expect((await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: 100, reason: 'Loose thread' })).status).toBe(409);
    const paid = (await pay(s.owner, paymentBody(s.ref, s.totalPaise))).body.data;
    const refund = await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: 20_000, reason: 'Loose thread' });
    expect(refund.body.data).toMatchObject({ refundedPaise: 0, refundablePaise: s.totalPaise - 20_000, paymentStatus: 'paid' });
    expect((await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: s.totalPaise, reason: 'Too much' })).status).toBe(409);
    expect((await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: 100, reason: 'x' })).status).toBe(400);
    // Money with a refund against it cannot be voided.
    expect((await s.owner.post(`/admin/payments/${paid.payments[0].id}/void`, { reason: 'Mistake made' })).status).toBe(409);
    const id = refund.body.data.refunds[0].id;
    const done = await s.owner.patch(`/admin/refunds/${id}`, { status: 'processed', reason: 'Paid back by UPI', reference: 'UPI 2' });
    expect(done.body.data).toMatchObject({ refundedPaise: 20_000, paidPaise: s.totalPaise, paymentStatus: 'partially_refunded' });
    expect((await s.owner.patch(`/admin/refunds/${id}`, { status: 'rejected', reason: 'Too late now' })).status).toBe(409);
    expect((await s.owner.patch(`/admin/refunds/${id}`, { status: 'processed' })).status).toBe(400);
    const rest = await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: s.totalPaise - 20_000, status: 'processed', reason: 'Full refund agreed' });
    expect(rest.body.data).toMatchObject({ paymentStatus: 'refunded', refundablePaise: 0 });
    expect((await s.b.browser.get(`/orders/${s.ref}`)).body.data).toMatchObject({ refundedPaise: s.totalPaise, status: 'placed' });
  });

  it('allow exactly the listed status moves', async () => {
    const s = await placedOrder(harness);
    await pay(s.owner, paymentBody(s.ref, s.totalPaise));
    const made = (await s.owner.post('/admin/refunds', { orderId: s.ref, amountPaise: 100, reason: 'For the test' })).body.data;
    const id = made.refunds[0].id;
    for (const from of Object.keys(REFUND_TRANSITIONS) as RefundStatus[]) {
      for (const status of ['approved', 'processed', 'rejected'] as const) {
        await harness.sql('UPDATE refunds SET status = $1', [from]);
        const response = await s.owner.patch(`/admin/refunds/${id}`, { status, reason: 'Moving it on' });
        expect(response.status, `${from} -> ${status}`).toBe(REFUND_TRANSITIONS[from].includes(status) ? 200 : 409);
      }
    }
  });

  it('are opened by themselves when a paid order is cancelled, and no more money is taken', async () => {
    const s = await placedOrder(harness);
    await pay(s.owner, paymentBody(s.ref, 30_000));
    expect((await s.b.browser.post(`/orders/${s.ref}/cancel`, { reason: 'Changed my mind' })).status).toBe(200);
    const after = await ledger(s);
    expect(after).toMatchObject({ balancePaise: 0, canRecordPayment: false, refundablePaise: 0 });
    expect(after.refunds).toMatchObject([{ amountPaise: 30_000, status: 'pending' }]);
    expect((await pay(s.owner, paymentBody(s.ref, 100))).status).toBe(409);
  });

  it('keep the balance right when the delivery charge changes', async () => {
    const s = await placedOrder(harness);
    await pay(s.owner, paymentBody(s.ref, s.totalPaise));
    await s.owner.patch(`/admin/orders/${s.ref}/delivery`, { method: 'own', deliveryChargePaise: 25_000, reason: 'Wrong area' });
    expect(await ledger(s)).toMatchObject({ totalPaise: s.totalPaise + 10_000, balancePaise: 10_000, paymentStatus: 'partially_paid' });
    expect((await s.b.browser.get(`/orders/${s.ref}`)).body.data.paymentStatus).toBe('partially_paid');
  });
});

describe('materials and stock history', () => {
  const yarn = { name: 'Plum yarn', category: 'yarn', unit: 'kg', reorderAt: 2, costPerUnitPaise: 65_000 };

  it('keeps a register where every change is recorded and nothing goes below zero', async () => {
    const owner = (await admin(harness)).browser;
    const made = await owner.post('/admin/materials', yarn);
    expect(made.status).toBe(201);
    const id = made.body.data.materials[0].id;
    const move = (body: object) => owner.post(`/admin/materials/${id}/usage`, body);
    expect((await move({ kind: 'purchase', quantity: 5, costPaise: 350_000 })).body.data.materials[0]).toMatchObject({ onHand: 5, costPerUnitPaise: 70_000 });
    expect((await move({ kind: 'usage', quantity: 0.625 })).body.data.materials[0].onHand).toBe(4.375);
    expect((await move({ kind: 'usage', quantity: 10 })).status).toBe(409);
    expect((await move({ kind: 'usage', quantity: -1 })).status).toBe(400);
    expect((await move({ kind: 'purchase', quantity: 1 })).status).toBe(400);
    expect((await move({ kind: 'wastage', quantity: 1 })).status).toBe(400);
    expect((await move({ kind: 'usage', quantity: 1, orderRef: 'NAT-ORD-999999' })).status).toBe(400);
    const corrected = await move({ kind: 'correction', quantity: -0.375, note: 'Recounted the shelf' });
    expect(corrected.body.data.materials[0].onHand).toBe(4);
    expect(corrected.body.data.moves.map((item: { change: number }) => item.change)).toEqual([-0.375, -0.625, 5]);
    expect((await owner.patch(`/admin/materials/${id}`, { ...yarn, unit: 'm' })).status).toBe(409);
    expect((await owner.patch(`/admin/materials/${id}`, { ...yarn, name: 'Plum wool' })).body.data.materials[0].name).toBe('Plum wool');
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action LIKE 'material.%'")).toHaveLength(5);
  });

  it('links use to an order, lists stock movements, and is the admin’s alone', async () => {
    const s = await placedOrder(harness);
    const id = (await s.owner.post('/admin/materials', yarn)).body.data.materials[0].id;
    await s.owner.post(`/admin/materials/${id}/usage`, { kind: 'purchase', quantity: 2, costPaise: 100 });
    const used = await s.owner.post(`/admin/materials/${id}/usage`, { kind: 'usage', quantity: 1, orderRef: s.ref });
    expect(used.body.data.moves[0].orderRef).toBe(s.ref);
    const history = await s.owner.get(`/admin/inventory/movements?variantId=${s.variantId}`);
    expect(history.body.data[0]).toMatchObject({ kind: 'order', change: -1, orderRef: s.ref });
    expect(history.body.meta.pagination.totalItems).toBe(2);
    expect((await s.b.browser.get('/admin/materials')).status).toBe(401);
    expect((await new Browser(harness).get('/admin/inventory/movements')).status).toBe(401);
    expect((await withKey(s.b.browser, '/admin/materials', yarn, newKey())).status).toBe(401);
  });
});
