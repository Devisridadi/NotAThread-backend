// Sample data for building and testing, every row marked is_sample so it can be removed before launch.
//   npm run db:seed             add the sample data (safe to run again)
//   npm run db:seed -- --remove take all of it out
// Names, prices and PIN code charges are placeholders. Admin accounts are not seeded: npm run admin:create.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray, like } from 'drizzle-orm';
import { loadEnv } from '../src/core/config/env';
import { createDatabase, pgError, type Db } from '../src/core/db/database';
import { collections, productImages, productVariants, products, subcategories } from '../src/core/db/schema/catalog.schema';
import { fileAssets } from '../src/core/db/schema/files.schema';
import { createSealer } from '../src/core/crypto/crypto';
import { createLocalStorage, type LocalStorage } from '../src/core/storage/local-storage';
import { encodeImage } from '../src/core/images/encode-image';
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
  { slug: 'anniversary-name-plaque', name: 'Anniversary Name Plaque', collection: 'wedding', subcategory: 'name-boards', type: 'made_to_order', leadTimeDays: 8, variants: [{ size: '40 × 25 cm', rupees: 3999 }] },
  { slug: 'floral-couple-wall-hanging', name: 'Floral Couple Wall Hanging', collection: 'wedding', subcategory: 'couple-monograms', type: 'made_to_order', leadTimeDays: 12, variants: [{ size: '50 cm round', rupees: 6499 }] },
  { slug: 'round-mirror-frame', name: 'Round Mirror Frame', collection: 'custom-frames', subcategory: 'mirror-frames', type: 'made_to_order', leadTimeDays: 12, variants: [{ size: '40 cm', rupees: 5499 }] },
  { slug: 'sports-number-frame', name: 'Sports Number Frame', collection: 'custom-frames', subcategory: 'jersey-frames', type: 'quotation_only' },
  { slug: 'dog-portrait-keepsake', name: 'Dog Portrait Keepsake', collection: 'pet-portraits', subcategory: 'dog-portraits', type: 'quotation_only' },
  { slug: 'pet-memorial-portrait', name: 'Pet Memorial Portrait', collection: 'pet-portraits', subcategory: 'cat-portraits', type: 'quotation_only' },
  { slug: 'heart-shaped-rug', name: 'Heart Shaped Rug', collection: 'custom-rugs', subcategory: 'character-rugs', type: 'made_to_order', leadTimeDays: 14, variants: [{ size: '70 × 70 cm', rupees: 7499 }] },
];

/** The sample pictures that ship with the web app (cut-outs and photographs). */
const SAMPLE_PICTURES = join(dirname(fileURLToPath(import.meta.url)), '../../web/public/images');
const COLLECTION_PICTURES: Record<string, [file: string, alt: string]> = {
  wedding: ['collections/wedding-monogram.webp', 'Tufted wedding monogram reading S and S, with a floral border'],
  'custom-frames': ['collections/frame-jersey-seven.webp', 'Framed tufted jersey with a blue number seven'],
  'pet-portraits': ['photos/pet-portrait.jpg', 'Tufted portrait of a golden retriever on a plum background'],
  'mini-crafts': ['collections/mini-panda-holder.webp', 'Tufted panda face holder with a pair of spectacles'],
  'custom-rugs': ['collections/rug-web-hero.webp', 'Round tufted rug showing a red masked hero in front of a web'],
};
const PRODUCT_PICTURES: Record<string, [file: string, alt: string]> = {
  'biscuit-rug': ['collections/rug-biscuit.webp', 'Biscuit Rug'],
  'couple-monogram-wedding-piece': ['collections/wedding-monogram.webp', 'Couple Monogram Piece'],
  'golden-soul-pet-portrait': ['photos/pet-portrait.jpg', 'Golden Soul Pet Portrait'],
  'panda-spectacle-holder': ['collections/mini-panda-holder.webp', 'Panda Spectacle Holder'],
  'framed-jersey-tribute': ['collections/frame-jersey-seven.webp', 'Framed Jersey Tribute'],
  'bow-mirror-frame': ['collections/frame-bow-mirror.webp', 'Bow Mirror Frame'],
  'game-controller-mats': ['collections/mini-game-pads.webp', 'Game Controller Mats'],
  'web-hero-round-rug': ['collections/rug-web-hero.webp', 'Web Hero Round Rug'],
  // Stand-ins: the nearest photograph there is, until these pieces have their own.
  'tufted-coaster-set': ['photos/detail-yarn.jpg', 'Tufted Coaster Set'],
  'mini-bag-charm': ['photos/studio-craft.jpg', 'Mini Bag Charm'],
  'name-board-classic': ['photos/wedding-rug.jpg', 'Classic Name Board'],
  'floral-initials-name-board': ['photos/detail-wedding.jpg', 'Floral Initials Name Board'],
  'window-cat-portrait': ['photos/detail-pet.jpg', 'Window Cat Portrait'],
  'sunburst-round-rug': ['photos/hero-rug.jpg', 'Sunburst Round Rug'],
  'cloud-desk-mat': ['photos/detail-rug.jpg', 'Cloud Desk Mat'],
  'anniversary-name-plaque': ['photos/wedding-rug.jpg', 'Anniversary Name Plaque'],
  'floral-couple-wall-hanging': ['photos/detail-wedding.jpg', 'Floral Couple Wall Hanging'],
  'round-mirror-frame': ['collections/frame-bow-mirror.webp', 'Round Mirror Frame'],
  'sports-number-frame': ['collections/frame-jersey-seven.webp', 'Sports Number Frame'],
  'dog-portrait-keepsake': ['photos/custom-portrait.jpg', 'Dog Portrait Keepsake'],
  'pet-memorial-portrait': ['photos/pet-portrait.jpg', 'Pet Memorial Portrait'],
  'heart-shaped-rug': ['collections/rug-biscuit.webp', 'Heart Shaped Rug'],
};

/** Stores one sample picture the way an upload would, and returns its file id. Run again, it reuses it. */
async function pictureFile(db: Db, storage: LocalStorage, file: string, purpose: 'product' | 'collection', alt: string) {
  const name = file.split('/').pop()!.replace(/\.[a-z]+$/, '');
  const key = `${purpose === 'product' ? 'products' : 'collections'}/sample-${name}.webp`;
  const [found] = await db.select({ id: fileAssets.id }).from(fileAssets).where(eq(fileAssets.objectKey, key));
  if (found) return found.id;
  const encoded = await encodeImage(await readFile(join(SAMPLE_PICTURES, file)));
  if (!encoded.ok) throw new Error(`The sample picture ${file} could not be read.`);
  const base = key.replace(/\.webp$/, '');
  await storage.write('public', key, encoded.main, 'image/webp');
  await storage.write('public', `${base}-800.webp`, encoded.medium, 'image/webp');
  await storage.write('public', `${base}-320.webp`, encoded.thumb, 'image/webp');
  const [row] = await db
    .insert(fileAssets)
    .values({
      purpose,
      bucket: 'public',
      objectKey: key,
      mimeType: 'image/webp',
      sizeBytes: encoded.main.length,
      status: 'ready',
      width: encoded.width,
      height: encoded.height,
      alt,
      variants: { medium: { key: `${base}-800.webp` }, thumb: { key: `${base}-320.webp` }, transparent: encoded.transparent },
    })
    .returning({ id: fileAssets.id });
  return row!.id;
}

async function addPictures(db: Db, storage: LocalStorage) {
  for (const [slug, [file, alt]] of Object.entries(COLLECTION_PICTURES)) {
    const imageFileId = await pictureFile(db, storage, file, 'collection', alt);
    await db.update(collections).set({ imageFileId }).where(and(eq(collections.slug, slug), eq(collections.isSample, true)));
  }
  for (const [slug, [file, alt]] of Object.entries(PRODUCT_PICTURES)) {
    const [product] = await db.select({ id: products.id }).from(products).where(and(eq(products.slug, slug), eq(products.isSample, true)));
    if (!product) continue;
    const [has] = await db.select({ id: productImages.id }).from(productImages).where(eq(productImages.productId, product.id));
    if (has) continue;
    const fileId = await pictureFile(db, storage, file, 'product', alt);
    await db.insert(productImages).values({ productId: product.id, fileId, alt, sortOrder: 0 });
  }
}

const AREAS: [pin: string, city: string, rupees: number, active: boolean][] = [
  ['530001', 'Visakhapatnam', 150, true], ['530002', 'Visakhapatnam', 150, true], ['530003', 'Visakhapatnam', 150, true],
  ['530013', 'Visakhapatnam', 150, true], ['530016', 'Visakhapatnam', 150, true], ['530017', 'Visakhapatnam', 150, true],
  ['530045', 'Visakhapatnam', 200, false], ['531001', 'Anakapalli', 250, true], ['531002', 'Anakapalli', 250, true],
];

async function add(db: Db, storage: LocalStorage) {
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
  // Distinct dates keep the order below: featured pieces are shown oldest first, "Newest" last-first.
  const started = Date.now() - PRODUCTS.length * 60_000;
  for (const [position, item] of PRODUCTS.entries()) {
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
        createdAt: new Date(started + position * 60_000),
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

  // Also for pieces added by an earlier run, so the order is always the one above.
  for (const [position, item] of PRODUCTS.entries()) {
    await db.update(products).set({ createdAt: new Date(started + position * 60_000) }).where(and(eq(products.slug, item.slug), eq(products.isSample, true)));
  }
  await addPictures(db, storage);

  for (const [pinCode, city, rupees, isActive] of AREAS) {
    await db
      .insert(serviceAreas)
      .values({ pinCode, city, baseDeliveryChargePaise: rupees * 100, isActive, isSample: true })
      .onConflictDoNothing();
  }

  const offers: (typeof promotions.$inferInsert)[] = [
    { kind: 'first_order', name: 'Sample first order welcome', discountType: 'fixed', fixedPaise: 50_000, minOrderPaise: 300_000, firstOrderOnly: true, usageLimitPerUser: 1, startsAt: new Date('2026-11-01T00:00:00Z'), showOnLanding: true, showOnHome: true, isSample: true },
    { kind: 'coupon', code: 'SAMPLE500', name: 'Sample coupon', discountType: 'fixed', fixedPaise: 50_000, minOrderPaise: 500_000, stackable: true, usageLimitPerUser: 1, startsAt: new Date('2026-11-10T00:00:00Z'), showOnHome: true, isSample: true },
  ];
  const existing = await db.select({ name: promotions.name }).from(promotions).where(inArray(promotions.name, offers.map((offer) => offer.name)));
  for (const offer of offers.filter((item) => !existing.some((row) => row.name === item.name))) {
    await db.insert(promotions).values(offer);
  }
  for (const offer of offers) {
    await db.update(promotions).set({ showOnLanding: offer.showOnLanding ?? false, showOnHome: offer.showOnHome ?? false }).where(and(eq(promotions.name, offer.name), eq(promotions.isSample, true)));
  }

  console.log(
    `Sample data ready: ${COLLECTIONS.length} collections, ${PRODUCTS.length} products (${added} new), ${AREAS.length} PIN codes.`,
  );
}

async function remove(db: Db, storage: LocalStorage) {
  // Variants, pictures and stock go with their product.
  await db.delete(products).where(eq(products.isSample, true));
  await db.delete(subcategories).where(eq(subcategories.isSample, true));
  await db.delete(collections).where(eq(collections.isSample, true));
  const pictures = await db.select({ id: fileAssets.id, key: fileAssets.objectKey }).from(fileAssets).where(like(fileAssets.objectKey, '%/sample-%'));
  for (const picture of pictures) {
    for (const key of [picture.key, picture.key.replace(/\.webp$/, '-800.webp'), picture.key.replace(/\.webp$/, '-320.webp')]) await storage.remove('public', key);
  }
  if (pictures.length > 0) await db.delete(fileAssets).where(inArray(fileAssets.id, pictures.map((item) => item.id)));
  await db.delete(promotions).where(eq(promotions.isSample, true));
  await db.delete(serviceAreas).where(eq(serviceAreas.isSample, true));
  console.log('Sample data removed.');
}

await runScript(async () => {
  const env = loadEnv();
  const removing = process.argv.includes('--remove');
  if (env.NODE_ENV === 'production' && !removing) throw new Error('Sample data is not added in production.');
  const database = createDatabase(env.DATABASE_URL, 2, () => undefined);
  const storage = createLocalStorage(env.STORAGE_LOCAL_DIR, createSealer(env.SESSION_SECRET, 'local-files'));
  try {
    await database.withTx((tx) => (removing ? remove(tx.db, storage) : add(tx.db, storage)));
  } catch (error) {
    if (pgError(error)?.code === '23503') {
      throw new Error('Some sample rows are used by orders, requests or real records. Nothing was changed.');
    }
    throw error;
  } finally {
    await database.close();
  }
});
