/** Page content, business settings, the contact form and enquiries (task 17). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_HOME, DEFAULT_LANDING, DEFAULT_SETTINGS } from '../src/contracts/content/defaults';
import { admin, Browser, createHarness, publicFile, type Harness } from './helpers';
import { buyer, deliver, placedOrder } from './work';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { LOG_LEVEL: 'silent', ADMIN_NOTIFY_EMAIL: 'fallback@example.com' });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const WEB = 'http://localhost:3000';
const publication = (extra: Record<string, unknown> = {}) => ({ landing: DEFAULT_LANDING, home: DEFAULT_HOME, landingReviewIds: [], productPhotos: {}, ...extra });
const message = (extra: object = {}) => ({ name: 'Asha Rao', email: 'asha@example.com', mobile: '9876500001', message: 'Do you deliver a rug to Anakapalli next week?', ...extra });
const publicGet = async (path: string) => (await new Browser(harness).get(path)).body.data;
const settingsBody = (extra: object = {}) => {
  const { serviceAreas: _areas, ...rest } = DEFAULT_SETTINGS;
  return { ...rest, ...extra };
};

describe('page content', () => {
  it('is empty until published, then readable by anyone, with uploaded pictures addressed', async () => {
    const owner = (await admin(harness)).browser;
    expect(await publicGet('/content/landing')).toEqual({ saved: null });
    const image = await publicFile(harness);
    const landing = {
      ...DEFAULT_LANDING,
      hero: { ...DEFAULT_LANDING.hero, tagline: 'Threads that stay with you' },
      story: { ...DEFAULT_LANDING.story, portrait: { fileId: image, path: null, alt: 'Our studio', cutout: false } },
    };
    const home = { ...DEFAULT_HOME, home: { ...DEFAULT_HOME.home, title: 'Good to see you' } };
    const done = await owner.put('/admin/content', publication({ landing, home }));
    expect(done.status).toBe(200);
    expect(done.body.data.publishedAt).toBeTruthy();
    const seen = await publicGet('/content/landing');
    expect(seen.saved.hero.tagline).toBe('Threads that stay with you');
    expect(seen.saved.story.portrait.url).toContain('/api/v1/assets/');
    expect((await publicGet('/content/home')).saved.home.title).toBe('Good to see you');
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'content.published'")).toHaveLength(1);
    expect(await harness.sql("SELECT 1 FROM pgboss.job WHERE name = 'site.revalidate'")).not.toHaveLength(0);
  });

  it('changes a product’s main photo from the editor, and features chosen reviews', async () => {
    const s = await placedOrder(harness);
    await deliver(s.owner, s.ref);
    const review = (await s.b.browser.post('/reviews', { orderRef: s.ref, productId: s.product.id, rating: 5, body: 'Beautiful work.' })).body.data;
    await s.owner.post(`/admin/reviews/${review.id}/moderate`, { action: 'approve' });
    const image = await publicFile(harness);
    const done = await s.owner.put('/admin/content', publication({ productPhotos: { [s.product.id]: { fileId: image, alt: 'New main photo' } }, landingReviewIds: [review.id] }));
    expect(done.body.data.landingReviewIds).toEqual([review.id]);
    expect(done.body.data.reviewChoices).toHaveLength(1);
    const product = (await publicGet('/products/plum-coaster')).product;
    expect(product.images[0]).toMatchObject({ id: image, alt: 'New main photo' });
  });

  it('refuses bad content, pictures that are not public, and everyone but the admin', async () => {
    const owner = (await admin(harness)).browser;
    const b = await buyer(harness);
    const bad = [
      publication({ landing: { ...DEFAULT_LANDING, hero: { ...DEFAULT_LANDING.hero, tagline: '' } } }),
      publication({ landing: { ...DEFAULT_LANDING, story: { ...DEFAULT_LANDING.story, pictures: DEFAULT_LANDING.story.pictures.slice(0, 2) } } }),
      publication({ landing: { ...DEFAULT_LANDING, story: { ...DEFAULT_LANDING.story, portrait: { fileId: null, path: '../secret.png', alt: 'x', cutout: false } } } }),
      publication({ landing: { ...DEFAULT_LANDING, story: { ...DEFAULT_LANDING.story, portrait: { fileId: '00000000-0000-4000-8000-000000000000', path: null, alt: 'x', cutout: false } } } }),
      publication({ home: { ...DEFAULT_HOME, homePromo: { isActive: true, title: 'Hi', body: '', linkLabel: 'Go', linkHref: '//evil.example' } } }),
    ];
    for (const body of bad) expect((await owner.put('/admin/content', body)).status).toBe(400);
    expect((await b.browser.put('/admin/content', publication())).status).toBe(401);
    expect((await new Browser(harness).get('/admin/content')).status).toBe(401);
    expect((await owner.raw('put', '/admin/content').set('Origin', 'http://localhost:3002').send(publication())).status).toBe(403);
  });
});

describe('business settings', () => {
  it('start with the shop number, are shown on the site once saved, and drive the alert emails', async () => {
    const s = await placedOrder(harness);
    expect(await publicGet('/site-settings')).toEqual({ whatsappE164: '+919014202554', phoneE164: '+919014202554', email: 'notathreadofficial@gmail.com', instagramUrl: 'https://www.instagram.com/notathreadofficial/', socialLinks: [], serviceAreas: ['Visakhapatnam', 'Anakapalli'] });
    const saved = await s.owner.put('/admin/site-settings', settingsBody({ phoneE164: '98765 00000', email: 'Hello@Shop.example', adminNotifyEmail: 'owner@shop.example', showStockNumbers: true }));
    expect(saved.body.data).toMatchObject({ phoneE164: '+919876500000', email: 'hello@shop.example' });
    const site = await publicGet('/site-settings');
    expect(site).toMatchObject({ phoneE164: '+919876500000', email: 'hello@shop.example', whatsappE164: '+919014202554' });
    expect(site).not.toHaveProperty('adminNotifyEmail');
    expect((await publicGet('/products/plum-coaster')).product.variants[0].stockQuantity).toBe(4);
    await harness.sql('DELETE FROM email_deliveries');
    await s.b.browser.put('/cart/items', { variantId: s.variantId, quantity: 1 });
    const quote = (await s.b.browser.post('/checkout/quote', { addressId: s.b.addressId })).body.data;
    await s.b.browser.raw('post', '/orders').set('X-CSRF-Token', s.b.browser.cookie('nat_csrf')!).set('Origin', WEB).set('Idempotency-Key', 'settings-order-1').send({ addressId: s.b.addressId, quoteToken: quote.quoteToken, paymentMethod: 'cod' });
    expect(await harness.sql("SELECT to_email FROM email_deliveries WHERE template = 'order_received_admin'")).toEqual([{ to_email: 'owner@shop.example' }]);
    await s.owner.put('/admin/site-settings', settingsBody({ alerts: { ...DEFAULT_SETTINGS.alerts, contactForm: false } }));
    await new Browser(harness).post('/contact', message());
    expect(await harness.sql("SELECT 1 FROM email_deliveries WHERE template = 'enquiry_received'")).toHaveLength(0);
    expect(await harness.sql("SELECT after FROM audit_logs WHERE action = 'settings.changed'")).not.toHaveLength(0);
    expect(JSON.stringify(await harness.sql("SELECT after FROM audit_logs WHERE action = 'settings.changed'"))).not.toContain('9876500000');
  });

  it('keep extra social pages in order, and refuse a link to the wrong site or a repeated site', async () => {
    const s = await placedOrder(harness);
    const links = [
      { platform: 'youtube', url: 'https://www.youtube.com/@notathread' },
      { platform: 'facebook', url: 'https://m.facebook.com/notathread' },
    ];
    expect((await s.owner.put('/admin/site-settings', settingsBody({ socialLinks: links }))).status).toBe(200);
    expect((await publicGet('/site-settings')).socialLinks).toEqual(links);
    for (const bad of [
      [{ platform: 'youtube', url: 'https://evil.example/youtube.com' }],
      [{ platform: 'youtube', url: 'http://youtube.com/@notathread' }],
      [{ platform: 'myspace', url: 'https://myspace.com/x' }],
      [links[0], links[0]],
    ]) {
      expect((await s.owner.put('/admin/site-settings', settingsBody({ socialLinks: bad }))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await publicGet('/site-settings')).socialLinks).toEqual(links);
  });

  it('refuses bad values and everyone but the admin', async () => {
    const owner = (await admin(harness)).browser;
    for (const extra of [{ phoneE164: '12345' }, { email: 'nope' }, { instagramUrl: 'https://evil.example/x' }, { lowStockDefault: -1 }]) {
      expect((await owner.put('/admin/site-settings', settingsBody(extra))).status).toBe(400);
    }
    expect((await (await buyer(harness)).browser.get('/admin/site-settings')).status).toBe(401);
  });
});

describe('the contact form', () => {
  it('saves a message for the admin and emails the business, from visitors and customers', async () => {
    const owner = (await admin(harness)).browser;
    await owner.put('/admin/site-settings', settingsBody({ email: 'hello@shop.example' }));
    expect((await new Browser(harness).post('/contact', message())).status).toBe(201);
    const b = await buyer(harness);
    expect((await b.browser.post('/contact', message({ mobile: '' }))).status).toBe(201);
    const list = await owner.get('/admin/enquiries');
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data[1]).toMatchObject({ name: 'Asha Rao', phoneE164: '+919876500001', status: 'new', subject: 'Do you deliver a rug to Anakapalli next week?' });
    const emails = await harness.sql<{ to_email: string; subject: string }>("SELECT to_email, subject FROM email_deliveries WHERE template = 'enquiry_received'");
    expect(emails.map((item) => item.to_email)).toEqual(['hello@shop.example', 'hello@shop.example']);

    const id = list.body.data[0].id;
    expect((await owner.patch(`/admin/enquiries/${id}`, { status: 'replied' })).body.data.status).toBe('replied');
    expect((await owner.post(`/admin/enquiries/${id}/notes`, { body: 'Answered by email' })).body.data.notes).toHaveLength(1);
    expect((await owner.patch(`/admin/enquiries/${id}`, { status: 'gone' })).status).toBe(400);
    expect((await owner.patch('/admin/enquiries/00000000-0000-4000-8000-000000000000', { status: 'new' })).status).toBe(404);
    expect((await b.browser.get('/admin/enquiries')).status).toBe(401);
    expect((await new Browser(harness).get('/admin/enquiries')).status).toBe(401);
  });

  it('ignores programs, refuses bad input and a missing token, and allows five an hour', async () => {
    const visitor = new Browser(harness);
    expect((await visitor.post('/contact', message({ website: 'http://spam.example' }))).status).toBe(201);
    expect(await harness.sql('SELECT 1 FROM contact_enquiries')).toHaveLength(0);
    expect((await visitor.post('/contact', message({ message: 'short' }))).status).toBe(400);
    expect((await visitor.post('/contact', message({ email: 'no' }))).status).toBe(400);
    expect((await visitor.raw('post', '/contact').set('Origin', WEB).send(message())).status).toBe(403);
    expect((await visitor.post('/contact', message())).status).toBe(201);
    expect((await visitor.post('/contact', message())).status).toBe(201);
    const limited = await visitor.post('/contact', message());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeTruthy();
  });
});
