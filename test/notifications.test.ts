/** Customer notifications, order emails, the email log with manual retry, receipts and the stock alert (task 15). */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailMessage, EmailTransport } from '../src/core/email/transport';
import { Browser, createHarness, type Harness } from './helpers';
import { buyer, deliver, placedOrder } from './work';

let failing = false;
const sent: EmailMessage[] = [];
const transport: EmailTransport = {
  async send(message) {
    if (failing) throw new Error(`550 mailbox ${message.to} unavailable`);
    sent.push(message);
  },
};

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({ emailTransport: transport, pollingIntervalSeconds: 0.5 }, { LOG_LEVEL: 'silent', ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com' });
  await harness.services.startJobs();
});
beforeEach(async () => {
  failing = false;
  await harness.reset();
  sent.length = 0;
});
afterAll(() => harness.close());

const ADMIN = 'http://localhost:3002';

describe('customer notifications', () => {
  it('tell the customer about each step, count the unread ones and can be marked as read', async () => {
    const s = await placedOrder(harness);
    await deliver(s.owner, s.ref);
    expect((await s.b.browser.get('/notifications/unread-count')).body.data).toEqual({ unread: 5 });
    const list = await s.b.browser.get('/notifications');
    expect(list.body.data.map((item: { title: string }) => item.title)).toEqual(['Delivered', 'Ready for delivery', 'Order confirmed', 'Payment received', 'Order placed']);
    expect(list.body.data[0]).toMatchObject({ linkPath: `/account/orders/${s.ref}`, readAt: null });
    // No address or phone number in what is kept for the list.
    expect(JSON.stringify(list.body.data)).not.toMatch(/Beach Road|9876543210/);

    const first = list.body.data[0].id;
    expect((await s.b.browser.post(`/notifications/${first}/read`)).status).toBe(204);
    expect((await s.b.browser.post(`/notifications/${first}/read`)).status).toBe(204);
    expect((await s.b.browser.get('/notifications/unread-count')).body.data.unread).toBe(4);
    expect((await s.b.browser.post('/notifications/read-all')).status).toBe(204);
    expect((await s.b.browser.get('/notifications/unread-count')).body.data.unread).toBe(0);

    const other = await buyer(harness);
    expect((await other.browser.get('/notifications')).body.data).toEqual([]);
    expect((await other.browser.post(`/notifications/${first}/read`)).status).toBe(404);
    expect((await other.browser.post('/notifications/not-an-id/read')).status).toBe(404);
    expect((await new Browser(harness).get('/notifications')).status).toBe(401);
    expect((await s.owner.get('/notifications')).status).toBe(401);
    await expect.poll(() => sent.filter((mail) => mail.subject.startsWith('Delivered')).length, { timeout: 15_000 }).toBe(1);
    expect(sent.filter((mail) => mail.subject.startsWith('Order confirmed'))).toHaveLength(1);
  });
});

describe('the email log', () => {
  it('shows what failed with a shortened address, and the admin can send it again', async () => {
    failing = true;
    const s = await placedOrder(harness);
    const row = async () => (await harness.sql<{ id: string; attempts: number; status: string }>("SELECT id, attempts, status FROM email_deliveries WHERE template = 'order_placed'"))[0]!;
    await expect.poll(async () => (await row()).attempts, { timeout: 15_000 }).toBe(1);
    const { id } = await row();
    // As if every retry had been used up.
    await harness.sql("UPDATE email_deliveries SET status = 'failed', attempts = 6 WHERE id = $1", [id]);
    await harness.sql("DELETE FROM pgboss.job WHERE name = 'email.send'");

    const log = await s.owner.get('/admin/email-deliveries?status=failed');
    expect(log.body.data).toHaveLength(1);
    expect(log.body.data[0]).toMatchObject({ template: 'order_placed', status: 'failed', canRetry: true, relatedRef: s.ref });
    expect(log.body.data[0].to).toContain('•••@example.com');
    expect(log.body.data[0].to).not.toBe(s.b.details.email);
    expect(log.body.data[0].error).not.toContain(s.b.details.email);

    failing = false;
    const again = await s.owner.post(`/admin/email-deliveries/${id}/retry`);
    expect(again.status).toBe(200);
    await expect.poll(async () => (await row()).status, { timeout: 15_000 }).toBe('sent');
    expect(await harness.sql('SELECT sealed_payload FROM email_deliveries WHERE id = $1', [id])).toEqual([{ sealed_payload: null }]);
    expect((await s.owner.post(`/admin/email-deliveries/${id}/retry`)).status).toBe(409);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'email.retried'")).toHaveLength(1);

    expect((await s.b.browser.get('/admin/email-deliveries')).status).toBe(401);
    expect((await new Browser(harness).get('/admin/email-deliveries')).status).toBe(401);
    expect((await s.owner.raw('post', `/admin/email-deliveries/${id}/retry`).set('Origin', ADMIN)).status).toBe(403);
    expect((await s.owner.post('/admin/email-deliveries/00000000-0000-4000-8000-000000000000/retry')).status).toBe(404);
  });
});

describe('receipts', () => {
  const download = (url: string) =>
    request(harness.app)
      .get(url)
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });

  it('are private PDF files that only the owner and the admin can ask for, remade when the money changes', async () => {
    const s = await placedOrder(harness);
    const first = await s.b.browser.get(`/orders/${s.ref}/receipt`);
    expect(first.status).toBe(200);
    expect(first.body.data.url).toContain('/api/v1/files/local-download/');
    const file = await download(first.body.data.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.headers['cache-control']).toContain('no-store');
    expect((file.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    expect((await s.owner.get(`/admin/orders/${s.ref}/receipt`)).status).toBe(200);
    const other = await buyer(harness);
    expect((await other.browser.get(`/orders/${s.ref}/receipt`)).status).toBe(404);
    expect((await new Browser(harness).get(`/orders/${s.ref}/receipt`)).status).toBe(401);
    expect((await s.b.browser.get(`/admin/orders/${s.ref}/receipt`)).status).toBe(401);
    expect((await s.owner.get('/admin/orders/NAT-ORD-999999/receipt')).status).toBe(404);

    await s.owner
      .raw('post', '/admin/payments')
      .set('X-CSRF-Token', s.owner.cookie('nat_admin_csrf')!)
      .set('Origin', ADMIN)
      .set('Idempotency-Key', 'receipt-payment-1')
      .send({ orderId: s.ref, kind: 'balance', method: 'cash', amountPaise: 1000, receivedAt: new Date().toISOString() });
    const second = (await download((await s.b.browser.get(`/orders/${s.ref}/receipt`)).body.data.url)).body as Buffer;
    expect(second.length).not.toBe(0);
    expect(second.equals(file.body as Buffer)).toBe(false);
  });
});

describe('the daily stock alert', () => {
  it('lists what is low, and sends nothing when nothing is', async () => {
    const s = await placedOrder(harness);
    expect(await harness.services.sendStockDigest()).toBe(false);
    await s.owner.post(`/admin/inventory/${s.variantId}/adjust`, { kind: 'damaged', change: -4, reason: 'Water damage in store' });
    expect(await harness.services.sendStockDigest()).toBe(true);
    await expect.poll(() => sent.find((mail) => mail.subject.startsWith('Low stock'))?.text ?? '', { timeout: 15_000 }).toContain('Plum Coaster (Plum): sold out');
  });
});
