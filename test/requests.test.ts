/** Custom and bulk requests, quotations and the custom orders made from them (task 13). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_REQUEST_MOVES, REQUEST_STATUSES } from '../src/contracts/requests';
import { admin, Browser, createHarness, type Harness } from './helpers';
import { buyer, inDays, newRequest, privateFile, quotationInput, submit, WEB, settle } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com', LOG_LEVEL: 'silent' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const emails = (template: string) => harness.sql<{ to_email: string; subject: string }>('SELECT to_email, subject FROM email_deliveries WHERE template = $1', [template]);
const ordersFor = (ref: string) => harness.sql<{ id: string; type: string; total_paise: number; status: string }>('SELECT id, type, total_paise, status FROM orders WHERE ref = $1', [ref]);

/** A submitted request with a sent quotation. */
async function quoted(amountPaise = 1_200_000, discountPaise = 100_000) {
  const owner = await admin(harness);
  await owner.browser.post('/admin/service-areas', { pinCode: '530001', city: 'Visakhapatnam', chargePaise: 15_000 });
  const b = await buyer(harness);
  const made = (await submit(b, newRequest())).body.data;
  const ref = made.request.ref as string;
  await owner.browser.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ amountPaise, discountPaise }));
  await owner.browser.post(`/admin/custom-orders/${ref}/quotations/1/send`);
  return { owner: owner.browser, ownerId: owner.id, b, ref };
}

const accept = (b: Awaited<ReturnType<typeof buyer>>, ref: string, version = 1) =>
  b.browser.post(`/custom-orders/${ref}/quotations/${version}/accept`, { addressId: b.addressId });

describe('sending a request', () => {
  it('saves it with private photos, a reference, history, emails and a notice', async () => {
    const b = await buyer(harness);
    const photo = await privateFile(harness, b.user.id, 'request');
    const response = await submit(b, newRequest({ attachmentFileIds: [photo], namesOrMessages: 'Bruno' }));
    expect(response.status).toBe(201);
    const data = response.body.data;
    expect(data.request).toMatchObject({ ref: 'NAT-CUS-000001', kind: 'custom', status: 'submitted', quantity: 1, namesOrMessages: 'Bruno', orderId: null });
    expect(data.request.attachments).toHaveLength(1);
    expect(data.request.attachments[0].url).toContain('/api/v1/files/local-download/');
    expect(data.canWithdraw).toBe(true);
    expect(await emails('request_received')).toHaveLength(1);
    expect((await emails('request_received_admin'))[0]!.to_email).toBe('shop-alerts@example.com');
    expect(await harness.sql('SELECT 1 FROM notifications WHERE user_id = $1', [b.user.id])).toHaveLength(1);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'request.submitted'")).toHaveLength(1);
    const list = await b.browser.get('/custom-orders');
    expect(list.body.data[0]).toMatchObject({ ref: 'NAT-CUS-000001', orderStatus: null });
    expect(list.body.meta.pagination.totalItems).toBe(1);
  });

  it('is accepted from a customer whose PIN code is not served (D10)', async () => {
    const b = await buyer(harness, '110001');
    expect((await submit(b, newRequest({ kind: 'bulk', quantity: 40 }))).status).toBe(201);
  });

  it('answers a repeated submit with the same request, and refuses the key for another', async () => {
    const b = await buyer(harness);
    const input = newRequest();
    const first = await submit(b, input, 'same-key-000001');
    const again = await submit(b, input, 'same-key-000001');
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.data.request.ref).toBe(first.body.data.request.ref);
    expect((await submit(b, newRequest({ quantity: 2 }), 'same-key-000001')).body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await harness.sql('SELECT 1 FROM custom_requests')).toHaveLength(1);
  });

  it('refuses bad input and photos that are not the customer’s own ready pictures', async () => {
    const b = await buyer(harness);
    const other = await buyer(harness);
    const theirs = await privateFile(harness, other.user.id, 'request');
    const review = await privateFile(harness, b.user.id, 'review');
    const pending = await privateFile(harness, b.user.id, 'request', 'pending');
    const six = await Promise.all(Array.from({ length: 6 }, () => privateFile(harness, b.user.id, 'request')));
    const bad = [
      newRequest({ description: 'short' }),
      newRequest({ quantity: 0 }),
      newRequest({ contactPhone: '123' }),
      newRequest({ neededByDate: '2020-01-01' }),
      newRequest({ attachmentFileIds: six }),
      newRequest({ attachmentFileIds: [theirs] }),
      newRequest({ attachmentFileIds: [review] }),
      newRequest({ attachmentFileIds: [pending] }),
      newRequest({ productId: '00000000-0000-4000-8000-000000000000' }),
      newRequest({ collectionId: '00000000-0000-4000-8000-000000000000' }),
    ];
    for (const input of bad) {
      const response = await submit(b, input);
      expect(response.status, JSON.stringify(input)).toBe(400);
    }
    harness.freshApp();
    const missingKey = await b.browser.post('/custom-orders', newRequest());
    expect(missingKey.status).toBe(400);
    expect(await harness.sql('SELECT 1 FROM custom_requests')).toHaveLength(0);
  });

  it('is limited to ten an hour for each customer', async () => {
    const b = await buyer(harness);
    for (let i = 0; i < 10; i += 1) expect((await submit(b, newRequest())).status).toBe(201);
    expect((await submit(b, newRequest())).status).toBe(429);
  });

  it('is closed to visitors, the admin session, missing CSRF and other customers', async () => {
    const b = await buyer(harness);
    const photo = await privateFile(harness, b.user.id, 'request');
    const ref = (await submit(b, newRequest({ attachmentFileIds: [photo] }))).body.data.request.ref;
    const visitor = new Browser(harness);
    expect((await visitor.get('/custom-orders')).status).toBe(401);
    expect((await visitor.get(`/custom-orders/${ref}`)).status).toBe(401);
    expect((await visitor.get('/admin/custom-orders')).status).toBe(401);
    expect((await b.browser.get('/admin/custom-orders')).status).toBe(401);
    expect((await b.browser.raw('post', `/custom-orders/${ref}/withdraw`).set('Origin', WEB).send({})).status).toBe(403);
    const owner = await admin(harness);
    expect((await owner.browser.get('/custom-orders')).status).toBe(401);

    const other = await buyer(harness);
    expect((await other.browser.get('/custom-orders')).body.data).toEqual([]);
    expect((await other.browser.get(`/custom-orders/${ref}`)).status).toBe(404);
    expect((await other.browser.post(`/custom-orders/${ref}/messages`, { body: 'hello' })).status).toBe(404);
    expect((await other.browser.post(`/custom-orders/${ref}/withdraw`, {})).status).toBe(404);
    expect((await other.browser.post(`/custom-orders/${ref}/quotations/1/accept`, { addressId: other.addressId })).status).toBe(404);
    expect((await other.browser.get(`/files/${photo}/url`)).status).toBe(404);
    expect((await visitor.get(`/files/${photo}/url`)).status).toBe(401);
    expect((await b.browser.get(`/files/${photo}/url`)).status).toBe(200);
    expect((await owner.browser.get(`/admin/files/${photo}/url`)).status).toBe(200);
  });
});

describe('quotations', () => {
  it('stay hidden as drafts, cannot change once sent, and are replaced by a new version', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const ref = (await submit(b, newRequest())).body.data.request.ref;
    const draft = await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput());
    expect(draft.status).toBe(201);
    expect(draft.body.data.quotations[0]).toMatchObject({ version: 1, status: 'draft' });
    const hidden = (await b.browser.get(`/custom-orders/${ref}`)).body.data;
    expect(hidden.quotations).toEqual([]);
    expect(hidden.request.latestQuotation).toBeNull();
    expect((await accept(b, ref)).status).toBe(404);
    expect((await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput())).status).toBe(409);
    expect((await owner.patch(`/admin/custom-orders/${ref}/quotations/1`, quotationInput({ amountPaise: 900_000 }))).body.data.quotations[0].amountPaise).toBe(900_000);

    const sent = await owner.post(`/admin/custom-orders/${ref}/quotations/1/send`);
    expect(sent.body.data).toMatchObject({ status: 'quoted' });
    expect(await emails('quotation_sent')).toHaveLength(1);
    expect((await owner.patch(`/admin/custom-orders/${ref}/quotations/1`, quotationInput({ amountPaise: 1 }))).status).toBe(400);
    expect((await owner.patch(`/admin/custom-orders/${ref}/quotations/1`, quotationInput())).status).toBe(409);
    expect((await owner.post(`/admin/custom-orders/${ref}/quotations/1/send`)).status).toBe(409);
    // The database refuses too, even for the owner of the tables.
    await expect(harness.sql('UPDATE quotation_versions SET amount_paise = 1')).rejects.toThrow(/cannot be edited/);

    await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ amountPaise: 800_000 }));
    // A new draft does not take the open offer away.
    expect((await b.browser.get(`/custom-orders/${ref}`)).body.data.request.latestQuotation.version).toBe(1);
    await owner.post(`/admin/custom-orders/${ref}/quotations/2/send`);
    const seen = (await b.browser.get(`/custom-orders/${ref}`)).body.data;
    expect(seen.quotations.map((item: { version: number; status: string }) => [item.version, item.status])).toEqual([[2, 'sent'], [1, 'superseded']]);
    const old = await accept(b, ref, 1);
    expect(old.status).toBe(409);
    expect((await accept(b, ref, 2)).status).toBe(200);
  });

  it('refuses bad quotations and unknown versions', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const ref = (await submit(b, newRequest())).body.data.request.ref;
    for (const input of [
      quotationInput({ amountPaise: 0 }),
      quotationInput({ discountPaise: 1_200_000 }),
      quotationInput({ description: 'x' }),
      quotationInput({ validUntil: inDays(-1) }),
      quotationInput({ validUntil: 'soon' }),
    ]) {
      expect((await owner.post(`/admin/custom-orders/${ref}/quotations`, input)).status).toBe(400);
    }
    expect((await owner.post(`/admin/custom-orders/${ref}/quotations/7/send`)).status).toBe(404);
    expect((await owner.get('/admin/custom-orders/NAT-CUS-999999')).status).toBe(404);
    expect((await b.browser.post(`/admin/custom-orders/${ref}/quotations`, quotationInput())).status).toBe(401);
  });

  it('turn into one custom order with the same number when accepted, even if accepted twice at once', async () => {
    const { b, ref, owner } = await quoted();
    const [one, two] = await Promise.all([accept(b, ref), accept(b, ref)]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    const orders = await ordersFor(ref);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ type: 'custom', total_paise: 1_100_000, status: 'placed' });
    const detail = (await b.browser.get(`/custom-orders/${ref}`)).body.data;
    expect(detail.request).toMatchObject({ status: 'accepted', orderId: orders[0]!.id });
    expect(detail.order).toMatchObject({ ref, type: 'custom', balancePaise: 1_100_000, paidPaise: 0, canCustomerCancel: false });
    expect(detail.order.pricing).toMatchObject({ subtotalPaise: 1_200_000, discountPaise: 100_000, totalPaise: 1_100_000 });
    expect(detail.canWithdraw).toBe(false);
    expect((await accept(b, ref)).status).toBe(409);
    expect((await b.browser.post(`/custom-orders/${ref}/withdraw`, {})).body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
    expect((await b.browser.post(`/custom-orders/${ref}/quotations/1/reject`, {})).status).toBe(409);
    // Custom orders never mix into the shop orders, and the customer cannot cancel them there (D5, D15).
    expect((await b.browser.get('/orders')).body.data).toEqual([]);
    expect((await b.browser.post(`/orders/${ref}/cancel`, {})).status).toBe(404);
    expect((await owner.get('/admin/orders?type=custom')).body.data).toHaveLength(1);
    expect((await owner.get(`/admin/custom-orders/${ref}`)).body.data.orderRef).toBe(ref);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'quotation.accepted'")).toHaveLength(1);
  });

  it('need one of the customer’s own addresses to accept', async () => {
    const { b, ref } = await quoted();
    const other = await buyer(harness);
    expect((await b.browser.post(`/custom-orders/${ref}/quotations/1/accept`, { addressId: other.addressId })).status).toBe(404);
    expect((await b.browser.post(`/custom-orders/${ref}/quotations/1/accept`, {})).status).toBe(400);
    expect(await ordersFor(ref)).toHaveLength(0);
  });

  it('expire by themselves: the old price cannot be accepted, and the admin may reopen', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const ref = (await submit(b, newRequest())).body.data.request.ref;
    await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ validUntil: new Date(Date.now() + 1200).toISOString() }));
    await owner.post(`/admin/custom-orders/${ref}/quotations/1/send`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const late = await accept(b, ref);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('QUOTATION_EXPIRED');
    const seen = (await b.browser.get(`/custom-orders/${ref}`)).body.data;
    expect([seen.request.status, seen.quotations[0].status]).toEqual(['expired', 'expired']);
    expect(await emails('quotation_expired')).toHaveLength(1);
    expect(await harness.services.expireQuotations()).toBe(0);
    await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput());
    await owner.post(`/admin/custom-orders/${ref}/quotations/2/send`);
    expect((await accept(b, ref, 2)).status).toBe(200);
  });

  it('are closed by the hourly job, once', async () => {
    const { b, ref } = await quoted();
    expect(await harness.services.expireQuotations()).toBe(0);
    expect(await harness.services.expireQuotations(new Date(Date.now() + 30 * 86_400_000))).toBe(1);
    expect(await harness.services.expireQuotations(new Date(Date.now() + 30 * 86_400_000))).toBe(0);
    expect((await b.browser.get(`/custom-orders/${ref}`)).body.data.request.status).toBe('expired');
  });

  it('can be rejected, and withdrawn before acceptance', async () => {
    const { owner, b, ref } = await quoted();
    const rejected = await b.browser.post(`/custom-orders/${ref}/quotations/1/reject`, { reason: 'Over my budget' });
    expect(rejected.body.data.request.status).toBe('rejected');
    expect((await accept(b, ref)).status).toBe(409);
    expect((await emails('quotation_response_admin'))[0]!.subject).toContain('rejected');
    await owner.post(`/admin/custom-orders/${ref}/status`, { toStatus: 'under_review' });
    await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ amountPaise: 500_000 }));
    await owner.post(`/admin/custom-orders/${ref}/quotations/2/send`);
    const gone = await b.browser.post(`/custom-orders/${ref}/withdraw`, { reason: 'Changed plans' });
    expect(gone.body.data.request.status).toBe('withdrawn');
    expect(gone.body.data.quotations[0].status).toBe('superseded');
    expect((await accept(b, ref, 2)).status).toBe(409);
    expect((await b.browser.post(`/custom-orders/${ref}/withdraw`, {})).status).toBe(409);
    expect((await owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput())).status).toBe(409);
    expect((await b.browser.post(`/custom-orders/${ref}/messages`, { body: 'still there?' })).status).toBe(409);
    expect(await ordersFor(ref)).toHaveLength(0);
  });
});

describe('the request status machine', () => {
  it('allows exactly the admin moves it lists, from every status', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const ref = (await submit(b, newRequest())).body.data.request.ref;
    for (const from of REQUEST_STATUSES) {
      for (const toStatus of ['under_review', 'rejected'] as const) {
        await harness.sql('UPDATE custom_requests SET status = $1', [from]);
        const response = await owner.post(`/admin/custom-orders/${ref}/status`, { toStatus, reason: 'We cannot make this one' });
        expect(response.status, `${from} -> ${toStatus}`).toBe(ADMIN_REQUEST_MOVES[from].includes(toStatus) ? 200 : 409);
      }
    }
    expect((await owner.post(`/admin/custom-orders/${ref}/status`, { toStatus: 'rejected' })).status).toBe(400);
    expect((await owner.post(`/admin/custom-orders/${ref}/status`, { toStatus: 'accepted' })).status).toBe(400);
  });

  it('keeps messages shared and notes private', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const ref = (await submit(b, newRequest())).body.data.request.ref;
    const photo = await privateFile(harness, b.user.id, 'request');
    expect((await b.browser.post(`/custom-orders/${ref}/messages`, { body: 'A colour example', attachmentFileIds: [photo] })).status).toBe(201);
    await owner.post(`/admin/custom-orders/${ref}/messages`, { body: 'Lovely, thank you' });
    await owner.post(`/admin/custom-orders/${ref}/notes`, { body: 'Check navy yarn stock' });
    const mine = await b.browser.get(`/custom-orders/${ref}`);
    expect(mine.body.data.messages.map((item: { authorRole: string }) => item.authorRole)).toEqual(['customer', 'admin']);
    expect(mine.body.data.messages[0].attachments).toHaveLength(1);
    expect(JSON.stringify(mine.body)).not.toContain('navy yarn');
    const theirs = (await owner.get(`/admin/custom-orders/${ref}`)).body.data;
    expect(theirs.notes[0].body).toBe('Check navy yarn stock');
    expect(theirs.customer.id).toBe(b.user.id);
    expect((await b.browser.post(`/custom-orders/${ref}/messages`, { body: '' })).status).toBe(400);
    expect((await owner.get('/admin/custom-orders?kind=bulk')).body.data).toEqual([]);
    expect((await owner.get('/admin/custom-orders?status=submitted&q=NAT-CUS')).body.data).toHaveLength(1);
  });

  it('moves the custom order along the order steps, and only the admin cancels it', async () => {
    const { owner, b, ref } = await quoted();
    await accept(b, ref);
    expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed' })).status).toBe(409);
    await settle(owner, ref, 100_000);
    for (const toStatus of ['confirmed', 'in_production', 'quality_check', 'ready_for_delivery', 'out_for_delivery', 'delivered']) {
      expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus })).status, toStatus).toBe(200);
    }
    expect((await b.browser.get(`/custom-orders/${ref}`)).body.data.order.status).toBe('delivered');
    expect((await owner.post(`/admin/orders/${ref}/cancel`, { reason: 'Too late now' })).status).toBe(409);
  });
});
