/** Collections and products: what the admin saves and what visitors see. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, Browser, createHarness, customer, publicFile, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness();
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

async function shop() {
  const owner = await admin(harness);
  const wedding = (await owner.browser.post('/admin/collections', { name: 'Wedding', slug: 'wedding' })).body.data;
  const minis = (await owner.browser.post('/admin/collections', { name: 'Mini Crafts', slug: 'mini-crafts' })).body.data;
  const subcategory = (
    await owner.browser.post('/admin/subcategories', { collectionId: minis.id, name: 'Coasters', slug: 'coasters' })
  ).body.data;
  return { ...owner, wedding, minis, subcategory };
}

const readyMade = (collectionId: string, extra: object = {}) => ({
  name: 'Plum Coaster',
  slug: 'plum-coaster',
  description: 'A soft tufted coaster.',
  collectionId,
  fulfilmentType: 'ready_made',
  variants: [{ sku: 'coaster-plum', colour: 'Plum', pricePaise: 129900, openingStock: 5 }],
  ...extra,
});

const visitor = () => new Browser(harness);

describe('admin catalogue', () => {
  it('creates a product with variants, opening stock, pictures and an audit record', async () => {
    const { browser, minis, subcategory } = await shop();
    const file = await publicFile(harness);
    const response = await browser.post(
      '/admin/products',
      readyMade(minis.id, { subcategoryId: subcategory.id, images: [{ fileId: file, alt: 'A plum coaster' }] }),
    );
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      status: 'draft',
      slug: 'plum-coaster',
      variants: [{ sku: 'COASTER-PLUM', pricePaise: 129900, stockQuantity: 5 }],
      images: [{ alt: 'A plum coaster' }],
    });
    expect(await harness.sql("SELECT quantity_on_hand FROM inventory_items")).toEqual([{ quantity_on_hand: 5 }]);
    expect(await harness.sql("SELECT delta, reason FROM stock_movements")).toEqual([{ delta: 5, reason: 'restock' }]);
    expect(await harness.sql("SELECT actor_role FROM audit_logs WHERE action = 'catalog.product_created'")).toHaveLength(1);
    expect(await harness.sql("SELECT 1 FROM pgboss.job WHERE name = 'site.revalidate'")).not.toHaveLength(0);
  });

  it('keeps drafts private, publishes, unpublishes and archives', async () => {
    const { browser, minis } = await shop();
    const product = (await browser.post('/admin/products', readyMade(minis.id))).body.data;
    expect((await visitor().get('/products')).body.data.items).toHaveLength(0);
    expect((await visitor().get('/products/plum-coaster')).status).toBe(404);

    expect((await browser.post(`/admin/products/${product.id}/publish`)).body.data.status).toBe('published');
    expect((await visitor().get('/products')).body.data.items).toHaveLength(1);
    expect((await visitor().get('/products/plum-coaster')).body.data.product.name).toBe('Plum Coaster');

    await browser.post(`/admin/products/${product.id}/unpublish`);
    expect((await visitor().get('/products/plum-coaster')).status).toBe(404);
    await browser.post(`/admin/products/${product.id}/publish`);
    await browser.post(`/admin/products/${product.id}/archive`);
    expect((await visitor().get('/products')).body.data.items).toHaveLength(0);
    const actions = await harness.sql<{ action: string }>("SELECT action FROM audit_logs WHERE entity_type = 'product' ORDER BY created_at");
    expect(actions.map((row) => row.action)).toEqual([
      'catalog.product_created',
      'catalog.product_published',
      'catalog.product_unpublished',
      'catalog.product_published',
      'catalog.product_archived',
    ]);
  });

  it('refuses to publish a priced product that has no price, and hidden collections', async () => {
    const { browser, minis } = await shop();
    const quote = await browser.post('/admin/products', { ...readyMade(minis.id), fulfilmentType: 'quotation_only', variants: [] });
    expect(quote.status).toBe(201);
    expect((await browser.post(`/admin/products/${quote.body.data.id}/publish`)).status).toBe(200);
    const noPrice = await browser.post('/admin/products', { ...readyMade(minis.id), slug: 'x', variants: [] });
    expect(noPrice.status).toBe(400);
    const made = (await browser.post('/admin/products', readyMade(minis.id, { slug: 'y' }))).body.data;
    await browser.put(`/admin/collections/${minis.id}`, { name: 'Mini Crafts', slug: 'mini-crafts', isVisible: false });
    expect((await browser.post(`/admin/products/${made.id}/publish`)).status).toBe(400);
  });

  it('turns off removed variants instead of deleting them, and reuses a variant added back', async () => {
    const { browser, minis } = await shop();
    const product = (
      await browser.post('/admin/products', readyMade(minis.id, {
        variants: [
          { sku: 'A', colour: 'Plum', pricePaise: 1000, openingStock: 2 },
          { sku: 'B', colour: 'Sand', pricePaise: 2000, openingStock: 3 },
        ],
      }))
    ).body.data;
    const first = product.variants[0];
    const input = (variants: object[]) => readyMade(minis.id, { variants });
    const removed = await browser.put(`/admin/products/${product.id}`, input([{ id: first.id, sku: 'A', pricePaise: 1500 }]));
    expect(removed.body.data.variants).toHaveLength(1);
    expect(removed.body.data.variants[0]).toMatchObject({ pricePaise: 1500, stockQuantity: 2 });
    expect(await harness.sql('SELECT 1 FROM product_variants')).toHaveLength(2);
    const back = await browser.put(`/admin/products/${product.id}`, input([{ sku: 'A', pricePaise: 1500 }, { sku: 'B', pricePaise: 2500 }]));
    expect(back.body.data.variants.map((item: { sku: string; stockQuantity: number }) => [item.sku, item.stockQuantity])).toEqual([['A', 2], ['B', 3]]);
    expect(await harness.sql('SELECT 1 FROM product_variants')).toHaveLength(2);
    // Stock changes only through the inventory screen.
    expect(await harness.sql("SELECT 1 FROM stock_movements")).toHaveLength(2);
  });

  it('rejects bad input, a repeated web address or SKU, and pictures that are not public and ready', async () => {
    const { browser, minis, wedding } = await shop();
    expect((await browser.post('/admin/products', { ...readyMade(minis.id), name: '' })).status).toBe(400);
    expect((await browser.post('/admin/products', { ...readyMade(minis.id), slug: 'Not A Slug' })).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade(minis.id, { variants: [{ sku: 'a', pricePaise: -5 }] }))).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade(minis.id, { variants: [{ sku: 'a', pricePaise: 1.5 }] }))).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade(minis.id, { variants: [{ sku: 'a', pricePaise: 5 }, { sku: 'A', pricePaise: 5 }] }))).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade('00000000-0000-4000-8000-000000000000'))).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade(minis.id, { images: [{ fileId: '00000000-0000-4000-8000-000000000000', alt: 'x' }] }))).status).toBe(400);
    const [privateRow] = await harness.sql<{ id: string }>(
      "INSERT INTO file_assets (purpose, bucket, object_key, mime_type, size_bytes, status) VALUES ('request', 'private', 'k1', 'image/png', 10, 'ready') RETURNING id",
    );
    expect((await browser.post('/admin/products', readyMade(minis.id, { images: [{ fileId: privateRow!.id, alt: 'x' }] }))).status).toBe(400);
    expect((await browser.post('/admin/products', readyMade(minis.id))).status).toBe(201);
    expect((await browser.post('/admin/products', readyMade(minis.id))).status).toBe(409);
    expect((await browser.post('/admin/products', readyMade(wedding.id, { slug: 'other' }))).status).toBe(409);
    // A subcollection of another collection.
    const sub = (await browser.post('/admin/subcategories', { collectionId: wedding.id, name: 'Boards', slug: 'boards' })).body.data;
    expect((await browser.post('/admin/products', readyMade(minis.id, { slug: 'z', subcategoryId: sub.id }))).status).toBe(400);
  });

  it('is closed to visitors, customers and requests without the CSRF token', async () => {
    const { minis } = await shop();
    expect((await visitor().get('/admin/products')).status).toBe(401);
    expect((await visitor().post('/admin/products', readyMade(minis.id))).status).toBe(401);
    const { browser: shopper } = await customer(harness);
    expect((await shopper.get('/admin/products')).status).toBe(401);
    const owner = await admin(harness, { name: 'Other', email: 'other@example.com', password: 'another-long-password' });
    expect((await owner.browser.raw('post', '/admin/products').send(readyMade(minis.id))).status).toBe(403);
  });

  it('features products, reorders collections and records both', async () => {
    const { browser, minis, wedding } = await shop();
    const product = (await browser.post('/admin/products', readyMade(minis.id))).body.data;
    await browser.post(`/admin/products/${product.id}/publish`);
    expect((await visitor().get('/products?featured=true')).body.data.items).toHaveLength(0);
    expect((await browser.post(`/admin/products/${product.id}/feature`, { featured: true })).body.data.isFeatured).toBe(true);
    expect((await visitor().get('/products?featured=true')).body.data.items).toHaveLength(1);
    expect((await browser.post('/admin/collections/reorder', { ids: [minis.id, wedding.id] })).status).toBe(204);
    expect((await visitor().get('/collections')).body.data.map((item: { slug: string }) => item.slug)).toEqual(['mini-crafts', 'wedding']);
    expect((await browser.post('/admin/collections/reorder', { ids: [minis.id, minis.id] })).status).toBe(400);
  });
});

describe('the public shop', () => {
  async function stocked() {
    const { browser, minis, wedding, subcategory } = await shop();
    const make = async (body: object) => {
      const created = (await browser.post('/admin/products', body)).body.data;
      await browser.post(`/admin/products/${created.id}/publish`);
      return created;
    };
    await make(readyMade(minis.id, { name: 'Plum Coaster', slug: 'plum-coaster', subcategoryId: subcategory.id, isFeatured: true }));
    await make(readyMade(minis.id, { name: 'Sand Coaster', slug: 'sand-coaster', variants: [{ sku: 's1', size: 'Small', pricePaise: 90000, openingStock: 0 }] }));
    await make(readyMade(wedding.id, {
      name: 'Monogram Piece', slug: 'monogram', description: 'Names in wool', fulfilmentType: 'made_to_order', leadTimeDays: 10,
      variants: [{ sku: 'm1', size: '45 cm', pricePaise: 749900 }, { sku: 'm2', size: '60 cm', pricePaise: 999900 }],
    }));
    await make({ ...readyMade(wedding.id, { name: 'Portrait', slug: 'portrait', description: 'A pet in yarn' }), fulfilmentType: 'quotation_only', variants: [] });
    return { minis, wedding };
  }
  const slugs = async (query: string) =>
    ((await visitor().get(`/products?${query}`)).body.data.items as { slug: string }[]).map((item) => item.slug);

  it('searches, filters and sorts', async () => {
    await stocked();
    expect((await slugs('')).sort()).toEqual(['monogram', 'plum-coaster', 'portrait', 'sand-coaster']);
    expect(await slugs('q=coaster&sort=price_asc')).toEqual(['sand-coaster', 'plum-coaster']);
    expect(await slugs('q=wool')).toEqual(['monogram']);
    expect(await slugs('q=%25')).toEqual([]);
    expect(await slugs('collection=wedding&sort=price_desc')).toEqual(['monogram', 'portrait']);
    expect(await slugs('subcategory=coasters')).toEqual(['plum-coaster']);
    expect(await slugs('minPrice=100000&maxPrice=800000&sort=price_asc')).toEqual(['plum-coaster', 'monogram']);
    expect(await slugs('size=60%20cm')).toEqual(['monogram']);
    expect(await slugs('type=quotation_only')).toEqual(['portrait']);
    expect(await slugs('availability=in_stock&collection=mini-crafts')).toEqual(['plum-coaster']);
    expect((await slugs('sort=newest'))[0]).toBe('portrait');
  });

  it('pages the answer and offers filters that can match', async () => {
    await stocked();
    const first = await visitor().get('/products?pageSize=3&page=1&sort=price_asc');
    expect(first.body.meta.pagination).toEqual({ page: 1, pageSize: 3, totalItems: 4, totalPages: 2 });
    expect(first.body.data.items).toHaveLength(3);
    expect((await visitor().get('/products?pageSize=3&page=2')).body.data.items).toHaveLength(1);
    expect(first.body.data.facets).toMatchObject({ sizes: ['45 cm', '60 cm', 'Small'], hasRatings: false });
    expect(first.body.data.facets.types.sort()).toEqual(['made_to_order', 'quotation_only', 'ready_made']);
  });

  it('refuses a malformed query', async () => {
    for (const query of ['sort=cheapest', 'page=0', 'pageSize=500', 'minPrice=abc', 'type=x', 'collection=Bad Slug']) {
      expect((await visitor().get(`/products?${query}`)).status, query).toBe(400);
    }
  });

  it('shows stock honestly: in stock, sold out, and a count only when the admin chose to show it', async () => {
    const { minis } = await stocked();
    const detail = (await visitor().get('/products/sand-coaster')).body.data.product;
    expect(detail.variants[0]).toMatchObject({ inStock: false, stockQuantity: null });
    const plum = (await visitor().get('/products/plum-coaster')).body.data.product;
    expect(plum.variants[0]).toMatchObject({ inStock: true, stockQuantity: null });
    const owner = await admin(harness, { name: 'Two', email: 'two@example.com', password: 'another-long-password' });
    const row = (await owner.browser.get('/admin/products?q=plum')).body.data[0];
    await owner.browser.put(`/admin/products/${row.id}`, readyMade(minis.id, { showStock: true, variants: [{ id: row.variants[0].id, sku: 'coaster-plum', pricePaise: 129900 }] }));
    expect((await visitor().get('/products/plum-coaster')).body.data.product.variants[0].stockQuantity).toBe(5);
  });

  it('lists collections with visible subcollections only, and hides a hidden collection and its products', async () => {
    const { browser, minis } = await shop();
    await browser.post('/admin/subcategories', { collectionId: minis.id, name: 'Hidden', slug: 'hidden', isVisible: false });
    const collections = (await visitor().get('/collections')).body.data;
    expect(collections.map((item: { slug: string }) => item.slug)).toEqual(['wedding', 'mini-crafts']);
    expect(collections[1].subcategories.map((item: { slug: string }) => item.slug)).toEqual(['coasters']);
    expect((await visitor().get('/collections/mini-crafts')).status).toBe(200);
    const product = (await browser.post('/admin/products', readyMade(minis.id))).body.data;
    await browser.post(`/admin/products/${product.id}/publish`);
    await browser.put(`/admin/collections/${minis.id}`, { name: 'Mini Crafts', slug: 'mini-crafts', isVisible: false });
    expect((await visitor().get('/collections/mini-crafts')).status).toBe(404);
    expect((await visitor().get('/products/plum-coaster')).status).toBe(404);
    expect((await visitor().get('/products')).body.data.items).toHaveLength(0);
  });
});
