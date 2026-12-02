/** The price calculation (D17), and the admin's offers and delivery areas. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calculatePrice, type PriceInput, type PromotionRule } from '../src/modules/pricing/pricing.engine';
import { admin, Browser, createHarness, customer, type Harness } from './helpers';

const NOW = new Date('2026-12-10T10:00:00Z');
let counter = 0;
const rule = (extra: Partial<PromotionRule> = {}): PromotionRule => {
  counter += 1;
  return {
    id: `promo-${counter}`, name: `Offer ${counter}`, kind: 'automatic', code: null, discountType: 'percent', percentBps: 1000,
    fixedPaise: null, maxDiscountPaise: null, minOrderPaise: 0, firstOrderOnly: false, collectionIds: [], stackable: false,
    startsAt: new Date('2026-12-01T00:00:00Z'), endsAt: null, usageLimitTotal: null, usageLimitPerUser: null, isActive: true,
    usedTotal: 0, usedByUser: 0, ...extra,
  };
};
const coupon = (code: string, extra: Partial<PromotionRule> = {}) => rule({ kind: 'coupon', code, ...extra });
const line = (price: number, quantity = 1, collectionId = 'c1', freeDelivery = false) => ({ unitPricePaise: price, quantity, collectionId, freeDelivery });
const price = (extra: Partial<PriceInput> = {}) =>
  calculatePrice({
    lines: [line(100000, 2)], now: NOW, couponCode: null, isFirstOrder: false, areaChargePaise: 15000, freeAbovePaise: null,
    deliveryOverridePaise: null, promotions: [], ...extra,
  });

describe('the price calculation', () => {
  it('adds up pieces and delivery with no offers', () => {
    const { breakdown } = price({ lines: [line(100000, 2), line(2550, 3)] });
    expect(breakdown).toMatchObject({ subtotalPaise: 207650, discountPaise: 0, deliveryChargePaise: 15000, taxPaise: 0, totalPaise: 222650, deliveryRule: 'area_charge' });
  });

  it('applies only the best automatic discount, rounds down and keeps to the cap', () => {
    const { breakdown } = price({
      promotions: [rule({ percentBps: 500 }), rule({ percentBps: 1000, maxDiscountPaise: 12345 }), rule({ percentBps: 333 })],
    });
    expect(breakdown.discountPaise).toBe(12345);
    expect(breakdown.appliedPromotions).toHaveLength(1);
    expect(price({ promotions: [rule({ percentBps: 333 })] }).breakdown.discountPaise).toBe(6660); // 200000 × 3.33%
  });

  it('never takes more than the order is worth', () => {
    const { breakdown } = price({ lines: [line(30000)], promotions: [rule({ discountType: 'fixed', percentBps: null, fixedPaise: 90000 })] });
    expect(breakdown).toMatchObject({ discountPaise: 30000, totalPaise: 15000 });
  });

  it('gives a first-order offer only to a first order', () => {
    const first = rule({ kind: 'first_order', discountType: 'fixed', percentBps: null, fixedPaise: 50000, firstOrderOnly: true });
    expect(price({ isFirstOrder: true, promotions: [first] }).breakdown.discountPaise).toBe(50000);
    expect(price({ isFirstOrder: false, promotions: [first] }).breakdown.discountPaise).toBe(0);
  });

  it('applies a combinable coupon to what remains after the automatic discount', () => {
    const result = price({
      couponCode: 'save5',
      promotions: [rule({ percentBps: 1000 }), coupon('SAVE5', { percentBps: 500, stackable: true })],
    });
    expect(result.breakdown.discountPaise).toBe(20000 + 9000); // 10% of 200000, then 5% of 180000
    expect(result.breakdown.appliedPromotions.map((item) => item.code)).toEqual([null, 'SAVE5']);
    expect(result.coupon).toEqual({ code: 'SAVE5', valid: true, message: null });
  });

  it('lets a coupon that cannot be combined replace a smaller automatic discount, or be refused if smaller', () => {
    const solo = coupon('BIG', { percentBps: 3000 });
    const better = price({ couponCode: 'BIG', promotions: [rule({ percentBps: 1000 }), solo] });
    expect(better.breakdown.discountPaise).toBe(60000);
    expect(better.breakdown.appliedPromotions).toHaveLength(1);
    const worse = price({ couponCode: 'BIG', promotions: [rule({ percentBps: 5000, name: 'Half off' }), solo] });
    expect(worse.breakdown.discountPaise).toBe(100000);
    expect(worse.coupon).toMatchObject({ valid: false });
    expect(worse.coupon?.message).toContain('Half off');
  });

  it('explains why a code is not accepted', () => {
    const cases: [PromotionRule, string][] = [
      [coupon('X', { isActive: false }), 'not available'],
      [coupon('X', { startsAt: new Date('2026-12-20T00:00:00Z') }), 'not started'],
      [coupon('X', { endsAt: new Date('2026-12-09T00:00:00Z') }), 'ended'],
      [coupon('X', { minOrderPaise: 500000 }), '₹5,000'],
      [coupon('X', { usageLimitTotal: 3, usedTotal: 3 }), 'fully used'],
      [coupon('X', { usageLimitPerUser: 1, usedByUser: 1 }), 'already used'],
      [coupon('X', { firstOrderOnly: true }), 'first order'],
      [coupon('X', { collectionIds: ['other'] }), 'does not apply'],
    ];
    for (const [promo, text] of cases) {
      const result = price({ couponCode: 'x', promotions: [promo] });
      expect(result.coupon?.valid, text).toBe(false);
      expect(result.coupon?.message, text).toContain(text);
      expect(result.breakdown.discountPaise).toBe(0);
    }
    expect(price({ couponCode: 'NOPE', promotions: [coupon('X')] }).coupon).toMatchObject({ valid: false, message: 'That code is not valid.' });
    // A coupon is never used without its code, and an automatic offer cannot be asked for by name.
    expect(price({ promotions: [coupon('X')] }).breakdown.discountPaise).toBe(0);
  });

  it('counts only the pieces an offer covers', () => {
    const result = price({ lines: [line(100000, 1, 'wedding'), line(100000, 1, 'rugs')], promotions: [rule({ collectionIds: ['wedding'], percentBps: 1000 })] });
    expect(result.breakdown.discountPaise).toBe(10000);
    expect(price({ lines: [line(100000, 1, 'wedding'), line(900000, 1, 'rugs')], promotions: [rule({ collectionIds: ['wedding'], minOrderPaise: 500000 })] }).breakdown.discountPaise).toBe(0);
  });

  it('sets delivery in the order: admin override, offer, product flag, order value, area', () => {
    const free = rule({ kind: 'free_delivery', discountType: 'free_delivery', percentBps: null });
    const flagged = [line(100000, 1, 'c1', true)];
    const base = { freeAbovePaise: 50000, promotions: [free], lines: flagged };
    expect(price({ ...base, deliveryOverridePaise: 7000 }).breakdown).toMatchObject({ deliveryChargePaise: 7000, deliveryRule: 'admin_override' });
    expect(price(base).breakdown).toMatchObject({ deliveryChargePaise: 0, deliveryRule: 'promotion' });
    expect(price(base).breakdown.appliedPromotions[0]).toMatchObject({ target: 'delivery', discountPaise: 15000 });
    expect(price({ ...base, promotions: [] }).breakdown).toMatchObject({ deliveryChargePaise: 0, deliveryRule: 'product_free_delivery' });
    expect(price({ ...base, promotions: [], lines: [line(100000), line(5000, 1, 'c1', true)] }).breakdown).toMatchObject({ deliveryChargePaise: 0, deliveryRule: 'free_above' });
    expect(price({ ...base, promotions: [], lines: [line(10000)] }).breakdown).toMatchObject({ deliveryChargePaise: 15000, deliveryRule: 'area_charge' });
    expect(price({ lines: [line(10000)], deliveryOverridePaise: 0 }).breakdown.deliveryChargePaise).toBe(0);
  });

  it('gives free delivery with a coupon, and checks the order value after discounts', () => {
    const result = price({ couponCode: 'SHIP', promotions: [coupon('SHIP', { discountType: 'free_delivery', percentBps: null })] });
    expect(result.breakdown).toMatchObject({ deliveryChargePaise: 0, deliveryRule: 'promotion' });
    const threshold = price({ freeAbovePaise: 190000, promotions: [rule({ percentBps: 1000 })] });
    expect(threshold.breakdown.deliveryRule).toBe('area_charge');
  });

  it('marks a PIN code that is not served', () => {
    const result = price({ areaChargePaise: null });
    expect(result.serviceable).toBe(false);
    expect(result.breakdown.deliveryChargePaise).toBe(0);
  });
});

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const offer = (extra: object = {}) => ({
  name: 'Welcome', kind: 'automatic', discountType: 'percent', value: 10, minOrderPaise: 0,
  startsAt: '2026-12-01T00:00:00.000Z', isActive: true, ...extra,
});

describe('the admin offers', () => {
  it('are created, changed and listed with their use, and every change is audited', async () => {
    const { browser } = await admin(harness);
    const made = await browser.post('/admin/promotions', offer({ kind: 'coupon', code: 'welcome10', maxDiscountPaise: 50000, usageLimit: 5, collectionIds: [] }));
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ code: 'WELCOME10', value: 10, maxDiscountPaise: 50000, usedCount: 0 });
    const [stored] = await harness.sql<{ percent_bps: number; fixed_paise: null }>('SELECT percent_bps, fixed_paise FROM promotions');
    expect(stored).toMatchObject({ percent_bps: 1000, fixed_paise: null });
    const changed = await browser.put(`/admin/promotions/${made.body.data.id}`, offer({ kind: 'coupon', code: 'WELCOME10', discountType: 'fixed', value: 25000, isActive: false }));
    expect(changed.body.data).toMatchObject({ discountType: 'fixed', value: 25000, isActive: false });
    expect((await browser.get('/admin/promotions')).body.data).toHaveLength(1);
    expect(await harness.sql("SELECT action FROM audit_logs WHERE entity_type = 'promotion' ORDER BY created_at")).toEqual([
      { action: 'pricing.promotion_created' }, { action: 'pricing.promotion_updated' },
    ]);
  });

  it('refuse bad input and a repeated code', async () => {
    const { browser } = await admin(harness);
    const bad: [string, object][] = [
      ['coupon without a code', offer({ kind: 'coupon' })],
      ['code on an automatic offer', offer({ code: 'ABC' })],
      ['percent above 100', offer({ value: 150 })],
      ['percent of zero', offer({ value: 0 })],
      ['free delivery with an amount', offer({ kind: 'free_delivery', discountType: 'free_delivery', value: 5 })],
      ['end before start', offer({ endsAt: '2026-11-01T00:00:00.000Z' })],
      ['a fraction of a paisa', offer({ discountType: 'fixed', value: 10.5 })],
      ['a code with spaces', offer({ kind: 'coupon', code: 'BAD CODE' })],
      ['a negative minimum', offer({ minOrderPaise: -1 })],
      ['an unknown kind', offer({ kind: 'secret' })],
    ];
    for (const [name, body] of bad) expect((await browser.post('/admin/promotions', body)).status, name).toBe(400);
    expect((await browser.post('/admin/promotions', offer({ kind: 'coupon', code: 'dup' }))).status).toBe(201);
    expect((await browser.post('/admin/promotions', offer({ kind: 'coupon', code: 'DUP' }))).status).toBe(409);
    expect((await browser.put('/admin/promotions/00000000-0000-4000-8000-000000000000', offer())).status).toBe(404);
    const made = (await browser.post('/admin/promotions', offer({ name: 'Two' }))).body.data;
    expect((await browser.put(`/admin/promotions/${made.id}`, offer({ kind: 'festival' }))).status).toBe(400);
  });

  it('are shown on the landing or home page only when chosen, on, and within their dates', async () => {
    const { browser } = await admin(harness);
    const make = (body: object) => browser.post('/admin/promotions', offer(body));
    await make({ name: 'Landing', showOnLanding: true });
    await make({ name: 'Home only', showOnHome: true, kind: 'first_order', discountType: 'fixed', value: 50000, minOrderPaise: 300000 });
    await make({ name: 'Off', showOnLanding: true, isActive: false });
    await make({ name: 'Ended', showOnLanding: true, startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-02-01T00:00:00.000Z' });
    await make({ name: 'Future', showOnLanding: true, startsAt: '2099-01-01T00:00:00.000Z' });
    const visitor = new Browser(harness);
    const landing = (await visitor.get('/offers?placement=landing')).body.data;
    expect(landing.map((item: { title: string }) => item.title)).toEqual(['Landing']);
    expect(landing[0].description).toBe('10% off.');
    const home = (await visitor.get('/offers?placement=home')).body.data;
    expect(home).toHaveLength(1);
    expect(home[0]).toMatchObject({ title: 'Home only', description: '₹500 off on your first order on orders of ₹3,000 or more.', code: null });
    expect((await visitor.get('/offers?placement=checkout')).status).toBe(400);
  });
});

describe('delivery areas', () => {
  it('are managed by the admin and checked by PIN code for everyone', async () => {
    const { browser } = await admin(harness);
    const made = await browser.post('/admin/service-areas', { pinCode: '530001', city: 'Visakhapatnam', chargePaise: 15000 });
    expect(made.status).toBe(201);
    await browser.post('/admin/service-areas', { pinCode: '530002', city: 'Visakhapatnam', chargePaise: 20000, isActive: false });
    const visitor = new Browser(harness);
    expect((await visitor.get('/service-areas/check?pin=530001')).body.data).toEqual({ pinCode: '530001', serviceable: true, city: 'Visakhapatnam', deliveryChargePaise: 15000, message: null });
    const off = (await visitor.get('/service-areas/check?pin=530002')).body.data;
    expect(off).toMatchObject({ serviceable: false, deliveryChargePaise: null });
    expect(off.message).toContain('Visakhapatnam and Anakapalli');
    expect((await visitor.get('/service-areas/check?pin=999999')).body.data.serviceable).toBe(false);
    for (const pin of ['12345', 'abcdef', '0123456', '']) expect((await visitor.get(`/service-areas/check?pin=${pin}`)).status, pin).toBe(400);

    await browser.put(`/admin/service-areas/${made.body.data.id}`, { pinCode: '530001', city: 'Visakhapatnam', chargePaise: 17500, isActive: true });
    expect((await visitor.get('/service-areas/check?pin=530001')).body.data.deliveryChargePaise).toBe(17500);
    expect((await browser.post('/admin/service-areas', { pinCode: '530001', city: 'X', chargePaise: 0 })).status).toBe(409);
    expect((await browser.post('/admin/service-areas', { pinCode: '53', city: 'X', chargePaise: 0 })).status).toBe(400);
    expect((await browser.delete(`/admin/service-areas/${made.body.data.id}`)).status).toBe(204);
    expect((await visitor.get('/service-areas/check?pin=530001')).body.data.serviceable).toBe(false);
    expect((await browser.delete(`/admin/service-areas/${made.body.data.id}`)).status).toBe(404);
    expect((await browser.post('/admin/service-areas', { pinCode: '530009', city: 'X', chargePaise: -1 })).status).toBe(400);
  });

  it('keep the free-delivery amount and the message for visitors outside the areas', async () => {
    const { browser } = await admin(harness);
    expect((await browser.get('/admin/service-areas')).body.data.rules).toMatchObject({ freeAbovePaise: null });
    const saved = await browser.put('/admin/delivery-rules', { freeAbovePaise: 500000, notServiceableMessage: 'Not yet, sorry.' });
    expect(saved.body.data).toEqual({ freeAbovePaise: 500000, notServiceableMessage: 'Not yet, sorry.' });
    expect((await new Browser(harness).get('/service-areas/check?pin=111111')).body.data.message).toBe('Not yet, sorry.');
    await browser.put('/admin/delivery-rules', { freeAbovePaise: null, notServiceableMessage: 'Not yet, sorry.' });
    expect((await browser.get('/admin/service-areas')).body.data.rules.freeAbovePaise).toBeNull();
    expect((await browser.put('/admin/delivery-rules', { freeAbovePaise: -5, notServiceableMessage: 'x' })).status).toBe(400);
    expect((await browser.put('/admin/delivery-rules', { freeAbovePaise: null, notServiceableMessage: '' })).status).toBe(400);
  });

  it('and offers are closed to visitors and customers', async () => {
    const visitor = new Browser(harness);
    const { browser: shopper } = await customer(harness);
    for (const who of [visitor, shopper]) {
      expect((await who.get('/admin/promotions')).status).toBe(401);
      expect((await who.post('/admin/promotions', offer())).status).toBe(401);
      expect((await who.get('/admin/service-areas')).status).toBe(401);
      expect((await who.put('/admin/delivery-rules', { freeAbovePaise: null, notServiceableMessage: 'x' })).status).toBe(401);
    }
  });
});
