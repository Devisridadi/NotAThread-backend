/** Orders the admin adds for sales made outside the website, such as on WhatsApp. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Browser, type Harness } from './helpers';
import { addressInput, newKey, placedOrder, withKey, WEB, type Shop } from './work';

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const ADMIN_ORIGIN = 'http://localhost:3002';

function add(owner: Browser, body: object, key = newKey()) {
  return owner.raw('post', '/admin/orders').set('X-CSRF-Token', owner.cookie('nat_admin_csrf')!).set('Origin', ADMIN_ORIGIN).set('Idempotency-Key', key).send(body);
}

const sale = (s: Shop, extra: object = {}) => ({
  source: 'whatsapp',
  customer: { name: 'Wanda Chat', mobile: '91234 56780' },
  address: addressInput(),
  items: [
    { variantId: s.variantId, quantity: 2, unitPricePaise: 100_000 },
    { name: 'Name hanging, one-off', quantity: 1, unitPricePaise: 50_000 },
  ],
  deliveryChargePaise: 10_000,
  payment: { amountPaise: 60_000, method: 'upi_offline' },
  note: 'Agreed in chat',
  ...extra,
});

const stock = async (variantId: string) => (await harness.sql<{ quantity: number }>('SELECT quantity_on_hand AS quantity FROM inventory_items WHERE variant_id = $1', [variantId]))[0]!.quantity;
const emails = () => harness.sql<{ count: string }>("SELECT count(*) FROM email_deliveries").then((rows) => Number(rows[0]!.count));

describe('an order added by the admin', () => {
  it('creates the customer, the order, the payment and takes the stock, without an email', async () => {
    const s = await placedOrder(harness);
    const before = await stock(s.variantId);
    const emailsBefore = await emails();
    const made = await add(s.owner, sale(s));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.data).toMatchObject({
      source: 'whatsapp',
      status: 'placed',
      paymentStatus: 'partially_paid',
      paidPaise: 60_000,
      balancePaise: 200_000,
      deliveryPending: false,
      pricing: { subtotalPaise: 250_000, deliveryChargePaise: 10_000, totalPaise: 260_000 },
      customer: { name: 'Wanda Chat', email: null, phoneE164: '+919123456780' },
    });
    expect(made.body.data.items).toHaveLength(2);
    expect(made.body.data.notes[0].body).toBe('Agreed in chat');
    expect(await stock(s.variantId)).toBe(before - 2);
    expect(await emails()).toBe(emailsBefore);
    const listed = (await s.owner.get(`/admin/orders?detail=full&customer=${made.body.data.customer.id}`)).body.data;
    expect(listed).toHaveLength(1);
    const found = (await s.owner.get(`/admin/customers/${made.body.data.customer.id}`)).body.data;
    expect(found).toMatchObject({ email: null, addresses: [{ city: addressInput().city }] });

    const cancelled = await s.owner.post(`/admin/orders/${made.body.data.ref}/cancel`, { reason: 'Changed their mind' });
    expect(cancelled.status).toBe(200);
    expect(await stock(s.variantId)).toBe(before);
  });

  it('answers a repeated request once', async () => {
    const s = await placedOrder(harness);
    const key = newKey();
    const first = await add(s.owner, sale(s), key);
    const second = await add(s.owner, sale(s), key);
    expect(second.body.data.ref).toBe(first.body.data.ref);
    expect(await harness.sql("SELECT 1 FROM orders WHERE source = 'whatsapp'")).toHaveLength(1);
  });

  it('leaves nothing behind when stock or the amount is wrong', async () => {
    const s = await placedOrder(harness);
    const short = await add(s.owner, sale(s, { items: [{ variantId: s.variantId, quantity: 50, unitPricePaise: 1 }], payment: null }));
    expect(short.status).toBe(409);
    expect(short.body.error.code).toBe('OUT_OF_STOCK');
    const over = await add(s.owner, sale(s, { payment: { amountPaise: 999_999, method: 'cash' } }));
    expect(over.status).toBe(400);
    expect(await harness.sql("SELECT 1 FROM users WHERE name = 'Wanda Chat'")).toHaveLength(0);
  });

  it('refuses a number that has a customer, and accepts that customer by id with a new email, who can then set a password', async () => {
    const s = await placedOrder(harness);
    const first = await add(s.owner, sale(s));
    const again = await add(s.owner, sale(s));
    expect(again.status).toBe(409);
    expect(again.body.error.message).toContain('Wanda Chat');
    const second = await add(s.owner, sale(s, { customer: { id: first.body.data.customer.id, email: 'wanda@example.com' }, deliveryChargePaise: null, payment: null }));
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data).toMatchObject({ deliveryPending: true, paymentStatus: 'unpaid', customer: { email: 'wanda@example.com' } });
    const queued = await harness.sql<{ template: string }>("SELECT template FROM email_deliveries WHERE related_entity_id = $1", [second.body.data.id]);
    expect(queued.map((row) => row.template)).toEqual(['order_status']);
    const forgot = await s.b.browser.post('/auth/password/forgot', { email: 'wanda@example.com' });
    expect(forgot.status).toBeLessThan(300);
    expect(await harness.sql("SELECT 1 FROM password_reset_tokens WHERE user_id = $1", [first.body.data.customer.id])).toHaveLength(1);
  });

  it('is only for the admin', async () => {
    const s = await placedOrder(harness);
    const refused = await withKey(s.b.browser, '/admin/orders', sale(s), newKey()).set('Origin', WEB);
    expect([401, 403]).toContain(refused.status);
  });
});
