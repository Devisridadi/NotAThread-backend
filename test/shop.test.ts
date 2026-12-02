/** Cart, wishlist, checkout, Cash on Delivery orders, stock, cancellation and the admin's order management. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ORDER_TRANSITIONS } from '../src/contracts/orders';
import { admin, Browser, createHarness, customer, publicFile, type Harness } from './helpers';
import { settle } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com', LOG_LEVEL: 'silent' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

let keyCount = 0;
const key = () => `test-key-${Date.now()}-${(keyCount += 1)}`;
const WEB = 'http://localhost:3000';

/** The shop: one admin, a collection, a ready-made piece with `stock`, a made-to-order piece and a quotation piece. */
async function shop(stock = 5) {
  const owner = await admin(harness);
  const b = owner.browser;
  const collection = (await b.post('/admin/collections', { name: 'Mini Crafts', slug: 'mini-crafts' })).body.data;
  const publish = async (body: object) => {
    const made = (await b.post('/admin/products', body)).body.data;
    await b.post(`/admin/products/${made.id}/publish`);
    return made;
  };
  const image = await publicFile(harness);
  const coaster = await publish({
    name: 'Plum Coaster',
    slug: 'plum-coaster',
    collectionId: collection.id,
    fulfilmentType: 'ready_made',
    variants: [{ sku: 'coaster', colour: 'Plum', pricePaise: 120000, openingStock: stock }],
    images: [{ fileId: image, alt: 'Coaster' }],
  });
  const rug = await publish({
    name: 'Biscuit Rug',
    slug: 'biscuit-rug',
    collectionId: collection.id,
    fulfilmentType: 'made_to_order',
    leadTimeDays: 10,
    customisationFields: [
      { key: 'names', label: 'Names', type: 'text', required: true },
      { key: 'finish', label: 'Finish', type: 'select', required: false, options: ['Matte', 'Glossy'] },
    ],
    variants: [{ sku: 'rug', size: '60 cm', pricePaise: 900000 }],
  });
  const portrait = await publish({ name: 'Portrait', slug: 'portrait', collectionId: collection.id, fulfilmentType: 'quotation_only', variants: [] });
  await b.post('/admin/service-areas', { pinCode: '530001', city: 'Visakhapatnam', chargePaise: 15000 });
  return { admin: owner, owner: b, collection, coaster, rug, portrait, variant: coaster.variants[0].id as string, rugVariant: rug.variants[0].id as string };
}

const addressInput = (pinCode = '530001') => ({
  label: 'Home',
  recipientName: 'Test Person',
  phone: '9876543210',
  line1: '12 Beach Road',
  city: 'Visakhapatnam',
  state: 'Andhra Pradesh',
  pinCode,
});

type Buyer = Awaited<ReturnType<typeof buyer>>;

/** A signed-in customer with a saved address. */
async function buyer(pinCode = '530001') {
  const made = await customer(harness);
  const address = (await made.browser.post('/me/addresses', addressInput(pinCode))).body.data as { id: string };
  return { ...made, addressId: address.id };
}

const addToCart = (browser: Browser, variantId: string, quantity = 1, customisation?: object) =>
  browser.put('/cart/items', { variantId, quantity, customisation });

const quoteOf = async (b: Buyer, couponCode?: string) =>
  (await b.browser.post('/checkout/quote', { addressId: b.addressId, couponCode })).body.data;

/** The request the checkout page makes. */
function order(b: Buyer, body: object, idempotencyKey?: string) {
  const request = b.browser
    .raw('post', '/orders')
    .set('X-CSRF-Token', b.browser.cookie('nat_csrf')!)
    .set('Origin', WEB);
  if (idempotencyKey) request.set('Idempotency-Key', idempotencyKey);
  return request.send(body);
}

async function place(b: Buyer, extra: object = {}, idempotencyKey = key(), couponCode?: string) {
  const quote = await quoteOf(b, couponCode);
  return order(
    b,
    { addressId: b.addressId, couponCode, quoteToken: quote.quoteToken ?? 'x'.repeat(20), paymentMethod: 'cod', ...extra },
    idempotencyKey,
  );
}

const stockOf = async (variantId: string) =>
  (await harness.sql<{ quantity_on_hand: number }>('SELECT quantity_on_hand FROM inventory_items WHERE variant_id = $1', [variantId]))[0]!.quantity_on_hand;

describe('the cart', () => {
  it('holds pieces at the catalogue price and ignores any price the browser sends', async () => {
    const { variant } = await shop();
    const { browser } = await buyer();
    const response = await browser.put('/cart/items', { variantId: variant, quantity: 2, unitPricePaise: 1, pricePaise: 1, totalPaise: 1 });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ itemCount: 2, subtotalPaise: 240000, hasIssues: false });
    expect(response.body.data.lines[0]).toMatchObject({ unitPricePaise: 120000, lineTotalPaise: 240000, name: 'Plum Coaster', variantLabel: 'Plum', availableQuantity: 5 });
    expect(response.body.data.lines[0].image.url).toContain('/api/v1/assets/');
    expect((await addToCart(browser, variant, 1)).body.data.itemCount).toBe(3);
  });

  it('refuses more than is in stock, pieces that cannot be bought, and bad answers', async () => {
    const { variant, rugVariant } = await shop(3);
    const { browser } = await buyer();
    const tooMany = await addToCart(browser, variant, 4);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error).toMatchObject({ code: 'OUT_OF_STOCK', message: 'Only 3 left of Plum Coaster.' });
    expect((await addToCart(browser, variant, 3)).status).toBe(200);
    expect((await addToCart(browser, variant, 1)).status).toBe(409);
    expect((await addToCart(browser, '00000000-0000-4000-8000-000000000000', 1)).status).toBe(409);
    expect((await addToCart(browser, variant, 0)).status).toBe(400);
    expect((await addToCart(browser, variant, 100)).status).toBe(400);
    expect((await addToCart(browser, 'nope', 1)).status).toBe(400);
    // The rug needs its names.
    expect((await addToCart(browser, rugVariant, 1)).status).toBe(400);
    expect((await addToCart(browser, rugVariant, 1, { names: 'S and S', finish: 'Shiny' })).status).toBe(400);
    expect((await addToCart(browser, rugVariant, 1, { names: 'S and S', extra: 'x' })).status).toBe(400);
    const ok = await addToCart(browser, rugVariant, 1, { names: 'S and S', finish: 'Matte' });
    expect(ok.body.data.lines.find((line: { name: string }) => line.name === 'Biscuit Rug').customisation).toEqual({ names: 'S and S', finish: 'Matte' });
    // The same choice with other names is another line.
    expect((await addToCart(browser, rugVariant, 1, { names: 'A and B' })).body.data.lines).toHaveLength(3);
  });

  it('cannot hold an unpublished piece', async () => {
    const { variant, owner, coaster } = await shop();
    const { browser } = await buyer();
    await owner.post(`/admin/products/${coaster.id}/unpublish`);
    expect((await addToCart(browser, variant)).status).toBe(409);
  });

  it('changes and removes lines, and keeps each customer to their own cart', async () => {
    const { variant } = await shop();
    const { browser } = await buyer();
    const { browser: other } = await buyer();
    const line = (await addToCart(browser, variant, 2)).body.data.lines[0];
    expect((await browser.patch(`/cart/items/${line.id}`, { quantity: 4 })).body.data.itemCount).toBe(4);
    expect((await browser.patch(`/cart/items/${line.id}`, { quantity: 6 })).status).toBe(409);
    expect((await other.patch(`/cart/items/${line.id}`, { quantity: 1 })).status).toBe(404);
    expect((await other.delete(`/cart/items/${line.id}`)).status).toBe(404);
    expect((await other.get('/cart')).body.data.lines).toEqual([]);
    expect((await browser.delete(`/cart/items/${line.id}`)).body.data.lines).toEqual([]);
    expect((await browser.delete(`/cart/items/${line.id}`)).status).toBe(404);
  });

  it('needs a signed-in customer and the CSRF token', async () => {
    const { variant } = await shop();
    const visitor = new Browser(harness);
    expect((await visitor.get('/cart')).status).toBe(401);
    expect((await addToCart(visitor, variant)).status).toBe(401);
    const { browser } = await buyer();
    expect((await browser.raw('put', '/cart/items').set('Origin', WEB).send({ variantId: variant, quantity: 1 })).status).toBe(403);
    const { browser: owner } = await admin(harness, { name: 'Other', email: 'other@example.com', password: 'another-long-password' });
    expect((await owner.get('/cart')).status).toBe(401);
  });

  it('joins the visitor cart at sign-in and reports what could not be added', async () => {
    const { variant, rugVariant } = await shop(2);
    const { browser } = await buyer();
    await addToCart(browser, variant, 1);
    const merged = await browser.post('/cart/merge', {
      items: [
        { variantId: variant, quantity: 5 },
        { variantId: '00000000-0000-4000-8000-000000000000', quantity: 1 },
        { variantId: rugVariant, quantity: 1, customisation: { names: 'X' } },
        { variantId: rugVariant, quantity: 1 },
      ],
    });
    expect(merged.status).toBe(200);
    const lines = merged.body.data.cart.lines as { name: string; quantity: number }[];
    expect(lines.find((line) => line.name === 'Plum Coaster')?.quantity).toBe(2);
    expect(lines.filter((line) => line.name === 'Biscuit Rug')).toHaveLength(1);
    expect(merged.body.data.skipped.length).toBeGreaterThanOrEqual(2);
    expect((await browser.post('/cart/merge', { items: Array.from({ length: 51 }, () => ({ variantId: variant, quantity: 1 })) })).status).toBe(400);
  });
});

describe('the wishlist', () => {
  it('saves published pieces, hides unpublished ones and is private', async () => {
    const { coaster, rug, owner } = await shop();
    const { browser } = await buyer();
    const { browser: other } = await buyer();
    expect((await browser.put(`/wishlist/items/${coaster.id}`)).body.data.productIds).toEqual([coaster.id]);
    await browser.put(`/wishlist/items/${rug.id}`);
    await browser.put(`/wishlist/items/${rug.id}`);
    expect((await browser.get('/wishlist')).body.data.items.map((item: { slug: string }) => item.slug)).toEqual(['plum-coaster', 'biscuit-rug']);
    expect((await other.get('/wishlist')).body.data.items).toEqual([]);
    await owner.post(`/admin/products/${rug.id}/unpublish`);
    expect((await browser.get('/wishlist')).body.data.productIds).toEqual([coaster.id]);
    expect((await browser.put('/wishlist/items/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await browser.delete(`/wishlist/items/${coaster.id}`)).body.data.items).toEqual([]);
    expect((await new Browser(harness).get('/wishlist')).status).toBe(401);
  });
});

describe('checkout quote', () => {
  it('adds up pieces, delivery and total on the server', async () => {
    const { variant } = await shop();
    const b = await buyer();
    await addToCart(b.browser, variant, 2);
    const quote = await quoteOf(b);
    expect(quote.pricing).toMatchObject({ subtotalPaise: 240000, discountPaise: 0, deliveryChargePaise: 15000, totalPaise: 255000, deliveryRule: 'area_charge' });
    expect(quote).toMatchObject({ deliveryPending: false, deliveryMessage: null, canPlace: true, mobileRequired: false, problems: [] });
    expect(quote.quoteToken).toEqual(expect.any(String));
  });

  it('says clearly what stops the order', async () => {
    const { variant } = await shop(3);
    const b = await buyer();
    expect((await quoteOf(b)).problems).toEqual(['Your cart is empty.']);
    await addToCart(b.browser, variant, 3);
    await harness.sql('UPDATE inventory_items SET quantity_on_hand = 1');
    const short = await quoteOf(b);
    expect(short).toMatchObject({ canPlace: false, quoteToken: null });
    expect(short.problems).toEqual(['Only 1 left of Plum Coaster.']);
    await harness.sql('UPDATE inventory_items SET quantity_on_hand = 0');
    expect((await quoteOf(b)).problems).toEqual(['Plum Coaster is sold out.']);
    await harness.sql('UPDATE inventory_items SET quantity_on_hand = 9');

    const far = await buyer('999999');
    await addToCart(far.browser, variant, 1);
    const area = await quoteOf(far);
    expect(area).toMatchObject({ deliveryPending: true, canPlace: true });
    expect(area.deliveryMessage).toContain('delivery charge');

    const noMobile = await buyer();
    await addToCart(noMobile.browser, variant, 1);
    await harness.sql('UPDATE users SET mobile_e164 = NULL WHERE id = $1', [noMobile.user.id]);
    expect(await quoteOf(noMobile)).toMatchObject({ mobileRequired: true, canPlace: false });
  });

  it('does not accept another customer address and checks coupons', async () => {
    const { variant, owner } = await shop();
    const a = await buyer();
    const c = await buyer();
    await addToCart(a.browser, variant, 2);
    expect((await a.browser.post('/checkout/quote', { addressId: c.addressId })).status).toBe(404);
    expect((await a.browser.post('/checkout/quote', {})).status).toBe(400);
    const bad = await quoteOf(a, 'NOPE');
    expect(bad.coupon).toEqual({ code: 'NOPE', valid: false, message: 'That code is not valid.' });
    expect(bad.canPlace).toBe(false);
    await owner.post('/admin/promotions', {
      name: 'Save 100', kind: 'coupon', code: 'save100', discountType: 'fixed', value: 10000, minOrderPaise: 500000, startsAt: '2026-01-01T00:00:00.000Z',
    });
    expect((await quoteOf(a, 'SAVE100')).coupon.message).toContain('₹5,000');
    await addToCart(a.browser, variant, 3);
    const good = await quoteOf(a, 'save100');
    expect(good.pricing).toMatchObject({ discountPaise: 10000, totalPaise: 600000 - 10000 + 15000 });
    expect(good.canPlace).toBe(true);
  });
});

describe('placing an order', () => {
  it('records the order, takes stock, empties the cart and queues the emails', async () => {
    const { variant, rugVariant } = await shop(5);
    const b = await buyer();
    await addToCart(b.browser, variant, 2);
    await addToCart(b.browser, rugVariant, 1, { names: 'S and S' });
    const response = await place(b, { note: 'Please call first', unitPricePaise: 1, totalPaise: 1 });
    expect(response.status).toBe(201);
    const placed = response.body.data;
    expect(placed).toMatchObject({
      ref: 'NAT-ORD-000001',
      status: 'placed',
      paymentStatus: 'unpaid',
      paidPaise: 0,
      balancePaise: 1155000,
      canCustomerCancel: true,
      pricing: { subtotalPaise: 1140000, deliveryChargePaise: 15000, totalPaise: 1155000 },
      shippingAddress: { recipientName: 'Test Person', pinCode: '530001' },
    });
    expect(placed.items.map((item: { nameSnapshot: string; quantity: number; unitPricePaise: number }) => [item.nameSnapshot, item.quantity, item.unitPricePaise])).toEqual([
      ['Plum Coaster', 2, 120000],
      ['Biscuit Rug', 1, 900000],
    ]);
    expect(placed.history).toEqual([{ status: 'placed', at: expect.any(String) }]);
    expect(await stockOf(variant)).toBe(3);
    expect((await b.browser.get('/cart')).body.data.lines).toEqual([]);
    expect(await harness.sql("SELECT delta, reason FROM stock_movements WHERE reason = 'order_placed'")).toEqual([{ delta: -2, reason: 'order_placed' }]);
    expect(await harness.sql("SELECT action FROM audit_logs WHERE action = 'order.placed'")).toHaveLength(1);
    expect(await harness.sql('SELECT to_status FROM order_status_history')).toEqual([{ to_status: 'placed' }]);
    const emails = await harness.sql<{ template: string; to_email: string; status: string }>('SELECT template, to_email, status FROM email_deliveries ORDER BY template');
    expect(emails).toEqual([
      { template: 'order_placed', to_email: b.details.email, status: 'queued' },
      { template: 'order_received_admin', to_email: 'shop-alerts@example.com', status: 'queued' },
    ]);
    // The address on the order does not change when the customer edits the saved one.
    await b.browser.patch(`/me/addresses/${b.addressId}`, { line1: 'Somewhere else' });
    expect((await b.browser.get('/orders/NAT-ORD-000001')).body.data.shippingAddress.line1).toBe('12 Beach Road');
  });

  it('writes a readable email without anything from the browser unescaped', async () => {
    const { render } = await import('../src/modules/notifications/notifications.templates');
    const mail = render({
      template: 'order_placed',
      data: {
        name: '<b>A</b>',
        ref: 'NAT-ORD-000001',
        totalPaise: 135000,
        items: [{ name: 'Plum <script>Coaster', quantity: 1, lineTotalPaise: 120000 }],
        deliverTo: 'Somewhere',
        orderUrl: 'http://x/y',
      },
    });
    expect(mail.subject).toBe('We have received your order: NAT-ORD-000001');
    expect(mail.text).toContain('Please pay for your order');
    expect(mail.html).not.toContain('<script');
    expect(mail.html).not.toContain('<b>A</b>');
  });

  it('uses the server prices, whatever the browser says', async () => {
    const { variant, owner, coaster } = await shop();
    const b = await buyer();
    await addToCart(b.browser, variant, 1);
    const quote = await quoteOf(b);
    // The admin raises the price after the customer saw the total.
    const current = (await owner.get(`/admin/products/${coaster.id}`)).body.data;
    await owner.put(`/admin/products/${coaster.id}`, {
      ...current,
      images: [],
      variants: [{ id: current.variants[0].id, sku: 'coaster', colour: 'Plum', pricePaise: 150000 }],
    });
    const stale = await order(b, { addressId: b.addressId, quoteToken: quote.quoteToken, paymentMethod: 'cod' }, key());
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('PRICE_CHANGED');
    expect(await stockOf(variant)).toBe(5);
    const fresh = await place(b);
    expect(fresh.status).toBe(201);
    expect(fresh.body.data.pricing.subtotalPaise).toBe(150000);
  });

  it('refuses a tampered, borrowed or missing quote', async () => {
    const { variant } = await shop();
    const a = await buyer();
    const c = await buyer();
    await addToCart(a.browser, variant, 1);
    await addToCart(c.browser, variant, 1);
    const mine = (await quoteOf(a)).quoteToken as string;
    expect((await place(c, { quoteToken: mine })).status).toBe(409);
    expect((await place(a, { quoteToken: `${mine.slice(0, 30)}${mine[30] === 'A' ? 'B' : 'A'}${mine.slice(31)}` })).status).toBe(409);
    expect((await place(a, { quoteToken: 'x'.repeat(20) })).status).toBe(409);
    expect((await place(a, { quoteToken: undefined })).status).toBe(400);
    expect(await harness.sql('SELECT 1 FROM orders')).toHaveLength(0);
  });

  it('stops for a missing mobile number and a bad coupon', async () => {
    const { variant } = await shop();
    const noMobile = await buyer();
    await addToCart(noMobile.browser, variant, 1);
    await harness.sql('UPDATE users SET mobile_e164 = NULL WHERE id = $1', [noMobile.user.id]);
    expect((await place(noMobile)).body.error.code).toBe('MOBILE_REQUIRED');
    const b = await buyer();
    await addToCart(b.browser, variant, 1);
    const coupon = await place(b, {}, key(), 'NOPE');
    expect(coupon.status).toBe(422);
    expect(coupon.body.error.code).toBe('COUPON_INVALID');
    expect(await harness.sql('SELECT 1 FROM orders')).toHaveLength(0);
    expect(await stockOf(variant)).toBe(5);
  });

  it('does the work once for a repeated submission, even all at the same moment', async () => {
    const { variant } = await shop(5);
    const b = await buyer();
    await addToCart(b.browser, variant, 2);
    const quote = await quoteOf(b);
    const sameKey = 'same-key-for-everything';
    const body = { addressId: b.addressId, quoteToken: quote.quoteToken, paymentMethod: 'cod' };
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => order(b, body, sameKey)));
    expect(answers.map((answer) => answer.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(answers.map((answer) => answer.body.data.ref))).toEqual(new Set(['NAT-ORD-000001']));
    expect(await harness.sql('SELECT 1 FROM orders')).toHaveLength(1);
    expect(await stockOf(variant)).toBe(3);
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'order_placed'")).toHaveLength(1);
    // Later still, the same answer comes back; another request under the same key is refused.
    expect((await order(b, body, sameKey)).body.data.ref).toBe('NAT-ORD-000001');
    const other = await order(b, { ...body, note: 'different' }, sameKey);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await order(b, body)).status).toBe(400);
    expect((await order(b, body, 'short')).status).toBe(400);
  });

  it('never sells the last piece twice when many customers order at once', async () => {
    const { variant } = await shop(3);
    const buyers = await Promise.all(Array.from({ length: 10 }, () => buyer()));
    for (const one of buyers) await addToCart(one.browser, variant, 1);
    const quotes = await Promise.all(buyers.map((one) => quoteOf(one)));
    // Everyone saw a good quote, then all press the button together.
    const answers = await Promise.all(
      buyers.map((one, index) => order(one, { addressId: one.addressId, quoteToken: quotes[index].quoteToken, paymentMethod: 'cod' }, key())),
    );
    const won = answers.filter((answer) => answer.status === 201);
    const lost = answers.filter((answer) => answer.status !== 201);
    expect(won).toHaveLength(3);
    expect(lost.every((answer) => answer.status === 409 && answer.body.error.code === 'OUT_OF_STOCK')).toBe(true);
    expect(await stockOf(variant)).toBe(0);
    expect(await harness.sql('SELECT 1 FROM orders')).toHaveLength(3);
    const [sum] = await harness.sql<{ total: string }>('SELECT sum(delta)::text AS total FROM stock_movements');
    expect(Number(sum!.total)).toBe(0);
  });

  it('undoes everything when the second line of an order is out of stock', async () => {
    const { variant, owner, collection } = await shop(5);
    const second = (
      await owner.post('/admin/products', {
        name: 'Sand Coaster', slug: 'sand', collectionId: collection.id, fulfilmentType: 'ready_made', variants: [{ sku: 'sand', pricePaise: 50000, openingStock: 1 }],
      })
    ).body.data;
    await owner.post(`/admin/products/${second.id}/publish`);
    const a = await buyer();
    const c = await buyer();
    for (const one of [a, c]) {
      await addToCart(one.browser, variant, 2);
      await addToCart(one.browser, second.variants[0].id, 1);
    }
    const quoteA = await quoteOf(a);
    const quoteC = await quoteOf(c);
    expect((await place(a, { quoteToken: quoteA.quoteToken })).status).toBe(201);
    const failed = await place(c, { quoteToken: quoteC.quoteToken });
    expect(failed.status).toBe(409);
    expect(await stockOf(variant)).toBe(3);
    expect(await harness.sql('SELECT 1 FROM orders')).toHaveLength(1);
    expect((await c.browser.get('/cart')).body.data.itemCount).toBe(3);
  });

  it('uses a limited coupon only as often as allowed, and gives it back on cancellation', async () => {
    const { variant, owner } = await shop(9);
    await owner.post('/admin/promotions', { name: 'Once', kind: 'coupon', code: 'ONCE', discountType: 'fixed', value: 10000, usageLimit: 1, startsAt: '2026-01-01T00:00:00.000Z' });
    const buyers = await Promise.all([buyer(), buyer(), buyer()]);
    for (const one of buyers) await addToCart(one.browser, variant, 1);
    const quotes = await Promise.all(buyers.map((one) => quoteOf(one, 'ONCE')));
    expect(quotes.every((quote) => quote.canPlace)).toBe(true);
    const answers = await Promise.all(
      buyers.map((one, index) => order(one, { addressId: one.addressId, couponCode: 'ONCE', quoteToken: quotes[index].quoteToken, paymentMethod: 'cod' }, key())),
    );
    expect(answers.filter((answer) => answer.status === 201)).toHaveLength(1);
    expect(answers.filter((answer) => answer.status !== 201).every((answer) => answer.status === 422 || answer.status === 409)).toBe(true);
    expect(await harness.sql('SELECT discount_paise FROM promotion_redemptions')).toEqual([{ discount_paise: 10000 }]);
    const winner = buyers[answers.findIndex((answer) => answer.status === 201)]!;
    const ref = answers.find((answer) => answer.status === 201)!.body.data.ref;
    expect((await winner.browser.post(`/orders/${ref}/cancel`, {})).status).toBe(200);
    expect(await harness.sql('SELECT 1 FROM promotion_redemptions')).toHaveLength(0);
  });

  it('gives the first-order offer to a first order only', async () => {
    const { variant, owner } = await shop(9);
    await owner.post('/admin/promotions', { name: 'Welcome', kind: 'first_order', discountType: 'fixed', value: 5000, startsAt: '2026-01-01T00:00:00.000Z' });
    const b = await buyer();
    await addToCart(b.browser, variant, 1);
    expect((await quoteOf(b)).pricing.discountPaise).toBe(5000);
    expect((await place(b)).status).toBe(201);
    await addToCart(b.browser, variant, 1);
    expect((await quoteOf(b)).pricing.discountPaise).toBe(0);
  });
});

describe('customer orders', () => {
  async function placed() {
    const s = await shop(5);
    const b = await buyer();
    await addToCart(b.browser, s.variant, 2);
    const ref = (await place(b)).body.data.ref as string;
    return { ...s, b, ref };
  }

  it('lists only their own orders and refuses someone else', async () => {
    const { b, ref, variant } = await placed();
    const other = await buyer();
    await addToCart(other.browser, variant, 1);
    const otherRef = (await place(other)).body.data.ref;
    const list = await b.browser.get('/orders');
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ ref, status: 'placed', itemCount: 2, firstItemName: 'Plum Coaster', totalPaise: 255000 });
    expect(list.body.meta.pagination).toMatchObject({ page: 1, totalItems: 1 });
    expect((await b.browser.get(`/orders/${ref}`)).status).toBe(200);
    expect((await b.browser.get(`/orders/${otherRef}`)).status).toBe(404);
    expect((await b.browser.post(`/orders/${otherRef}/cancel`, {})).status).toBe(404);
    expect((await b.browser.get('/orders/NAT-ORD-999999')).status).toBe(404);
    expect((await new Browser(harness).get('/orders')).status).toBe(401);
  });

  it('never shows internal notes or admin reasons, and follows the status as it moves', async () => {
    const { b, ref, owner } = await placed();
    await owner.post(`/admin/orders/${ref}/notes`, { body: 'Customer is picky about colours' });
    await settle(owner, ref);
    await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed', reason: 'Called and checked the address' });
    const detail = (await b.browser.get(`/orders/${ref}`)).body.data;
    expect(detail.status).toBe('confirmed');
    expect(detail.history.map((event: { status: string }) => event.status)).toEqual(['placed', 'confirmed']);
    const text = JSON.stringify(detail);
    expect(text).not.toContain('picky');
    expect(text).not.toContain('Called and checked');
    expect(detail).not.toHaveProperty('notes');
  });

  it('can be cancelled while placed or confirmed, once, and the stock comes back once', async () => {
    const { b, ref, variant, owner } = await placed();
    expect(await stockOf(variant)).toBe(3);
    await settle(owner, ref);
    await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed' });
    const cancelled = await b.browser.post(`/orders/${ref}/cancel`, { reason: 'Changed my mind' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'Changed my mind', canCustomerCancel: false });
    expect(await stockOf(variant)).toBe(5);
    const again = await b.browser.post(`/orders/${ref}/cancel`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
    expect(await stockOf(variant)).toBe(5);
    expect(await harness.sql("SELECT 1 FROM stock_movements WHERE reason = 'order_cancelled'")).toHaveLength(1);
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'order_cancelled'")).toHaveLength(1);
    expect(await harness.sql("SELECT action FROM audit_logs WHERE action = 'order.cancelled'")).toHaveLength(1);
  });

  it('cannot be cancelled by the customer once production has started', async () => {
    const { b, ref, variant, owner } = await placed();
    await settle(owner, ref);
    for (const next of ['confirmed', 'in_production']) await owner.post(`/admin/orders/${ref}/status`, { toStatus: next });
    const refused = await b.browser.post(`/orders/${ref}/cancel`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
    expect((await b.browser.get(`/orders/${ref}`)).body.data.canCustomerCancel).toBe(false);
    expect(await stockOf(variant)).toBe(3);
  });

  it('survives a cancel and a status change at the same moment', async () => {
    const { b, ref, variant, owner } = await placed();
    await settle(owner, ref);
    const [cancel, move] = await Promise.all([
      b.browser.post(`/orders/${ref}/cancel`, {}),
      owner.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed' }),
    ]);
    const [row] = await harness.sql<{ status: string }>('SELECT status FROM orders');
    const status = row!.status;
    // Whatever happened first, stock is right: back if cancelled, taken if not.
    expect(await stockOf(variant)).toBe(status === 'cancelled' ? 5 : 3);
    expect([cancel.status, move.status].some((code) => code === 200)).toBe(true);
  });
});

describe('the admin orders', () => {
  async function placed(count = 1) {
    const s = await shop(9);
    const orders: { ref: string; b: Buyer }[] = [];
    for (let index = 0; index < count; index += 1) {
      const b = await buyer();
      await addToCart(b.browser, s.variant, 1);
      orders.push({ ref: (await place(b)).body.data.ref, b });
    }
    return { ...s, orders };
  }

  it('lists, searches and filters orders', async () => {
    const { owner, orders } = await placed(3);
    await settle(owner, orders[0]!.ref);
    await owner.post(`/admin/orders/${orders[0]!.ref}/status`, { toStatus: 'confirmed' });
    const all = await owner.get('/admin/orders');
    expect(all.body.data).toHaveLength(3);
    expect(all.body.data[0]).toMatchObject({ ref: orders[2]!.ref, status: 'placed', paymentStatus: 'unpaid', type: 'regular', itemCount: 1 });
    expect(all.body.meta.pagination.totalItems).toBe(3);
    const refs = async (query: string) => ((await owner.get(`/admin/orders${query}`)).body.data as { ref: string }[]).map((item) => item.ref);
    expect(await refs('?status=confirmed')).toEqual([orders[0]!.ref]);
    expect(await refs(`?q=${orders[1]!.ref.slice(-3)}`)).toEqual([orders[1]!.ref]);
    expect(await refs(`?q=${encodeURIComponent(orders[1]!.b.details.name)}`)).toEqual([orders[1]!.ref]);
    expect(await refs(`?q=${encodeURIComponent(orders[1]!.b.details.email)}`)).toEqual([orders[1]!.ref]);
    expect(await refs('?q=%25')).toEqual([]);
    expect(await refs('?from=2020-01-01&to=2020-01-02')).toEqual([]);
    expect(await refs('?from=2020-01-01')).toHaveLength(3);
    expect(await refs('?type=custom')).toEqual([]);
    expect(await refs('?paymentStatus=paid')).toEqual([orders[0]!.ref]);
    expect(await refs('?pageSize=2&page=2')).toHaveLength(1);
    expect((await owner.get('/admin/orders?status=shipped')).status).toBe(400);
    expect((await owner.get('/admin/orders?from=yesterday')).status).toBe(400);
  });

  it('shows everything about one order, by reference or id', async () => {
    const { owner, orders } = await placed();
    await owner.post(`/admin/orders/${orders[0]!.ref}/notes`, { body: 'Packed with tissue paper' });
    const detail = (await owner.get(`/admin/orders/${orders[0]!.ref}`)).body.data;
    expect(detail).toMatchObject({
      ref: orders[0]!.ref,
      allReadyMade: true,
      deliveryRule: 'area_charge',
      couponCode: null,
      customer: { name: orders[0]!.b.details.name, email: orders[0]!.b.details.email },
      notes: [{ body: 'Packed with tissue paper' }],
      history: [{ from: null, to: 'placed', by: 'customer' }],
      delivery: { method: 'own' },
    });
    expect((await owner.get(`/admin/orders/${detail.id}`)).body.data.ref).toBe(orders[0]!.ref);
    expect((await owner.get('/admin/orders/NAT-ORD-999999')).status).toBe(404);
    expect((await owner.post(`/admin/orders/${detail.id}/notes`, { body: '   ' })).status).toBe(400);
  });

  it('allows every move of the status machine and refuses the others', async () => {
    const { owner, orders } = await placed(1);
    const ref = orders[0]!.ref;
    type Status = keyof typeof ORDER_TRANSITIONS;
    const all = Object.keys(ORDER_TRANSITIONS) as Status[];
    await settle(owner, ref);
    // Walk the long way round, trying every other status at each step.
    const path: Status[] = ['confirmed', 'in_production', 'quality_check', 'in_production', 'quality_check', 'ready_for_delivery', 'out_for_delivery', 'ready_for_delivery', 'out_for_delivery', 'delivered'];
    let current: Status = 'placed';
    for (const next of path) {
      for (const candidate of all) {
        if (candidate === next || candidate === 'cancelled' || candidate === 'placed') continue;
        if (!ORDER_TRANSITIONS[current].includes(candidate)) {
          const refused = await owner.post(`/admin/orders/${ref}/status`, { toStatus: candidate });
          expect(refused.status, `${current} -> ${candidate}`).toBe(409);
          expect(refused.body.error.code).toBe('INVALID_STATE_TRANSITION');
        }
      }
      const moved = await owner.post(`/admin/orders/${ref}/status`, { toStatus: next, reason: `to ${next}` });
      expect(moved.status, `${current} -> ${next}`).toBe(200);
      expect(moved.body.data.status).toBe(next);
      current = next;
    }
    const done = (await owner.get(`/admin/orders/${ref}`)).body.data;
    expect(done).toMatchObject({ status: 'delivered', canCustomerCancel: false });
    expect(done.deliveredAt).toEqual(expect.any(String));
    expect(done.productionStartedAt).toEqual(expect.any(String));
    expect(done.history).toHaveLength(path.length + 1);
    expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed' })).status).toBe(409);
    expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'cancelled' })).status).toBe(400);
    expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'placed' })).status).toBe(400);
    expect((await owner.post(`/admin/orders/${ref}/status`, { toStatus: 'nowhere' })).status).toBe(400);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'order.status_changed'")).toHaveLength(path.length);
    expect((await harness.sql<{ delivered_at: Date | null }>('SELECT delivered_at FROM delivery_records'))[0]!.delivered_at).not.toBeNull();
  });

  it('skips the making steps for ready-made orders', async () => {
    const { owner, orders } = await placed();
    await settle(owner, orders[0]!.ref);
    for (const next of ['confirmed', 'ready_for_delivery', 'delivered']) {
      expect((await owner.post(`/admin/orders/${orders[0]!.ref}/status`, { toStatus: next })).status).toBe(200);
    }
  });

  it('cancels with a reason at any live status, returns the stock, and never a delivered order', async () => {
    const { owner, orders, variant } = await placed(2);
    const [first, second] = orders;
    expect(await stockOf(variant)).toBe(7);
    await settle(owner, first!.ref);
    await settle(owner, second!.ref);
    for (const next of ['confirmed', 'in_production']) await owner.post(`/admin/orders/${first!.ref}/status`, { toStatus: next });
    expect((await owner.post(`/admin/orders/${first!.ref}/cancel`, {})).status).toBe(400);
    expect((await owner.post(`/admin/orders/${first!.ref}/cancel`, { reason: 'ab' })).status).toBe(400);
    const cancelled = await owner.post(`/admin/orders/${first!.ref}/cancel`, { reason: 'Customer asked by phone' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled', cancelReason: 'Customer asked by phone' });
    expect(cancelled.body.data.history.at(-1)).toMatchObject({ to: 'cancelled', by: 'admin', note: 'Customer asked by phone' });
    expect(await stockOf(variant)).toBe(8);
    expect((await owner.post(`/admin/orders/${first!.ref}/cancel`, { reason: 'again' })).status).toBe(409);
    expect((await owner.post(`/admin/orders/${first!.ref}/status`, { toStatus: 'confirmed' })).status).toBe(409);
    for (const next of ['confirmed', 'ready_for_delivery', 'delivered']) await owner.post(`/admin/orders/${second!.ref}/status`, { toStatus: next });
    expect((await owner.post(`/admin/orders/${second!.ref}/cancel`, { reason: 'too late' })).status).toBe(409);
    expect(await stockOf(variant)).toBe(8);
  });

  it('records delivery details and changes the delivery charge only with a reason', async () => {
    const { owner, orders } = await placed();
    const ref = orders[0]!.ref;
    const details = { method: 'courier', carrierName: 'Blue Dart', trackingRef: 'BD123', trackingUrl: 'https://track.example.com/BD123', expectedOn: '2026-12-20', deliveryNote: 'Call at the gate' };
    const saved = await owner.patch(`/admin/orders/${ref}/delivery`, details);
    expect(saved.body.data.delivery).toMatchObject(details);
    expect(saved.body.data.pricing.deliveryChargePaise).toBe(15000);
    expect((await owner.patch(`/admin/orders/${ref}/delivery`, { ...details, deliveryChargePaise: 0 })).status).toBe(400);
    expect((await owner.patch(`/admin/orders/${ref}/delivery`, { ...details, trackingUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await owner.patch(`/admin/orders/${ref}/delivery`, { ...details, method: 'drone' })).status).toBe(400);
    const changed = await owner.patch(`/admin/orders/${ref}/delivery`, { ...details, deliveryChargePaise: 5000, reason: 'Neighbour of the shop' });
    expect(changed.body.data).toMatchObject({ pricing: { deliveryChargePaise: 5000, totalPaise: 125000 }, deliveryRule: 'admin_override', balancePaise: 125000 });
    const [log] = await harness.sql<{ reason: string; before: { deliveryChargePaise: number } }>("SELECT reason, before FROM audit_logs WHERE action = 'order.delivery_charge_changed'");
    expect(log).toMatchObject({ reason: 'Neighbour of the shop', before: { deliveryChargePaise: 15000 } });
    const [row] = await harness.sql<{ total_paise: number; delivery_override_paise: number }>('SELECT total_paise, delivery_override_paise FROM orders');
    expect(row).toEqual({ total_paise: 125000, delivery_override_paise: 5000 });
    await owner.post(`/admin/orders/${ref}/cancel`, { reason: 'closing it' });
    expect((await owner.patch(`/admin/orders/${ref}/delivery`, details)).status).toBe(400);
  });

  it('is closed to customers and visitors', async () => {
    const { orders } = await placed();
    const ref = orders[0]!.ref;
    for (const who of [new Browser(harness), orders[0]!.b.browser]) {
      expect((await who.get('/admin/orders')).status).toBe(401);
      expect((await who.get(`/admin/orders/${ref}`)).status).toBe(401);
      expect((await who.post(`/admin/orders/${ref}/status`, { toStatus: 'confirmed' })).status).toBe(401);
      expect((await who.post(`/admin/orders/${ref}/cancel`, { reason: 'abc' })).status).toBe(401);
      expect((await who.post(`/admin/orders/${ref}/notes`, { body: 'x' })).status).toBe(401);
      expect((await who.patch(`/admin/orders/${ref}/delivery`, { method: 'own' })).status).toBe(401);
    }
  });
});

describe('the admin stock screen', () => {
  it('shows levels and orders in progress, changes stock with a reason, and records it', async () => {
    const { owner, variant } = await shop(5);
    const b = await buyer();
    await addToCart(b.browser, variant, 2);
    await place(b);
    const overview = (await owner.get('/admin/inventory')).body.data;
    expect(overview.rows).toEqual([{ variantId: variant, sku: 'COASTER', productName: 'Plum Coaster', variantLabel: 'Plum', onHand: 3, inOpenOrders: 2, lowAt: 0 }]);
    expect(overview.moves.map((move: { kind: string; change: number }) => [move.kind, move.change])).toEqual([['order', -2], ['received', 5]]);
    expect(overview.madeToOrder).toEqual([{ productId: expect.any(String), productName: 'Biscuit Rug', accepting: true, leadTimeDays: 10, openOrders: 0 }]);

    const adjust = (body: object) => owner.post(`/admin/inventory/${variant}/adjust`, body);
    expect((await adjust({ kind: 'received', change: 10, reason: 'New batch from the studio' })).body.data.onHand).toBe(13);
    expect((await adjust({ kind: 'damaged', change: -2, reason: 'Water damage' })).body.data.onHand).toBe(11);
    expect((await adjust({ kind: 'damaged', change: -50, reason: 'Too many to remove' })).status).toBe(409);
    expect((await adjust({ kind: 'correction', change: 0, reason: 'Nothing changes' })).status).toBe(400);
    expect((await adjust({ kind: 'correction', change: 1.5, reason: 'Fractions' })).status).toBe(400);
    expect((await adjust({ kind: 'correction', change: 1, reason: 'abc' })).status).toBe(400);
    expect((await adjust({ kind: 'gift', change: 1, reason: 'Free pieces' })).status).toBe(400);
    expect(await stockOf(variant)).toBe(11);
    expect((await owner.post('/admin/inventory/00000000-0000-4000-8000-000000000000/adjust', { kind: 'received', change: 1, reason: 'Unknown one' })).status).toBe(404);
    const [log] = await harness.sql<{ reason: string; before: { quantityOnHand: number }; after: { quantityOnHand: number } }>(
      "SELECT reason, before, after FROM audit_logs WHERE action = 'inventory.adjusted' ORDER BY created_at LIMIT 1",
    );
    expect(log).toMatchObject({ reason: 'New batch from the studio', before: { quantityOnHand: 3 }, after: { quantityOnHand: 13 } });
    expect(await harness.sql("SELECT 1 FROM stock_movements WHERE note = 'Water damage'")).toHaveLength(1);

    // The switch that closes a made-to-order piece to new orders.
    const rug = overview.madeToOrder[0].productId as string;
    expect((await owner.post(`/admin/products/${rug}/accepting`, { accepting: false })).body.data.acceptingOrders).toBe(false);
    const rugVariant = (await owner.get(`/admin/products/${rug}`)).body.data.variants[0].id as string;
    expect((await addToCart(b.browser, rugVariant, 1, { names: 'A' })).status).toBe(409);
  });

  it('is closed to customers', async () => {
    const { variant } = await shop();
    const b = await buyer();
    expect((await b.browser.get('/admin/inventory')).status).toBe(401);
    expect((await b.browser.post(`/admin/inventory/${variant}/adjust`, { kind: 'received', change: 1, reason: 'Sneaky extra' })).status).toBe(401);
  });
});

describe('the admin order list in full', () => {
  it('gives each order complete, in one answer', async () => {
    const s = await shop(9);
    const b = await buyer();
    await addToCart(b.browser, s.variant, 2);
    const ref = (await place(b)).body.data.ref;
    await s.owner.post(`/admin/orders/${ref}/notes`, { body: 'A note' });
    const full = await s.owner.get('/admin/orders?detail=full');
    expect(full.body.data).toHaveLength(1);
    expect(full.body.data[0]).toMatchObject({
      ref, allReadyMade: true, customer: { name: b.details.name }, notes: [{ body: 'A note' }],
      items: [{ nameSnapshot: 'Plum Coaster', quantity: 2 }], history: [{ to: 'placed' }], delivery: { method: 'own' },
    });
    const one = (await s.owner.get(`/admin/orders/${ref}`)).body.data;
    expect(full.body.data[0]).toEqual(one);
  });
});

describe('the customer order list in full', () => {
  it('gives each of their own orders complete, and no one else', async () => {
    const s = await shop(9);
    const a = await buyer();
    const c = await buyer();
    for (const one of [a, c]) await addToCart(one.browser, s.variant, 1);
    const ref = (await place(a)).body.data.ref;
    await place(c);
    const full = await a.browser.get('/orders?detail=full');
    expect(full.body.data).toHaveLength(1);
    expect(full.body.data[0]).toMatchObject({ ref, history: [{ status: 'placed' }], items: [{ nameSnapshot: 'Plum Coaster' }], canCustomerCancel: true });
    expect(full.body.data[0]).toEqual((await a.browser.get(`/orders/${ref}`)).body.data);
    expect(JSON.stringify(full.body.data)).not.toContain('notes');
  });
});
