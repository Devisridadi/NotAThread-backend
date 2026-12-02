/** Ordering from anywhere: foreign addresses and numbers, delivery quoted after the order, payment before confirmation. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addressSchema, mobileSchema } from '@nat/contracts/identity/schemas';
import { COUNTRIES, countryName, localityLine } from '@nat/contracts/countries';
import { createHarness, customer, person, type Harness } from './helpers';
import { addressInput, newKey, newRequest, placedOrder, quotationInput, settle, submit, withKey, type Shop } from './work';

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const london = { label: 'Home', recipientName: 'Test Person', phone: '+44 7911 123456', line1: '1 High Street', city: 'London', state: '', pinCode: 'sw1a 1aa', countryCode: 'GB' };

/** A customer abroad with one piece ordered. */
async function abroad(s: Shop, address: object = london) {
  const made = await customer(harness);
  const saved = await made.browser.post('/me/addresses', address);
  await made.browser.put('/cart/items', { variantId: s.variantId, quantity: 1 });
  const quote = (await made.browser.post('/checkout/quote', { addressId: saved.body.data.id })).body.data;
  const placed = await withKey(made.browser, '/orders', { addressId: saved.body.data.id, quoteToken: quote.quoteToken }, newKey());
  return { ...made, saved, quote, placed, ref: placed.body.data?.ref as string };
}

const move = (s: Shop, ref: string, toStatus = 'confirmed') => s.owner.post(`/admin/orders/${ref}/status`, { toStatus });
const charge = (s: Shop, ref: string, deliveryChargePaise: number) =>
  s.owner.patch(`/admin/orders/${ref}/delivery`, { method: 'courier', deliveryChargePaise, reason: 'Courier price' });

describe('numbers and addresses', () => {
  it('accept numbers from other countries and keep Indian ones strict', () => {
    expect(mobileSchema.parse('98765 43210')).toBe('+919876543210');
    expect(mobileSchema.parse('+44 (7911) 123-456')).toBe('+447911123456');
    expect(mobileSchema.parse('+14155552671')).toBe('+14155552671');
    for (const bad of ['12345', '+0123456789', '+91 12345 67890', '5876543210', 'phone']) expect(mobileSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('ask India for a state and a PIN code, and not other countries', () => {
    expect(addressSchema.safeParse(london).success).toBe(true);
    expect(addressSchema.safeParse({ ...london, countryCode: 'AE', pinCode: '' }).success).toBe(true);
    expect(addressSchema.safeParse({ ...london, countryCode: 'ZZ' }).success).toBe(false);
    const indian = addressSchema.safeParse({ ...london, countryCode: 'IN' });
    expect(indian.error?.issues.map((issue) => issue.path[0])).toEqual(['state', 'pinCode']);
  });

  it('name every country once', () => {
    expect(new Set(COUNTRIES.map((item) => item.code)).size).toBe(COUNTRIES.length);
    expect(COUNTRIES.every((item) => /^[A-Z]{2}$/.test(item.code) && item.name && /^\d{1,3}$/.test(item.dial))).toBe(true);
    expect(countryName('GB')).toBe('United Kingdom');
    expect(localityLine({ city: 'Dubai', state: '', pinCode: '', countryCode: 'AE' })).toBe('Dubai, United Arab Emirates');
  });

  it('are saved, and a change cannot leave an Indian address without its PIN code', async () => {
    const { browser } = await customer(harness);
    const made = await browser.post('/me/addresses', london);
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ countryCode: 'GB', pinCode: 'SW1A 1AA', state: '', phoneE164: '+447911123456' });
    expect((await browser.patch(`/me/addresses/${made.body.data.id}`, { countryCode: 'IN' })).status).toBe(400);
    const indian = await browser.post('/me/addresses', addressInput());
    expect(indian.body.data.countryCode).toBe('IN');
  });

  it('let someone abroad register and sign in', async () => {
    const made = await customer(harness, person({ mobile: '+14155552671' }));
    expect(made.user.mobileE164).toBe('+14155552671');
  });
});

describe('an order from abroad', () => {
  it('is placed without a delivery charge, which the shop adds, and is confirmed only once paid', async () => {
    const s = await placedOrder(harness);
    const a = await abroad(s);
    expect(a.quote).toMatchObject({ deliveryPending: true, canPlace: true, problems: [], pricing: { deliveryChargePaise: 0, deliveryRule: 'to_be_quoted', totalPaise: 120_000 } });
    expect(a.placed.status).toBe(201);
    expect(a.placed.body.data).toMatchObject({ deliveryPending: true, paymentInstructions: null, shippingAddress: { countryCode: 'GB' } });

    // Paying for the pieces alone is not payment in full while the charge is unknown.
    await settle(s.owner, a.ref);
    expect((await a.browser.get(`/orders/${a.ref}`)).body.data.paymentStatus).toBe('partially_paid');
    const early = await move(s, a.ref);
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain('delivery charge');

    const quoted = await charge(s, a.ref, 250_000);
    expect(quoted.body.data).toMatchObject({ deliveryPending: false, deliveryRule: 'admin_override', pricing: { deliveryChargePaise: 250_000, totalPaise: 370_000 }, balancePaise: 250_000 });
    const notices = (await a.browser.get('/notifications')).body.data as { title: string }[];
    expect(notices.map((item) => item.title)).toContain('Delivery charge added');
    expect((await move(s, a.ref)).body.error.message).toContain('full payment');
    await settle(s.owner, a.ref);
    expect((await move(s, a.ref)).status).toBe(200);
  });

  it('can be given free delivery by the shop', async () => {
    const s = await placedOrder(harness);
    const a = await abroad(s);
    expect((await charge(s, a.ref, 0)).body.data).toMatchObject({ deliveryPending: false, pricing: { deliveryChargePaise: 0 } });
  });

  it('is quoted too for an Indian address outside the local areas', async () => {
    const s = await placedOrder(harness);
    const a = await abroad(s, addressInput('110001'));
    expect(a.placed.body.data).toMatchObject({ deliveryPending: true });
    // The same digits abroad are not the local area.
    const b = await abroad(s, { ...london, countryCode: 'SG', pinCode: '530001' });
    expect(b.placed.body.data).toMatchObject({ deliveryPending: true });
  });

  it('shows how to pay once the total is final, and only on the order', async () => {
    const s = await placedOrder(harness);
    const settings = (await s.owner.get('/admin/site-settings')).body.data;
    await s.owner.put('/admin/site-settings', { ...settings, paymentInstructions: 'UPI: sample@bank' });
    const mine = (await s.b.browser.get(`/orders/${s.ref}`)).body.data;
    expect(mine).toMatchObject({ deliveryPending: false, paymentInstructions: 'UPI: sample@bank' });
    expect(JSON.stringify((await s.b.browser.get('/site-settings')).body)).not.toContain('sample@bank');
    const a = await abroad(s);
    expect(a.placed.body.data.paymentInstructions).toBeNull();
    await charge(s, a.ref, 100_000);
    expect((await a.browser.get(`/orders/${a.ref}`)).body.data.paymentInstructions).toBe('UPI: sample@bank');
    await settle(s.owner, s.ref);
    expect((await s.b.browser.get(`/orders/${s.ref}`)).body.data.paymentInstructions).toBeNull();
  });

  it('cannot record Cash on Delivery', async () => {
    const s = await placedOrder(harness);
    const response = await s.owner
      .raw('post', '/admin/payments')
      .set('X-CSRF-Token', s.owner.cookie('nat_admin_csrf')!)
      .set('Origin', 'http://localhost:3002')
      .set('Idempotency-Key', newKey())
      .send({ orderId: s.ref, kind: 'cod_collection', method: 'cash', amountPaise: 1000, receivedAt: new Date().toISOString() });
    expect(response.status).toBe(400);
  });

  it('gets its delivery charge quoted for a custom order as well', async () => {
    const s = await placedOrder(harness);
    const made = await customer(harness);
    const address = (await made.browser.post('/me/addresses', london)).body.data;
    const buyer = { ...made, addressId: address.id as string };
    const ref = (await submit(buyer, newRequest({ contactPhone: '+447911123456' }))).body.data.request.ref as string;
    await s.owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput({ amountPaise: 500_000 }));
    await s.owner.post(`/admin/custom-orders/${ref}/quotations/1/send`);
    expect((await made.browser.post(`/custom-orders/${ref}/quotations/1/accept`, { addressId: address.id })).status).toBe(200);
    expect((await s.owner.get(`/admin/orders/${ref}`)).body.data).toMatchObject({ deliveryPending: true });
    await settle(s.owner, ref, 100_000);
    expect((await move(s, ref)).status).toBe(409);
    await charge(s, ref, 200_000);
    expect((await move(s, ref)).status).toBe(200);
  });
});
