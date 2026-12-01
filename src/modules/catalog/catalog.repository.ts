/** The only place that touches the catalogue tables. No business rules here. */
import { and, asc, count, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { collections, productImages, productVariants, products, subcategories } from '../../core/db/schema/catalog.schema';

export type CollectionRow = typeof collections.$inferSelect;
export type SubcategoryRow = typeof subcategories.$inferSelect;
export type ProductRow = typeof products.$inferSelect;
export type VariantRow = typeof productVariants.$inferSelect;
export type ImageRow = typeof productImages.$inferSelect;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

/** Characters that mean something to LIKE are taken literally. */
const likePattern = (word: string) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

/* Collections and subcategories */

export const listCollections = (db: Db, visibleOnly: boolean) =>
  db
    .select()
    .from(collections)
    .where(visibleOnly ? eq(collections.isVisible, true) : undefined)
    .orderBy(asc(collections.sortOrder), asc(collections.name));

export const listSubcategories = (db: Db, visibleOnly: boolean) =>
  db
    .select()
    .from(subcategories)
    .where(visibleOnly ? eq(subcategories.isVisible, true) : undefined)
    .orderBy(asc(subcategories.sortOrder), asc(subcategories.name));

export const findCollectionBySlug = async (db: Db, slug: string) =>
  one(await db.select().from(collections).where(eq(collections.slug, slug)));

export const findCollection = async (db: Db, id: string) =>
  one(await db.select().from(collections).where(eq(collections.id, id)));

export const lockCollection = async (db: Db, id: string) =>
  one(await db.select().from(collections).where(eq(collections.id, id)).for('update'));

export async function insertCollection(db: Db, values: typeof collections.$inferInsert) {
  const [row] = await db.insert(collections).values(values).returning();
  return row!;
}

export async function updateCollection(db: Db, id: string, values: Partial<typeof collections.$inferInsert>) {
  const [row] = await db.update(collections).set(values).where(eq(collections.id, id)).returning();
  return row!;
}

export const countCollections = async (db: Db) => (await db.select({ total: count() }).from(collections))[0]!.total;

export const findSubcategory = async (db: Db, id: string) =>
  one(await db.select().from(subcategories).where(eq(subcategories.id, id)));

export const lockSubcategory = async (db: Db, id: string) =>
  one(await db.select().from(subcategories).where(eq(subcategories.id, id)).for('update'));

export async function insertSubcategory(db: Db, values: typeof subcategories.$inferInsert) {
  const [row] = await db.insert(subcategories).values(values).returning();
  return row!;
}

export async function updateSubcategory(db: Db, id: string, values: Partial<typeof subcategories.$inferInsert>) {
  const [row] = await db.update(subcategories).set(values).where(eq(subcategories.id, id)).returning();
  return row!;
}

export const countSubcategories = async (db: Db, collectionId: string) =>
  (await db.select({ total: count() }).from(subcategories).where(eq(subcategories.collectionId, collectionId)))[0]!.total;

export async function setSortOrders(db: Db, table: 'collections' | 'subcategories', ids: string[]) {
  const target = table === 'collections' ? collections : subcategories;
  for (const [index, id] of ids.entries()) {
    await db.update(target).set({ sortOrder: index + 1 }).where(eq(target.id, id));
  }
}

export const countCollectionsByIds = async (db: Db, ids: string[]) =>
  (await db.select({ total: count() }).from(collections).where(inArray(collections.id, ids)))[0]!.total;

export const countSubcategoriesByIds = async (db: Db, ids: string[]) =>
  (await db.select({ total: count() }).from(subcategories).where(inArray(subcategories.id, ids)))[0]!.total;

/* Products */

export interface ProductFilter {
  /** Only published pieces, in visible collections (what the public sees). */
  publicOnly?: boolean;
  status?: ProductRow['status'];
  q?: string;
  collectionId?: string;
  collectionSlug?: string;
  subcategorySlug?: string;
  type?: ProductRow['fulfilmentType'];
  featured?: boolean;
  minRating?: number;
}

function conditions(filter: ProductFilter): SQL[] {
  const parts: SQL[] = [];
  if (filter.publicOnly) parts.push(eq(products.status, 'published'), eq(collections.isVisible, true));
  if (filter.status) parts.push(eq(products.status, filter.status));
  if (filter.collectionId) parts.push(eq(products.collectionId, filter.collectionId));
  if (filter.collectionSlug) parts.push(eq(collections.slug, filter.collectionSlug));
  if (filter.subcategorySlug) parts.push(eq(subcategories.slug, filter.subcategorySlug));
  if (filter.type) parts.push(eq(products.fulfilmentType, filter.type));
  if (filter.featured) parts.push(eq(products.isFeatured, true));
  if (filter.minRating !== undefined) parts.push(sql`${products.ratingAverage} >= ${filter.minRating}`);
  if (filter.q) {
    // Every word must appear in the name, the description or the collection's name.
    for (const word of filter.q.split(/\s+/).filter(Boolean).slice(0, 8)) {
      const pattern = likePattern(word);
      const any = or(ilike(products.name, pattern), ilike(products.description, pattern), ilike(collections.name, pattern));
      if (any) parts.push(any);
    }
  }
  return parts;
}

export interface ProductWithCollection extends ProductRow {
  collectionName: string;
}

export async function listProducts(db: Db, filter: ProductFilter): Promise<ProductRow[]> {
  const rows = await db
    .select({ product: products })
    .from(products)
    .innerJoin(collections, eq(collections.id, products.collectionId))
    .leftJoin(subcategories, eq(subcategories.id, products.subcategoryId))
    .where(and(...conditions(filter)));
  return rows.map((row) => row.product);
}

export async function pageProducts(db: Db, filter: ProductFilter, page: number, pageSize: number) {
  const where = and(...conditions(filter));
  const from = db
    .select({ product: products })
    .from(products)
    .innerJoin(collections, eq(collections.id, products.collectionId))
    .leftJoin(subcategories, eq(subcategories.id, products.subcategoryId))
    .where(where);
  const rows = await from.orderBy(sql`${products.updatedAt} desc`).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db
    .select({ total: count() })
    .from(products)
    .innerJoin(collections, eq(collections.id, products.collectionId))
    .leftJoin(subcategories, eq(subcategories.id, products.subcategoryId))
    .where(where);
  return { rows: rows.map((row) => row.product), total: counted?.total ?? 0 };
}

export const findProductBySlug = async (db: Db, slug: string) =>
  one(await db.select().from(products).where(eq(products.slug, slug)));

export const findProduct = async (db: Db, id: string) => one(await db.select().from(products).where(eq(products.id, id)));

export const lockProduct = async (db: Db, id: string) =>
  one(await db.select().from(products).where(eq(products.id, id)).for('update'));

export async function insertProduct(db: Db, values: typeof products.$inferInsert) {
  const [row] = await db.insert(products).values(values).returning();
  return row!;
}

export async function updateProduct(db: Db, id: string, values: Partial<typeof products.$inferInsert>) {
  const [row] = await db.update(products).set(values).where(eq(products.id, id)).returning();
  return row!;
}

export const variantsOf = (db: Db, productIds: string[]): Promise<VariantRow[]> =>
  productIds.length === 0
    ? Promise.resolve([])
    : db
        .select()
        .from(productVariants)
        .where(inArray(productVariants.productId, productIds))
        .orderBy(asc(productVariants.sortOrder), asc(productVariants.createdAt));

export const imagesOf = (db: Db, productIds: string[]): Promise<ImageRow[]> =>
  productIds.length === 0
    ? Promise.resolve([])
    : db
        .select()
        .from(productImages)
        .where(inArray(productImages.productId, productIds))
        .orderBy(asc(productImages.sortOrder), asc(productImages.createdAt));

export async function insertVariant(db: Db, values: typeof productVariants.$inferInsert) {
  const [row] = await db.insert(productVariants).values(values).returning();
  return row!;
}

export async function updateVariant(db: Db, id: string, values: Partial<typeof productVariants.$inferInsert>) {
  await db.update(productVariants).set(values).where(eq(productVariants.id, id));
}

export async function replaceImages(db: Db, productId: string, images: { fileId: string; alt: string }[]) {
  await db.delete(productImages).where(eq(productImages.productId, productId));
  if (images.length === 0) return;
  await db.insert(productImages).values(images.map((image, index) => ({ productId, ...image, sortOrder: index })));
}

export const imageFilesOf = async (db: Db, productId: string) =>
  (await db.select({ fileId: productImages.fileId }).from(productImages).where(eq(productImages.productId, productId))).map(
    (row) => row.fileId,
  );

export async function collectionCounts(db: Db) {
  return db
    .select({ collectionId: products.collectionId, total: count() })
    .from(products)
    .where(eq(products.status, 'published'))
    .groupBy(products.collectionId);
}

export const variantsByIds = (db: Db, ids: string[]): Promise<VariantRow[]> =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(productVariants).where(inArray(productVariants.id, ids));

export const productsByIds = (db: Db, ids: string[]): Promise<ProductRow[]> =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(products).where(inArray(products.id, ids));

export const collectionsByIds = (db: Db, ids: string[]): Promise<CollectionRow[]> =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(collections).where(inArray(collections.id, ids));

export const madeToOrderProducts = (db: Db): Promise<ProductRow[]> =>
  db.select().from(products).where(and(eq(products.fulfilmentType, 'made_to_order'), sql`${products.status} <> 'archived'`)).orderBy(asc(products.name));
