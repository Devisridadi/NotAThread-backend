/** Catalogue rules: what the public may see, how lists are filtered and sorted, and admin changes. */
import {
  type ProductFacets,
  type ProductInput,
  type ProductQuery,
  type CollectionWithSubcategories,
  type ProductDetail,
  type AdminProduct,
  type collectionInputSchema,
  type subcategoryInputSchema,
} from '@nat/contracts/catalog';
import type { Collection, FileRef, Product, Subcategory } from '@nat/contracts/entities';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { isUniqueViolation, type Database, type Db } from '../../core/db/database';
import { conflict, invalid, notFound } from '../../core/errors/app-error';
import type { FilesPort } from '../../core/ports/files.port';
import type { InventoryPort, StockLevel } from '../../core/ports/inventory.port';
import type { Queue } from '../../core/queue/queue';
import { queueRevalidate } from '../../core/queue/revalidate';
import * as mapper from './catalog.mapper';
import * as repository from './catalog.repository';

interface Deps {
  database: Database;
  audit: Audit;
  queue: Queue;
  files: FilesPort;
  inventory: InventoryPort;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Admin {
  userId: string;
  context: RequestContext;
}

export type CatalogService = ReturnType<typeof createCatalogService>;

export function createCatalogService({ database, audit, queue, files, inventory }: Deps) {
  /* Loading products with everything they show */

  async function assemble(db: Db, rows: repository.ProductRow[], withImages = true): Promise<Product[]> {
    const ids = rows.map((row) => row.id);
    const [variants, images] = await Promise.all([
      repository.variantsOf(db, ids),
      withImages ? repository.imagesOf(db, ids) : Promise.resolve([]),
    ]);
    const [stock, fileRefs] = await Promise.all([
      inventory.levels(variants.map((variant) => variant.id)),
      files.refs(images.map((image) => image.fileId)),
    ]);
    return rows.map((row) =>
      mapper.toProduct(row, {
        variants: variants.filter((variant) => variant.productId === row.id),
        images: images.filter((image) => image.productId === row.id),
        stock,
        files: fileRefs,
      }),
    );
  }

  async function collectionRefs(rows: repository.CollectionRow[]): Promise<Map<string, FileRef>> {
    return files.refs(rows.flatMap((row) => (row.imageFileId ? [row.imageFileId] : [])));
  }

  const cheapest = (product: Product): number | null =>
    product.variants.length === 0 ? null : Math.min(...product.variants.map((variant) => variant.pricePaise));

  /** Whether a piece matches the price, size and availability filters (all judged on live variants). */
  function matches(product: Product, query: ProductQuery): boolean {
    const variants = product.variants.filter((variant) => {
      if (query.size && variant.size !== query.size) return false;
      if (query.minPrice !== undefined && variant.pricePaise < query.minPrice) return false;
      if (query.maxPrice !== undefined && variant.pricePaise > query.maxPrice) return false;
      if (query.availability === 'in_stock' && !variant.inStock) return false;
      return true;
    });
    const filtered = query.size !== undefined || query.minPrice !== undefined || query.maxPrice !== undefined || query.availability !== undefined;
    if (!filtered) return true;
    // A piece with no price (made on quotation) is not offered for a price or size.
    return variants.length > 0;
  }

  function sorted(products: Product[], sort: ProductQuery['sort']): Product[] {
    const price = (product: Product) => cheapest(product) ?? Number.MAX_SAFE_INTEGER;
    const byName = (a: Product, b: Product) => a.name.localeCompare(b.name);
    const featured = (a: Product, b: Product) => Number(b.isFeatured) - Number(a.isFeatured);
    const oldest = (a: Product, b: Product) => a.createdAt.localeCompare(b.createdAt);
    const compare: Record<ProductQuery['sort'], (a: Product, b: Product) => number> = {
      featured: (a, b) => featured(a, b) || oldest(a, b) || byName(a, b),
      newest: (a, b) => -oldest(a, b) || byName(a, b),
      price_asc: (a, b) => price(a) - price(b) || byName(a, b),
      price_desc: (a, b) => (b.variants.length ? price(b) : -1) - (a.variants.length ? price(a) : -1) || byName(a, b),
      rating: (a, b) => (b.ratingAverage ?? 0) - (a.ratingAverage ?? 0) || b.ratingCount - a.ratingCount || byName(a, b),
    };
    return [...products].sort(compare[sort]);
  }

  /* Public */

  async function publicCollections(): Promise<CollectionWithSubcategories[]> {
    const db = database.db;
    const [rows, subs, counts] = await Promise.all([
      repository.listCollections(db, true),
      repository.listSubcategories(db, true),
      repository.collectionCounts(db),
    ]);
    const refs = await collectionRefs(rows);
    void counts;
    return rows.map((row) => ({
      ...mapper.toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null),
      subcategories: subs.filter((sub) => sub.collectionId === row.id).map(mapper.toSubcategory),
    }));
  }

  async function publicCollection(slug: string): Promise<CollectionWithSubcategories | null> {
    return (await publicCollections()).find((item) => item.slug === slug) ?? null;
  }

  async function listProducts(query: ProductQuery) {
    const db = database.db;
    const collection = query.collection ? await repository.findCollectionBySlug(db, query.collection) : null;
    if (query.collection && !collection) return emptyPage(query);
    const rows = await repository.listProducts(db, {
      publicOnly: true,
      q: query.q,
      collectionSlug: query.collection,
      subcategorySlug: query.subcategory,
      type: query.type,
      featured: query.featured === 'true',
      minRating: query.minRating,
    });
    const all = await assemble(db, rows, false);
    const matching = all.filter((product) => matches(product, query));
    const ordered = sorted(matching, query.sort);
    const start = (query.page - 1) * query.pageSize;
    const slice = ordered.slice(start, start + query.pageSize);
    const withImages = await assemble(
      db,
      rows.filter((row) => slice.some((product) => product.id === row.id)),
    );
    const items = slice.flatMap((product) => withImages.find((item) => item.id === product.id) ?? []);
    const facets: ProductFacets = {
      sizes: [...new Set(all.flatMap((product) => product.variants.flatMap((variant) => variant.size ?? [])))].sort(),
      types: [...new Set(all.map((product) => product.fulfilmentType))],
      hasRatings: all.some((product) => product.ratingAverage !== null),
    };
    return { items, total: matching.length, facets };
  }

  const emptyPage = (_query: ProductQuery) => ({
    items: [] as Product[],
    total: 0,
    facets: { sizes: [], types: [], hasRatings: false } satisfies ProductFacets,
  });

  async function productDetail(slug: string): Promise<ProductDetail | null> {
    const db = database.db;
    const row = await repository.findProductBySlug(db, slug);
    if (!row || row.status !== 'published') return null;
    const collection = await repository.findCollection(db, row.collectionId);
    if (!collection?.isVisible) return null;
    const siblings = (await repository.listProducts(db, { publicOnly: true, collectionId: row.collectionId })).filter(
      (item) => item.id !== row.id,
    );
    const [product, related, refs] = await Promise.all([
      assemble(db, [row]),
      assemble(db, siblings.slice(0, 12)),
      collectionRefs([collection]),
    ]);
    return {
      product: product[0]!,
      collection: mapper.toCollection(collection, collection.imageFileId ? (refs.get(collection.imageFileId) ?? null) : null),
      related,
    };
  }

  /** Published pieces with these ids, in the order given. Used by the wishlist and the cart. */
  async function publicProductsByIds(ids: string[]): Promise<Product[]> {
    const valid = ids.filter((id) => UUID.test(id));
    if (valid.length === 0) return [];
    const rows = (await repository.listProducts(database.db, { publicOnly: true })).filter((row) => valid.includes(row.id));
    const products = await assemble(database.db, rows);
    return valid.flatMap((id) => products.find((product) => product.id === id) ?? []);
  }

  /* Admin: collections and subcategories */

  const done = (tx: Parameters<Parameters<Database['withTx']>[0]>[0]) => queueRevalidate(queue, tx, ['catalog']);

  async function adminCollections(): Promise<Collection[]> {
    const rows = await repository.listCollections(database.db, false);
    const refs = await collectionRefs(rows);
    return rows.map((row) => mapper.toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null));
  }

  async function adminSubcategories(): Promise<Subcategory[]> {
    return (await repository.listSubcategories(database.db, false)).map(mapper.toSubcategory);
  }

  async function saveCollection(
    admin: Admin,
    id: string | null,
    input: z.output<typeof collectionInputSchema>,
  ): Promise<Collection> {
    try {
      return await database.withTx(async (tx) => {
        if (input.imageFileId) await files.assertPublicImages(tx, [input.imageFileId]);
        let row: repository.CollectionRow;
        if (id === null) {
          const total = await repository.countCollections(tx.db);
          row = await repository.insertCollection(tx.db, { ...input, sortOrder: total + 1 });
          await audit.record(tx, entry(admin, 'catalog.collection_created', 'collection', row.id, undefined, summary(row)), admin.context);
        } else {
          const before = UUID.test(id) ? await repository.lockCollection(tx.db, id) : null;
          if (!before) throw notFound('That collection was not found.');
          row = await repository.updateCollection(tx.db, id, input);
          await audit.record(tx, entry(admin, 'catalog.collection_updated', 'collection', id, summary(before), summary(row)), admin.context);
        }
        await done(tx);
        const refs = await files.refs(row.imageFileId ? [row.imageFileId] : []);
        return mapper.toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'collections_slug_key')) throw conflict('Another collection already uses this web address name.');
      throw error;
    }
  }

  async function saveSubcategory(
    admin: Admin,
    id: string | null,
    input: z.output<typeof subcategoryInputSchema>,
  ): Promise<Subcategory> {
    try {
      return await database.withTx(async (tx) => {
        if (!(await repository.findCollection(tx.db, input.collectionId))) throw invalid('Choose a collection that exists.');
        let row: repository.SubcategoryRow;
        if (id === null) {
          const total = await repository.countSubcategories(tx.db, input.collectionId);
          row = await repository.insertSubcategory(tx.db, { ...input, sortOrder: total + 1 });
          await audit.record(tx, entry(admin, 'catalog.subcategory_created', 'subcategory', row.id, undefined, summary(row)), admin.context);
        } else {
          const before = UUID.test(id) ? await repository.lockSubcategory(tx.db, id) : null;
          if (!before) throw notFound('That subcollection was not found.');
          if (before.collectionId !== input.collectionId) {
            throw invalid('A subcollection cannot move to another collection.');
          }
          row = await repository.updateSubcategory(tx.db, id, input);
          await audit.record(tx, entry(admin, 'catalog.subcategory_updated', 'subcategory', id, summary(before), summary(row)), admin.context);
        }
        await done(tx);
        return mapper.toSubcategory(row);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'subcategories_collection_slug_key')) {
        throw conflict('This collection already has a subcollection with that web address name.');
      }
      throw error;
    }
  }

  async function reorder(admin: Admin, table: 'collections' | 'subcategories', ids: string[]): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length !== ids.length) throw invalid('Each item may appear once.');
    await database.withTx(async (tx) => {
      const found =
        table === 'collections'
          ? await repository.countCollectionsByIds(tx.db, unique)
          : await repository.countSubcategoriesByIds(tx.db, unique);
      if (found !== unique.length) throw notFound('One of the items was not found.');
      await repository.setSortOrders(tx.db, table, unique);
      await audit.record(tx, entry(admin, `catalog.${table}_reordered`, table, null, undefined, { ids: unique }), admin.context);
      await done(tx);
    });
  }

  /* Admin: products */

  async function adminProduct(db: Db, row: repository.ProductRow): Promise<AdminProduct> {
    const [variants, images] = await Promise.all([repository.variantsOf(db, [row.id]), repository.imagesOf(db, [row.id])]);
    const [stock, refs] = await Promise.all([
      inventory.levels(variants.map((variant) => variant.id)),
      files.refs(images.map((image) => image.fileId)),
    ]);
    const base = mapper.toProduct(row, { variants: [], images, stock, files: refs });
    return {
      ...base,
      variants: variants.filter((variant) => variant.isActive).map((variant) => mapper.toAdminVariant(row, variant, stock.get(variant.id))),
      freeDelivery: row.freeDelivery,
      showStock: row.showStock,
      acceptingOrders: row.acceptingOrders,
      updatedAt: row.updatedAt.toISOString(),
      isSample: row.isSample,
    };
  }

  async function adminProducts(query: { q?: string; status?: repository.ProductRow['status']; collection?: string; page: number; pageSize: number }) {
    const { rows, total } = await repository.pageProducts(
      database.db,
      { q: query.q, status: query.status, collectionId: query.collection },
      query.page,
      query.pageSize,
    );
    const items = await Promise.all(rows.map((row) => adminProduct(database.db, row)));
    return { items, total };
  }

  async function adminGetProduct(id: string): Promise<AdminProduct> {
    const row = UUID.test(id) ? await repository.findProduct(database.db, id) : null;
    if (!row) throw notFound('That product was not found.');
    return adminProduct(database.db, row);
  }

  /** Checks the pieces of a product that depend on other records. */
  async function checkRelations(db: Db, input: ProductInput): Promise<void> {
    if (!(await repository.findCollection(db, input.collectionId))) throw invalid('Choose a collection that exists.', [{ field: 'collectionId', issue: 'not_found' }]);
    if (input.subcategoryId) {
      const sub = await repository.findSubcategory(db, input.subcategoryId);
      if (!sub || sub.collectionId !== input.collectionId) {
        throw invalid('That subcollection does not belong to the chosen collection.', [{ field: 'subcategoryId', issue: 'wrong_collection' }]);
      }
    }
  }

  const productColumns = (input: ProductInput) => ({
    name: input.name,
    slug: input.slug,
    description: input.description,
    collectionId: input.collectionId,
    subcategoryId: input.subcategoryId,
    fulfilmentType: input.fulfilmentType,
    leadTimeDays: input.fulfilmentType === 'made_to_order' ? input.leadTimeDays : null,
    customisationFields: input.customisationFields,
    freeDelivery: input.freeDelivery,
    showStock: input.showStock,
    acceptingOrders: input.acceptingOrders,
    isFeatured: input.isFeatured,
  });

  /** Brings the stored variants in line with the list sent. Variants left out are switched off, never deleted. */
  async function syncVariants(admin: Admin, tx: Parameters<Parameters<Database['withTx']>[0]>[0], productId: string, input: ProductInput) {
    const existing = await repository.variantsOf(tx.db, [productId]);
    const keepsStock = input.fulfilmentType === 'ready_made';
    const seen = new Set<string>();
    for (const [index, variant] of input.variants.entries()) {
      const match = variant.id
        ? existing.find((item) => item.id === variant.id)
        : existing.find((item) => item.sku === variant.sku);
      if (variant.id && !match) throw invalid('A variant of this product was not found.', [{ field: `variants.${index}.id`, issue: 'not_found' }]);
      const values = {
        sku: variant.sku,
        size: variant.size,
        colour: variant.colour,
        design: variant.design,
        pricePaise: variant.pricePaise,
        comparePricePaise: variant.comparePricePaise,
        isActive: variant.isActive,
        sortOrder: index,
      };
      if (match) {
        if (seen.has(match.id)) throw invalid('A variant appears twice.');
        seen.add(match.id);
        await repository.updateVariant(tx.db, match.id, values);
      } else {
        const created = await repository.insertVariant(tx.db, { productId, ...values });
        seen.add(created.id);
        if (keepsStock) {
          await inventory.open(tx, {
            variantId: created.id,
            quantity: variant.openingStock,
            lowStockThreshold: variant.lowStockThreshold,
            actorUserId: admin.userId,
          });
        }
      }
    }
    for (const item of existing) {
      if (!seen.has(item.id) && item.isActive) await repository.updateVariant(tx.db, item.id, { isActive: false });
    }
  }

  async function saveProduct(admin: Admin, id: string | null, input: ProductInput): Promise<AdminProduct> {
    try {
      return await database.withTx(async (tx) => {
        await checkRelations(tx.db, input);
        if (input.images.length > 0) await files.assertPublicImages(tx, input.images.map((image) => image.fileId));
        let row: repository.ProductRow;
        let before: object | undefined;
        if (id === null) {
          row = await repository.insertProduct(tx.db, { ...productColumns(input), status: 'draft' });
        } else {
          const locked = UUID.test(id) ? await repository.lockProduct(tx.db, id) : null;
          if (!locked) throw notFound('That product was not found.');
          before = productSummary(locked);
          row = await repository.updateProduct(tx.db, row_id(locked), productColumns(input));
          // A published piece must keep a price (a quotation-only piece needs none).
          if (row.status === 'published' && input.fulfilmentType !== 'quotation_only' && input.variants.every((variant) => !variant.isActive)) {
            throw conflict('A published piece needs at least one available variant. Unpublish it first.');
          }
        }
        await syncVariants(admin, tx, row.id, input);
        await repository.replaceImages(tx.db, row.id, input.images);
        await audit.record(
          tx,
          entry(admin, id === null ? 'catalog.product_created' : 'catalog.product_updated', 'product', row.id, before, {
            ...productSummary(row),
            variants: input.variants.map((variant) => ({ sku: variant.sku, pricePaise: variant.pricePaise })),
            images: input.images.length,
          }),
          admin.context,
        );
        await done(tx);
        return adminProduct(tx.db, row);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'products_slug_key')) throw conflict('Another product already uses this web address name.', [{ field: 'slug', issue: 'taken' }]);
      if (isUniqueViolation(error, 'product_variants_sku_key')) throw conflict('Another product already uses one of these SKUs.', [{ field: 'variants', issue: 'sku_taken' }]);
      throw error;
    }
  }

  type Action = 'publish' | 'unpublish' | 'archive';
  const NEXT: Record<Action, { to: repository.ProductRow['status']; from: repository.ProductRow['status'][] }> = {
    publish: { to: 'published', from: ['draft', 'archived'] },
    unpublish: { to: 'draft', from: ['published', 'archived'] },
    archive: { to: 'archived', from: ['draft', 'published'] },
  };

  async function changeStatus(admin: Admin, id: string, action: Action): Promise<AdminProduct> {
    return database.withTx(async (tx) => {
      const locked = UUID.test(id) ? await repository.lockProduct(tx.db, id) : null;
      if (!locked) throw notFound('That product was not found.');
      const rule = NEXT[action];
      if (!rule.from.includes(locked.status)) {
        throw new (await import('../../core/errors/app-error')).AppError(409, 'INVALID_STATE_TRANSITION', `A ${locked.status} product cannot be ${action === 'archive' ? 'archived' : action === 'publish' ? 'published' : 'unpublished'}.`);
      }
      if (action === 'publish') {
        const variants = (await repository.variantsOf(tx.db, [id])).filter((variant) => variant.isActive);
        if (locked.fulfilmentType !== 'quotation_only' && variants.length === 0) {
          throw conflict('Add at least one priced variant before publishing.');
        }
        const collection = await repository.findCollection(tx.db, locked.collectionId);
        if (!collection?.isVisible) throw conflict('Show the collection before publishing a piece in it.');
      }
      const row = await repository.updateProduct(tx.db, id, { status: rule.to });
      await audit.record(
        tx,
        entry(admin, `catalog.product_${action === 'publish' ? 'published' : action === 'unpublish' ? 'unpublished' : 'archived'}`, 'product', id, { status: locked.status }, { status: row.status }),
        admin.context,
      );
      await done(tx);
      return adminProduct(tx.db, row);
    });
  }

  async function setFeatured(admin: Admin, id: string, featured: boolean): Promise<AdminProduct> {
    return database.withTx(async (tx) => {
      const locked = UUID.test(id) ? await repository.lockProduct(tx.db, id) : null;
      if (!locked) throw notFound('That product was not found.');
      const row = await repository.updateProduct(tx.db, id, { isFeatured: featured });
      await audit.record(tx, entry(admin, 'catalog.product_featured', 'product', id, { isFeatured: locked.isFeatured }, { isFeatured: featured }), admin.context);
      await done(tx);
      return adminProduct(tx.db, row);
    });
  }

  return {
    publicCollections,
    publicCollection,
    listProducts,
    productDetail,
    publicProductsByIds,
    adminCollections,
    adminSubcategories,
    saveCollection,
    saveSubcategory,
    reorder,
    adminProducts,
    adminGetProduct,
    saveProduct,
    changeStatus,
    setFeatured,
  };
}

const row_id = (row: { id: string }) => row.id;

function entry(admin: Admin, action: string, entityType: string, entityId: string | null, before?: object, after?: object) {
  return { actorUserId: admin.userId, actorRole: 'admin' as const, action, entityType, entityId, before, after };
}

const summary = (row: { name: string; slug: string; isVisible?: boolean }) => ({ name: row.name, slug: row.slug, isVisible: row.isVisible });

const productSummary = (row: repository.ProductRow) => ({
  name: row.name,
  slug: row.slug,
  status: row.status,
  fulfilmentType: row.fulfilmentType,
  collectionId: row.collectionId,
  isFeatured: row.isFeatured,
});
