// Sample data for building and testing, every row marked is_sample so it can be removed before launch.
//   npm run db:seed             add the sample data (safe to run again)
//   npm run db:seed -- --remove take all of it out
// Names, prices and PIN code charges are placeholders. Admin accounts are not seeded: npm run admin:create.
import { eq, inArray } from 'drizzle-orm';
import { loadEnv } from '../src/core/config/env';
import { createDatabase, pgError, type Db } from '../src/core/db/database';
import { collections, productVariants, products, subcategories } from '../src/core/db/schema/catalog.schema';
import { inventoryItems } from '../src/core/db/schema/inventory.schema';
import { promotions, serviceAreas } from '../src/core/db/schema/pricing.schema';
import { runScript } from './run-script';

const COLLECTIONS: { slug: string; name: string; description: string; subcategories: [string, string][] }[] = [
  {
    slug: 'wedding',
    name: 'Wedding',
    description: 'Couple monograms, names and floral borders spun in wool.',
    subcategories: [['couple-monograms', 'Couple Monograms'], ['name-boards', 'Name Boards']],
  },
  {
    slug: 'custom-frames',
    name: 'Custom Frames',
    description: 'Framed tufted artwork and mirrors, made around your idea.',
    subcategories: [['jersey-frames', 'Jersey Frames'], ['mirror-frames', 'Mirror Frames']],
  },
  {
    slug: 'pet-portraits',
    name: 'Custom Pet Portraits',
    description: 'Every whisker, ear tilt and soulful gaze held in yarn.',
    subcategories: [['dog-portraits', 'Dog Portraits'], ['cat-portraits', 'Cat Portraits']],
  },
  {
    slug: 'mini-crafts',
    name: 'Mini Crafts',
    description: 'Small tufted pieces for desks, bags and gifting.',
    subcategories: [['desk-holders', 'Desk Holders'], ['mats', 'Mats'], ['coasters', 'Coasters']],
  },
  {
    slug: 'custom-rugs',
    name: 'Custom Rugs',
    description: 'Sculpted rugs in the shapes and characters you love.',
    subcategories: [['food-shapes', 'Food Shapes'], ['character-rugs', 'Character Rugs']],
  },
];

interface Variant {
  size?: string;
  colour?: string;
  rupees: number;
  /** Only ready-made pieces keep stock. */
  stock?: number;
}

interface SampleProduct {
  slug: string;
  name: string;
  collection: string;
  subcategory: string;
  type: 'ready_made' | 'made_to_order' | 'quotation_only';
  status?: 'draft' | 'archived';
  leadTimeDays?: number;
  featured?: boolean;
  variants?: Variant[];
}

const PRODUCTS: SampleProduct[] = [
  { slug: 'biscuit-rug', name: 'Biscuit Rug', collection: 'custom-rugs', subcategory: 'food-shapes', type: 'made_to_order', leadTimeDays: 14, featured: true, variants: [{ size: '60 × 40 cm', rupees: 8999 }, { size: '90 × 60 cm', rupees: 12999 }] },
  { slug: 'couple-monogram-wedding-piece', name: 'Couple Monogram Piece', collection: 'wedding', subcategory: 'couple-monograms', type: 'made_to_order', leadTimeDays: 10, featured: true, variants: [{ size: '45 cm round', rupees: 7499 }] },
  { slug: 'golden-soul-pet-portrait', name: 'Golden Soul Pet Portrait', collection: 'pet-portraits', subcategory: 'dog-portraits', type: 'quotation_only', featured: true },
  { slug: 'panda-spectacle-holder', name: 'Panda Spectacle Holder', collection: 'mini-crafts', subcategory: 'desk-holders', type: 'ready_made', featured: true, variants: [{ colour: 'Black and white', rupees: 3499, stock: 6 }] },
  { slug: 'framed-jersey-tribute', name: 'Framed Jersey Tribute', collection: 'custom-frames', subcategory: 'jersey-frames', type: 'quotation_only' },
  { slug: 'bow-mirror-frame', name: 'Bow Mirror Frame', collection: 'custom-frames', subcategory: 'mirror-frames', type: 'made_to_order', leadTimeDays: 12, variants: [{ size: '30 cm', rupees: 4999 }] },
  { slug: 'game-controller-mats', name: 'Game Controller Mats', collection: 'mini-crafts', subcategory: 'mats', type: 'ready_made', variants: [{ colour: 'Grey', rupees: 1899, stock: 4 }] },
  { slug: 'web-hero-round-rug', name: 'Web Hero Round Rug', collection: 'custom-rugs', subcategory: 'character-rugs', type: 'quotation_only' },
  { slug: 'tufted-coaster-set', name: 'Tufted Coaster Set', collection: 'mini-crafts', subcategory: 'coasters', type: 'ready_made', variants: [{ colour: 'Lavender', rupees: 1299, stock: 2 }, { colour: 'Sand', rupees: 1299, stock: 0 }, { colour: 'Plum', rupees: 1299, stock: 11 }] },
  { slug: 'mini-bag-charm', name: 'Mini Bag Charm', collection: 'mini-crafts', subcategory: 'desk-holders', type: 'ready_made', status: 'draft', variants: [{ colour: 'Peach', rupees: 599, stock: 0 }] },
  { slug: 'name-board-classic', name: 'Classic Name Board', collection: 'wedding', subcategory: 'name-boards', type: 'made_to_order', status: 'archived', leadTimeDays: 8, variants: [{ size: '60 × 30 cm', rupees: 5499 }] },
  { slug: 'floral-initials-name-board', name: 'Floral Initials Name Board', collection: 'wedding', subcategory: 'name-boards', type: 'made_to_order', leadTimeDays: 10, variants: [{ size: '50 × 30 cm', rupees: 4499 }] },
  { slug: 'window-cat-portrait', name: 'Window Cat Portrait', collection: 'pet-portraits', subcategory: 'cat-portraits', type: 'quotation_only' },
  { slug: 'sunburst-round-rug', name: 'Sunburst Round Rug', collection: 'custom-rugs', subcategory: 'character-rugs', type: 'made_to_order', leadTimeDays: 12, variants: [{ size: '75 cm round', rupees: 6999 }] },
  { slug: 'cloud-desk-mat', name: 'Cloud Desk Mat', collection: 'mini-crafts', subcategory: 'mats', type: 'ready_made', variants: [{ colour: 'White', rupees: 1499, stock: 5 }] },
];

const AREAS: [pin: string, city: string, rupees: number, active: boolean][] = [
  ['530001', 'Visakhapatnam', 150, true], ['530002', 'Visakhapatnam', 150, true], ['530003', 'Visakhapatnam', 150, true],
  ['530013', 'Visakhapatnam', 150, true], ['530016', 'Visakhapatnam', 150, true], ['530017', 'Visakhapatnam', 150, true],
  ['530045', 'Visakhapatnam', 200, false], ['531001', 'Anakapalli', 250, true], ['531002', 'Anakapalli', 250, true],
];

async function add(db: Db) {
  for (const [index, item] of COLLECTIONS.entries()) {
    await db
      .insert(collections)
      .values({ slug: item.slug, name: item.name, description: item.description, sortOrder: index + 1, isSample: true })
      .onConflictDoNothing();
  }
  const collectionIds = new Map(
    (await db.select({ id: collections.id, slug: collections.slug }).from(collections)).map((row) => [row.slug, row.id]),
  );
  for (const item of COLLECTIONS) {
    for (const [index, [slug, name]] of item.subcategories.entries()) {
      await db
        .insert(subcategories)
        .values({ collectionId: collectionIds.get(item.slug)!, slug, name, sortOrder: index + 1, isSample: true })
        .onConflictDoNothing();
    }
  }
  const subcategoryIds = new Map(
    (await db.select().from(subcategories)).map((row) => [`${row.collectionId}/${row.slug}`, row.id]),
  );

  let added = 0;
  for (const item of PRODUCTS) {
    const collectionId = collectionIds.get(item.collection)!;
    const [product] = await db
      .insert(products)
      .values({
        slug: item.slug,
        name: item.name,
        description: 'Sample product used while building. Replace it with the real story, materials and care notes.',
        collectionId,
        subcategoryId: subcategoryIds.get(`${collectionId}/${item.subcategory}`),
        fulfilmentType: item.type,
        status: item.status ?? 'published',
        leadTimeDays: item.leadTimeDays,
        isFeatured: item.featured ?? false,
        customisationFields:
          item.type === 'made_to_order'
            ? [{ key: 'names', label: 'Names or initials', type: 'text', required: true }]
            : [],
        isSample: true,
      })
      .onConflictDoNothing()
      .returning({ id: products.id });
    if (!product) continue;
    added += 1;
    for (const [index, variant] of (item.variants ?? []).entries()) {
      const [row] = await db
        .insert(productVariants)
        .values({
          productId: product.id,
          sku: `SAMPLE-${item.slug}-${index + 1}`.toUpperCase(),
          size: variant.size,
          colour: variant.colour,
          pricePaise: variant.rupees * 100,
          sortOrder: index + 1,
        })
        .returning({ id: productVariants.id });
      if (variant.stock !== undefined) {
        await db.insert(inventoryItems).values({ variantId: row!.id, quantityOnHand: variant.stock, lowStockThreshold: 3 });
      }
    }
  }

  for (const [pinCode, city, rupees, isActive] of AREAS) {
    await db
      .insert(serviceAreas)
      .values({ pinCode, city, baseDeliveryChargePaise: rupees * 100, isActive, isSample: true })
      .onConflictDoNothing();
  }

  const offers: (typeof promotions.$inferInsert)[] = [
    { kind: 'first_order', name: 'Sample first order welcome', discountType: 'fixed', fixedPaise: 50_000, minOrderPaise: 300_000, firstOrderOnly: true, usageLimitPerUser: 1, startsAt: new Date('2026-11-01T00:00:00Z'), isSample: true },
    { kind: 'coupon', code: 'SAMPLE500', name: 'Sample coupon', discountType: 'fixed', fixedPaise: 50_000, minOrderPaise: 500_000, stackable: true, usageLimitPerUser: 1, startsAt: new Date('2026-11-10T00:00:00Z'), isSample: true },
  ];
  const existing = await db.select({ name: promotions.name }).from(promotions).where(inArray(promotions.name, offers.map((offer) => offer.name)));
  for (const offer of offers.filter((item) => !existing.some((row) => row.name === item.name))) {
    await db.insert(promotions).values(offer);
  }

  console.log(
    `Sample data ready: ${COLLECTIONS.length} collections, ${PRODUCTS.length} products (${added} new), ${AREAS.length} PIN codes.`,
  );
}

async function remove(db: Db) {
  // Variants, pictures and stock go with their product.
  await db.delete(products).where(eq(products.isSample, true));
  await db.delete(subcategories).where(eq(subcategories.isSample, true));
  await db.delete(collections).where(eq(collections.isSample, true));
  await db.delete(promotions).where(eq(promotions.isSample, true));
  await db.delete(serviceAreas).where(eq(serviceAreas.isSample, true));
  console.log('Sample data removed.');
}

await runScript(async () => {
  const env = loadEnv();
  const removing = process.argv.includes('--remove');
  if (env.NODE_ENV === 'production' && !removing) throw new Error('Sample data is not added in production.');
  const database = createDatabase(env.DATABASE_URL, 2, () => undefined);
  try {
    await database.withTx((tx) => (removing ? remove(tx.db) : add(tx.db)));
  } catch (error) {
    if (pgError(error)?.code === '23503') {
      throw new Error('Some sample rows are used by orders, requests or real records. Nothing was changed.');
    }
    throw error;
  } finally {
    await database.close();
  }
});
