/** What the admin changes. Every change is one transaction with an audit record and a page refresh request. */
import type { ProductInput } from '@nat/contracts/catalog';
import { z } from 'zod';
import type { collectionInputSchema, subcategoryInputSchema } from '@nat/contracts/catalog';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { isUniqueViolation, type Database, type Tx } from '../../core/db/database';
import { conflict, invalid, notFound } from '../../core/errors/app-error';
import type { FilesPort } from '../../core/ports/files.port';
import type { InventoryPort } from '../../core/ports/inventory.port';
import type { Queue } from '../../core/queue/queue';
import { queueRevalidate } from '../../core/queue/revalidate';
import { toAdminProduct, toCollection, toSubcategory } from './catalog.mapper';
import * as repository from './catalog.repository';
import { loadProducts } from './catalog.service';

export interface Actor {
  userId: string;
  context: RequestContext;
}

interface Deps {
  database: Database;
  audit: Audit;
  queue: Queue;
  files: FilesPort;
  inventory: InventoryPort;
}

type CollectionInput = z.output<typeof collectionInputSchema>;
type SubcategoryInput = z.output<typeof subcategoryInputSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const snapshot = (row: object) => JSON.parse(JSON.stringify(row)) as object;

export function createCatalogAdmin(deps: Deps) {
  const { database, audit, queue, files, inventory } = deps;

  /** A write that refuses a repeated web address with a clear message. */
  async function guarded<T>(work: () => Promise<T>, what: string): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`${what} is already used. Choose another.`);
      throw error;
    }
  }

  const finish = async (tx: Tx) => queueRevalidate(queue, tx, ['catalog']);

  async function productView(id: string) {
    const row = await repository.findProduct(database.db, id);
    if (!row) throw notFound('That product was not found.');
    const [loaded] = await loadProducts(deps, [row]);
    return toAdminProduct(row, loaded!.parts);
  }

  async function collectionView(row: repository.CollectionRow) {
    const refs = await files.refs(row.imageFileId ? [row.imageFileId] : []);
    return toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null);
  }

  return {
    /* Collections */

    async listCollections() {
      const [rows, subs, counts] = await Promise.all([
        repository.listCollections(database.db, false),
        repository.listSubcategories(database.db, false),
        repository.collectionCounts(database.db),
      ]);
      const refs = await files.refs(rows.flatMap((row) => (row.imageFileId ? [row.imageFileId] : [])));
      return rows.map((row) => ({
        ...toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null),
        subcategories: subs.filter((item) => item.collectionId === row.id).map(toSubcategory),
        publishedProducts: counts.find((item) => item.collectionId === row.id)?.total ?? 0,
        isSample: row.isSample,
      }));
    },

    async createCollection(input: CollectionInput, actor: Actor) {
      return guarded(
        () =>
          database.withTx(async (tx) => {
            if (input.imageFileId) await files.assertPublicImages(tx, [input.imageFileId]);
            const sortOrder = (await repository.countCollections(tx.db)) + 1;
            const row = await repository.insertCollection(tx.db, {
              slug: input.slug,
              name: input.name,
              description: input.description,
              imageFileId: input.imageFileId,
              isVisible: input.isVisible,
              sortOrder,
            });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.collection_created', entityType: 'collection', entityId: row.id, after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return collectionView(row);
          }),
        'That web address name',
      );
    },

    async updateCollection(id: string, input: CollectionInput, actor: Actor) {
      if (!UUID.test(id)) throw notFound('That collection was not found.');
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const before = await repository.lockCollection(tx.db, id);
            if (!before) throw notFound('That collection was not found.');
            if (input.imageFileId && input.imageFileId !== before.imageFileId) {
              await files.assertPublicImages(tx, [input.imageFileId]);
            }
            const row = await repository.updateCollection(tx.db, id, {
              slug: input.slug,
              name: input.name,
              description: input.description,
              imageFileId: input.imageFileId,
              isVisible: input.isVisible,
            });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.collection_updated', entityType: 'collection', entityId: id, before: snapshot(before), after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return collectionView(row);
          }),
        'That web address name',
      );
    },

    async reorderCollections(ids: string[], actor: Actor) {
      await database.withTx(async (tx) => {
        if (new Set(ids).size !== ids.length || (await repository.countCollectionsByIds(tx.db, ids)) !== ids.length) {
          throw invalid('The list contains an unknown or repeated collection.');
        }
        await repository.setSortOrders(tx.db, 'collections', ids);
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.collections_reordered', entityType: 'collection', entityId: null, after: { ids } },
          actor.context,
        );
        await finish(tx);
      });
    },

    /* Subcategories */

    async createSubcategory(input: SubcategoryInput, actor: Actor) {
      return guarded(
        () =>
          database.withTx(async (tx) => {
            if (!(await repository.findCollection(tx.db, input.collectionId))) throw invalid('Choose an existing collection.');
            const sortOrder = (await repository.countSubcategories(tx.db, input.collectionId)) + 1;
            const row = await repository.insertSubcategory(tx.db, { ...input, sortOrder });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.subcategory_created', entityType: 'subcategory', entityId: row.id, after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return toSubcategory(row);
          }),
        'That web address name',
      );
    },

    async updateSubcategory(id: string, input: SubcategoryInput, actor: Actor) {
      if (!UUID.test(id)) throw notFound('That subcollection was not found.');
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const before = await repository.lockSubcategory(tx.db, id);
            if (!before) throw notFound('That subcollection was not found.');
            if (before.collectionId !== input.collectionId) {
              throw invalid('A subcollection cannot move to another collection.');
            }
            const row = await repository.updateSubcategory(tx.db, id, { name: input.name, slug: input.slug, isVisible: input.isVisible });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.subcategory_updated', entityType: 'subcategory', entityId: id, before: snapshot(before), after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return toSubcategory(row);
          }),
        'That web address name',
      );
    },

    async reorderSubcategories(ids: string[], actor: Actor) {
      await database.withTx(async (tx) => {
        if (new Set(ids).size !== ids.length || (await repository.countSubcategoriesByIds(tx.db, ids)) !== ids.length) {
          throw invalid('The list contains an unknown or repeated subcollection.');
        }
        await repository.setSortOrders(tx.db, 'subcategories', ids);
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.subcategories_reordered', entityType: 'subcategory', entityId: null, after: { ids } },
          actor.context,
        );
        await finish(tx);
      });
    },

    listSubcategories: async () => (await repository.listSubcategories(database.db, false)).map(toSubcategory),

    /* Products */

    async listProducts(query: { q?: string; status?: 'draft' | 'published' | 'archived'; collection?: string; page: number; pageSize: number }) {
      const { rows, total } = await repository.pageProducts(
        database.db,
        { q: query.q, status: query.status, collectionId: query.collection },
        query.page,
        query.pageSize,
      );
      const loaded = await loadProducts(deps, rows);
      return { items: loaded.map(({ row, parts }) => toAdminProduct(row, parts)), total };
    },

    getProduct(id: string) {
      if (!UUID.test(id)) throw notFound('That product was not found.');
      return productView(id);
    },

    async createProduct(input: ProductInput, actor: Actor) {
      const id = await guarded(
        () =>
          database.withTx(async (tx) => {
            await checkPlacement(tx, input);
            const row = await repository.insertProduct(tx.db, productValues(input));
            await saveVariants(tx, row.id, input, actor);
            await saveImages(tx, row.id, input);
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.product_created', entityType: 'product', entityId: row.id, after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return row.id;
          }),
        'That web address name or SKU',
      );
      return productView(id);
    },

    async updateProduct(id: string, input: ProductInput, actor: Actor) {
      if (!UUID.test(id)) throw notFound('That product was not found.');
      await guarded(
        () =>
          database.withTx(async (tx) => {
            const before = await repository.lockProduct(tx.db, id);
            if (!before) throw notFound('That product was not found.');
            await checkPlacement(tx, input);
            const row = await repository.updateProduct(tx.db, id, productValues(input));
            await saveVariants(tx, id, input, actor);
            await saveImages(tx, id, input);
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.product_updated', entityType: 'product', entityId: id, before: snapshot(before), after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
          }),
        'That web address name or SKU',
      );
      return productView(id);
    },

    /** Publish, unpublish (back to draft), archive. */
    async setStatus(id: string, to: 'published' | 'draft' | 'archived', actor: Actor) {
      if (!UUID.test(id)) throw notFound('That product was not found.');
      await database.withTx(async (tx) => {
        const before = await repository.lockProduct(tx.db, id);
        if (!before) throw notFound('That product was not found.');
        if (to === 'published') {
          const variants = (await repository.variantsOf(tx.db, [id])).filter((item) => item.isActive);
          if (before.fulfilmentType !== 'quotation_only' && variants.length === 0) {
            throw invalid('Add at least one price before publishing.', [{ field: 'variants', issue: 'price_required' }]);
          }
          const collection = await repository.findCollection(tx.db, before.collectionId);
          if (!collection?.isVisible) throw invalid('Show the collection first, then publish this product.');
        }
        if (before.status === to) return;
        const row = await repository.updateProduct(tx.db, id, { status: to });
        const action = to === 'published' ? 'published' : to === 'archived' ? 'archived' : 'unpublished';
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: `catalog.product_${action}`, entityType: 'product', entityId: id, before: { status: before.status }, after: { status: row.status } },
          actor.context,
        );
        await finish(tx);
      });
      return productView(id);
    },

    /** The "Taking new orders" switch of a made-to-order piece. */
    async setAccepting(id: string, accepting: boolean, actor: Actor) {
      if (!UUID.test(id)) throw notFound('That product was not found.');
      await database.withTx(async (tx) => {
        const before = await repository.lockProduct(tx.db, id);
        if (!before) throw notFound('That product was not found.');
        if (before.acceptingOrders === accepting) return;
        await repository.updateProduct(tx.db, id, { acceptingOrders: accepting });
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.product_accepting', entityType: 'product', entityId: id, before: { acceptingOrders: before.acceptingOrders }, after: { acceptingOrders: accepting } },
          actor.context,
        );
        await finish(tx);
      });
      return productView(id);
    },

    async setFeatured(id: string, featured: boolean, actor: Actor) {
      if (!UUID.test(id)) throw notFound('That product was not found.');
      await database.withTx(async (tx) => {
        const before = await repository.lockProduct(tx.db, id);
        if (!before) throw notFound('That product was not found.');
        if (before.isFeatured === featured) return;
        await repository.updateProduct(tx.db, id, { isFeatured: featured });
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'catalog.product_featured', entityType: 'product', entityId: id, before: { isFeatured: before.isFeatured }, after: { isFeatured: featured } },
          actor.context,
        );
        await finish(tx);
      });
      return productView(id);
    },
  };

  /* helpers that use the dependencies above */

  async function checkPlacement(tx: Tx, input: ProductInput) {
    const collection = await repository.findCollection(tx.db, input.collectionId);
    if (!collection) throw invalid('Choose an existing collection.', [{ field: 'collectionId', issue: 'unknown' }]);
    if (input.subcategoryId) {
      const sub = await repository.findSubcategory(tx.db, input.subcategoryId);
      if (!sub || sub.collectionId !== input.collectionId) {
        throw invalid('Choose a subcollection of the chosen collection.', [{ field: 'subcategoryId', issue: 'wrong_collection' }]);
      }
    }
  }

  async function saveVariants(tx: Tx, productId: string, input: ProductInput, actor: Actor) {
    const existing = await repository.variantsOf(tx.db, [productId]);
    const keepsStock = input.fulfilmentType === 'ready_made';
    const kept = new Set<string>();
    for (const [index, item] of input.variants.entries()) {
      // A variant is found by its id, or by its SKU when it was removed earlier and is added back.
      const match = item.id ? existing.find((row) => row.id === item.id) : existing.find((row) => row.sku === item.sku);
      if (item.id && !match) throw invalid('A variant does not belong to this product.', [{ field: `variants.${index}.id`, issue: 'unknown' }]);
      const values = {
        sku: item.sku,
        size: item.size,
        colour: item.colour,
        design: item.design,
        pricePaise: item.pricePaise,
        comparePricePaise: item.comparePricePaise,
        isActive: item.isActive,
        sortOrder: index,
      };
      if (match) {
        kept.add(match.id);
        await repository.updateVariant(tx.db, match.id, values);
        // Stock changes only through the inventory screen, so each one has a reason.
      } else {
        const row = await repository.insertVariant(tx.db, { productId, ...values });
        kept.add(row.id);
        if (keepsStock) {
          await inventory.open(tx, { variantId: row.id, quantity: item.openingStock, lowStockThreshold: item.lowStockThreshold, actorUserId: actor.userId });
        }
      }
    }
    // Removed variants are switched off, never deleted: past orders and carts still point at them.
    for (const row of existing) {
      if (!kept.has(row.id) && row.isActive) await repository.updateVariant(tx.db, row.id, { isActive: false });
    }
  }

  async function saveImages(tx: Tx, productId: string, input: ProductInput) {
    const ids = input.images.map((item) => item.fileId);
    if (new Set(ids).size !== ids.length) throw invalid('A photo is listed twice.', [{ field: 'images', issue: 'repeated' }]);
    await files.assertPublicImages(tx, ids);
    await repository.replaceImages(tx.db, productId, input.images);
  }
}

function productValues(input: ProductInput) {
  return {
    slug: input.slug,
    name: input.name,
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
  };
}
