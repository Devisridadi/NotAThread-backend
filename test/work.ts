/** Shared set-up for the tests of tasks 13 to 18. */
import { ADMIN, admin, customer, publicFile, type Browser, type Harness } from './helpers';

export const WEB = 'http://localhost:3000';

export const addressInput = (pinCode = '530001') => ({
  label: 'Home',
  recipientName: 'Test Person',
  phone: '9876543210',
  line1: '12 Beach Road',
  city: 'Visakhapatnam',
  state: 'Andhra Pradesh',
  pinCode,
});

/** A signed-in customer with a saved address. */
export async function buyer(harness: Harness, pinCode = '530001') {
  const made = await customer(harness);
  const address = (await made.browser.post('/me/addresses', addressInput(pinCode))).body.data as { id: string };
  return { ...made, addressId: address.id };
}

export type Buyer = Awaited<ReturnType<typeof buyer>>;

/** A private picture record a customer owns (the upload itself is tested in files.test.ts). */
export async function privateFile(harness: Harness, userId: string, purpose: 'request' | 'review', status = 'ready') {
  const [row] = await harness.sql<{ id: string }>(
    `INSERT INTO file_assets (owner_user_id, purpose, bucket, object_key, mime_type, size_bytes, status, width, height)
     VALUES ($1, $2, 'private', $3, 'image/webp', 1000, $4, 800, 600) RETURNING id`,
    [userId, purpose, `${purpose}s/${Math.random().toString(36).slice(2)}.webp`, status],
  );
  return row!.id;
}

export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

export const newRequest = (extra: Record<string, unknown> = {}) => ({
  kind: 'custom',
  description: 'A tufted portrait of our dog on a plum background.',
  quantity: 1,
  contactPhone: '9876543210',
  ...extra,
});

export const quotationInput = (extra: Record<string, unknown> = {}) => ({
  amountPaise: 1_200_000,
  discountPaise: 0,
  description: 'Tufted panel, backing and finishing.',
  validUntil: inDays(10),
  ...extra,
});

/** A POST with an Idempotency-Key, as the forms send it. */
export function withKey(browser: Browser, path: string, body: object, key: string) {
  return browser.raw('post', path).set('X-CSRF-Token', browser.cookie('nat_csrf')!).set('Origin', WEB).set('Idempotency-Key', key).send(body);
}

let keys = 0;
export const newKey = () => `work-key-${Date.now()}-${(keys += 1)}`;

export const submit = (b: Buyer, input: object, key = newKey()) => withKey(b.browser, '/custom-orders', input, key);

/** An admin, a customer and one placed Cash on Delivery order for a ready-made piece with stock. */
export async function placedOrder(harness: Harness) {
  const owner = await admin(harness);
  const o = owner.browser;
  const collection = (await o.post('/admin/collections', { name: 'Mini Crafts', slug: 'mini-crafts' })).body.data;
  const image = await publicFile(harness);
  const product = (
    await o.post('/admin/products', {
      name: 'Plum Coaster',
      slug: 'plum-coaster',
      collectionId: collection.id,
      fulfilmentType: 'ready_made',
      variants: [{ sku: 'coaster', colour: 'Plum', pricePaise: 120_000, openingStock: 5 }],
      images: [{ fileId: image, alt: 'Coaster' }],
    })
  ).body.data;
  await o.post(`/admin/products/${product.id}/publish`);
  await o.post('/admin/service-areas', { pinCode: '530001', city: 'Visakhapatnam', chargePaise: 15_000 });
  const b = await buyer(harness);
  const variantId = product.variants[0].id as string;
  await b.browser.put('/cart/items', { variantId, quantity: 1 });
  const quote = (await b.browser.post('/checkout/quote', { addressId: b.addressId })).body.data;
  const placed = await withKey(b.browser, '/orders', { addressId: b.addressId, quoteToken: quote.quoteToken, paymentMethod: 'cod' }, newKey());
  if (placed.status !== 201) throw new Error(`Order failed: ${JSON.stringify(placed.body)}`);
  return {
    owner: o,
    ownerId: owner.id,
    b,
    product,
    collection,
    variantId,
    ref: placed.body.data.ref as string,
    orderId: placed.body.data.id as string,
    totalPaise: placed.body.data.pricing.totalPaise as number,
  };
}

export type Shop = Awaited<ReturnType<typeof placedOrder>>;

/** The admin records money received, by default whatever is still due. An order is confirmed only after it. */
export async function settle(owner: Browser, ref: string, amountPaise?: number) {
  const order = (await owner.get(`/admin/orders/${ref}`)).body.data as { balancePaise: number };
  const amount = amountPaise ?? order.balancePaise;
  if (amount <= 0) return;
  const response = await owner
    .raw('post', '/admin/payments')
    .set('X-CSRF-Token', owner.cookie('nat_admin_csrf')!)
    .set('Origin', ADMIN)
    .set('Idempotency-Key', newKey())
    .send({ orderId: ref, kind: 'advance', method: 'bank_transfer', amountPaise: amount, receivedAt: new Date().toISOString() });
  if (response.status !== 201) throw new Error(`Could not record the payment: ${JSON.stringify(response.body)}`);
}

/** Pays what is due, then moves an order to Delivered, one allowed step at a time. */
export async function deliver(owner: Browser, ref: string) {
  await settle(owner, ref);
  for (const toStatus of ['confirmed', 'ready_for_delivery', 'delivered']) {
    const response = await owner.post(`/admin/orders/${ref}/status`, { toStatus });
    if (response.status !== 200) throw new Error(`Could not move to ${toStatus}: ${JSON.stringify(response.body)}`);
  }
}
