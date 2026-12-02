/** Review eligibility, moderation, featuring, public reading and ratings (task 16). */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REVIEW_MOVES } from '../src/contracts/reviews';
import type { ReviewStatus } from '../src/contracts/enums';
import { Browser, createHarness, type Harness } from './helpers';
import { buyer, deliver, newRequest, placedOrder, privateFile, quotationInput, submit, type Shop } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { LOG_LEVEL: 'silent', ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const write = (s: Shop, extra: object = {}) =>
  s.b.browser.post('/reviews', { orderRef: s.ref, productId: s.product.id, rating: 4, body: 'Soft and neatly made.', ...extra });

const product = async (s: Shop) => (await new Browser(harness).get('/products/plum-coaster')).body.data.product;
const publicReviews = async () => (await new Browser(harness).get('/products/plum-coaster/reviews')).body.data;
const moderate = (s: Shop, id: string, action: string, reason = 'Checked and decided') => s.owner.post(`/admin/reviews/${id}/moderate`, { action, reason });

describe('who may write a review', () => {
  it('is only a customer whose order was delivered, once for each piece', async () => {
    const s = await placedOrder(harness);
    expect((await s.b.browser.get('/reviews/eligible')).body.data).toEqual([]);
    expect((await write(s)).status).toBe(403);
    await deliver(s.owner, s.ref);
    const targets = (await s.b.browser.get('/reviews/eligible')).body.data;
    expect(targets).toMatchObject([{ orderRef: s.ref, productId: s.product.id, name: 'Plum Coaster', review: null }]);

    const other = await buyer(harness);
    expect((await other.browser.post('/reviews', { orderRef: s.ref, productId: s.product.id, rating: 5, body: 'Not mine at all' })).status).toBe(403);
    expect((await new Browser(harness).get('/reviews/eligible')).status).toBe(401);
    expect((await s.owner.get('/reviews/eligible')).status).toBe(401);
    expect((await write(s, { productId: null })).status).toBe(403);
    for (const bad of [{ rating: 0 }, { rating: 6 }, { body: 'no' }, { photoFileIds: ['x'] }]) expect((await write(s, bad)).status).toBe(400);
    const four = await Promise.all([1, 2, 3, 4].map(() => privateFile(harness, s.b.user.id, 'review')));
    expect((await write(s, { photoFileIds: four })).status).toBe(400);
    expect((await write(s, { photoFileIds: [await privateFile(harness, other.user.id, 'review')] })).status).toBe(400);
    expect((await write(s, { photoFileIds: [await privateFile(harness, s.b.user.id, 'request')] })).status).toBe(400);

    const [a, b] = await Promise.all([write(s), write(s)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await s.b.browser.get('/reviews/eligible')).body.data[0].review).toMatchObject({ status: 'pending', rating: 4 });
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'review_received_admin'")).toHaveLength(1);
  });

  it('includes a delivered custom order, reviewed as a whole', async () => {
    const s = await placedOrder(harness);
    const ref = (await submit(s.b, newRequest())).body.data.request.ref;
    await s.owner.post(`/admin/custom-orders/${ref}/quotations`, quotationInput());
    await s.owner.post(`/admin/custom-orders/${ref}/quotations/1/send`);
    await s.b.browser.post(`/custom-orders/${ref}/quotations/1/accept`, { addressId: s.b.addressId });
    await deliver(s.owner, ref);
    const made = await s.b.browser.post('/reviews', { orderRef: ref, productId: null, rating: 5, body: 'The portrait is wonderful.' });
    expect(made.status).toBe(201);
    expect((await s.b.browser.post('/reviews', { orderRef: ref, productId: null, rating: 5, body: 'Once more please' })).status).toBe(409);
    await moderate(s, made.body.data.id, 'approve');
    const featured = (await new Browser(harness).get('/reviews/featured?placement=landing')).body.data;
    expect(featured).toMatchObject([{ productName: 'Custom order', rating: 5, image: null }]);
  });
});

describe('editing and moderation', () => {
  it('lets the writer edit until approved, then shows it publicly and updates the rating', async () => {
    const s = await placedOrder(harness);
    await deliver(s.owner, s.ref);
    const photo = await privateFile(harness, s.b.user.id, 'review');
    const id = (await write(s, { photoFileIds: [photo] })).body.data.id;
    expect(await publicReviews()).toEqual({ reviews: [], average: null, count: 0 });
    expect((await new Browser(harness).get('/reviews/featured?placement=landing')).body.data).toEqual([]);
    expect((await new Browser(harness).get(`/reviews/${id}/photos/${photo}`)).status).toBe(404);

    const edited = await s.b.browser.patch(`/reviews/${id}`, { rating: 5, body: 'Even better after a week.', photoFileIds: [photo] });
    expect(edited.body.data).toMatchObject({ rating: 5, status: 'pending' });
    const other = await buyer(harness);
    expect((await other.browser.patch(`/reviews/${id}`, { rating: 1, body: 'hijack' })).status).toBe(404);

    expect((await s.b.browser.post(`/admin/reviews/${id}/moderate`, { action: 'approve' })).status).toBe(401);
    expect((await moderate(s, id, 'reject', 'no')).status).toBe(400);
    expect((await moderate(s, id, 'approve')).body.data).toMatchObject({ status: 'approved', productName: 'Plum Coaster', orderRef: s.ref });
    expect((await s.b.browser.patch(`/reviews/${id}`, { rating: 1, body: 'changed my mind' })).status).toBe(409);
    const shown = await publicReviews();
    expect(shown).toMatchObject({ count: 1, average: 5, reviews: [{ rating: 5, userDisplayName: expect.stringMatching(/^Test \d\.$|^Test P\.|^Test /) }] });
    expect(JSON.stringify(shown)).not.toContain(s.ref);
    expect(await product(s)).toMatchObject({ ratingAverage: 5, ratingCount: 1 });
    expect(shown.reviews[0].images[0].url).toBe(`/api/v1/reviews/${id}/photos/${photo}`);
    // The record exists but no bytes were uploaded in this test, so the picture itself is missing.
    expect((await request(harness.app).get(shown.reviews[0].images[0].url)).status).toBe(404);

    await moderate(s, id, 'hide');
    expect((await publicReviews()).count).toBe(0);
    expect(await product(s)).toMatchObject({ ratingAverage: null, ratingCount: 0 });
    expect((await new Browser(harness).get(`/reviews/${id}/photos/${photo}`)).status).toBe(404);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action IN ('review.approved','review.hidden')")).toHaveLength(2);
  });

  it('allows exactly the listed moves, and features only approved reviews', async () => {
    const s = await placedOrder(harness);
    await deliver(s.owner, s.ref);
    const id = (await write(s, { body: 'Call me on 98765 43210' })).body.data.id;
    expect((await s.owner.get('/admin/reviews?status=pending')).body.data[0].flag).toContain('phone number');
    for (const from of Object.keys(REVIEW_MOVES) as ReviewStatus[]) {
      for (const action of ['approve', 'reject', 'hide'] as const) {
        await harness.sql('UPDATE reviews SET status = $1, featured_on_landing = false, featured_on_home = false', [from]);
        const response = await moderate(s, id, action);
        expect(response.status, `${from} ${action}`).toBe(REVIEW_MOVES[from].includes(action) ? 200 : 409);
      }
    }
    await harness.sql("UPDATE reviews SET status = 'pending'");
    expect((await s.owner.patch(`/admin/reviews/${id}/feature`, { onHome: true })).status).toBe(409);
    await moderate(s, id, 'approve');
    expect((await s.owner.patch(`/admin/reviews/${id}/feature`, { onHome: true, onLanding: true })).body.data).toMatchObject({ featuredOnHome: true, featuredOnLanding: true });
    expect((await new Browser(harness).get('/reviews/featured?placement=home')).body.data).toHaveLength(1);
    expect((await moderate(s, id, 'hide')).body.data).toMatchObject({ featuredOnHome: false, featuredOnLanding: false });
    expect((await new Browser(harness).get('/reviews/featured?placement=home')).body.data).toEqual([]);
    expect((await s.owner.patch(`/admin/reviews/${id}/feature`, {})).status).toBe(400);
    expect((await new Browser(harness).get('/products/nothing-here/reviews')).status).toBe(404);
  });
});
