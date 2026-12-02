/** What visitors see: collections and published products, with filters, sorting and pages. */
import type { ProductDetail, ProductFacets, ProductQuery, CollectionWithSubcategories } from '@nat/contracts/catalog';
import type { Product } from '@nat/contracts/entities';
import type { Database } from '../../core/db/database';
import type { FilesPort } from '../../core/ports/files.port';
import type { InventoryPort } from '../../core/ports/inventory.port';
import { toCollection, toProduct, toSubcategory, type ProductParts } from './catalog.mapper';
import { getSetting } from '../../core/settings/settings';
import * as repository from './catalog.repository';

export interface CatalogDeps {
  database: Database;
  files: FilesPort;
  inventory: InventoryPort;
}

export type CatalogService = ReturnType<typeof createCatalogService>;

const lowest = (product: Product): number | null =>
  product.variants.length === 0 ? null : Math.min(...product.variants.map((item) => item.pricePaise));

/** Loads variants, stock and pictures for these products and builds the API shape. */
export async function loadProducts(
  { database, files, inventory }: CatalogDeps,
  rows: repository.ProductRow[],
  options: { images: 'all' | 'none' } = { images: 'all' },
): Promise<{ row: repository.ProductRow; parts: ProductParts }[]> {
  const ids = rows.map((row) => row.id);
  const [variants, images] = await Promise.all([
    repository.variantsOf(database.db, ids),
    options.images === 'all' ? repository.imagesOf(database.db, ids) : Promise.resolve([]),
  ]);
  const [levels, fileRefs, shop] = await Promise.all([
    inventory.levels(variants.map((item) => item.id)),
    files.refs(images.map((item) => item.fileId)),
    getSetting<{ showStockNumbers?: boolean }>(database.db, 'shop'),
  ]);
  return rows.map((row) => ({
    row,
    parts: {
      variants: variants.filter((item) => item.productId === row.id),
      images: images.filter((item) => item.productId === row.id),
      levels,
      files: fileRefs,
      showAllStock: shop?.showStockNumbers ?? false,
    },
  }));
}

export function createCatalogService(deps: CatalogDeps) {
  const { database, files } = deps;

  async function collectionList(): Promise<CollectionWithSubcategories[]> {
    const [rows, subs] = await Promise.all([
      repository.listCollections(database.db, true),
      repository.listSubcategories(database.db, true),
    ]);
    const refs = await files.refs(rows.flatMap((row) => (row.imageFileId ? [row.imageFileId] : [])));
    return rows.map((row) => ({
      ...toCollection(row, row.imageFileId ? (refs.get(row.imageFileId) ?? null) : null),
      subcategories: subs.filter((item) => item.collectionId === row.id).map(toSubcategory),
    }));
  }

  return {
    collections: collectionList,

    async collection(slug: string): Promise<CollectionWithSubcategories | null> {
      return (await collectionList()).find((item) => item.slug === slug) ?? null;
    },

    /** Filters, sorts and pages the published pieces. A few hundred pieces fit comfortably in memory (D21). */
    async listProducts(query: ProductQuery): Promise<{ items: Product[]; total: number; facets: ProductFacets }> {
      const rows = await repository.listProducts(database.db, {
        publicOnly: true,
        q: query.q,
        collectionSlug: query.collection,
        subcategorySlug: query.subcategory,
        type: query.type,
        featured: query.featured === 'true',
        minRating: query.minRating,
      });
      const wanted = query.ids ? new Set(query.ids) : null;
      const loaded = await loadProducts(deps, wanted ? rows.filter((row) => wanted.has(row.id)) : rows, { images: 'none' });
      const built = loaded.map(({ row, parts }) => toProduct(row, parts));

      const matching = built.filter((product) => {
        if (query.minPrice !== undefined || query.maxPrice !== undefined) {
          const inRange = product.variants.some(
            (item) =>
              (query.minPrice === undefined || item.pricePaise >= query.minPrice) &&
              (query.maxPrice === undefined || item.pricePaise <= query.maxPrice),
          );
          if (!inRange) return false;
        }
        if (query.size && !product.variants.some((item) => item.size === query.size)) return false;
        if (query.availability === 'in_stock' && !product.variants.some((item) => item.inStock)) return false;
        return true;
      });

      const byName = (a: Product, b: Product) => a.name.localeCompare(b.name);
      const price = (product: Product, empty: number) => lowest(product) ?? empty;
      const sorters: Record<ProductQuery['sort'], (a: Product, b: Product) => number> = {
        featured: (a, b) =>
          Number(b.isFeatured) - Number(a.isFeatured) || a.createdAt.localeCompare(b.createdAt) || byName(a, b),
        newest: (a, b) => b.createdAt.localeCompare(a.createdAt) || byName(a, b),
        price_asc: (a, b) => price(a, Infinity) - price(b, Infinity) || byName(a, b),
        price_desc: (a, b) => price(b, -1) - price(a, -1) || byName(a, b),
        rating: (a, b) => (b.ratingAverage ?? 0) - (a.ratingAverage ?? 0) || byName(a, b),
      };
      matching.sort(sorters[query.sort]);

      const start = (query.page - 1) * query.pageSize;
      const pageRows = matching.slice(start, start + query.pageSize);
      // Pictures are fetched for the shown page only.
      const withImages = await loadProducts(
        deps,
        rows.filter((row) => pageRows.some((item) => item.id === row.id)),
      );
      const items = pageRows.flatMap((item) => {
        const found = withImages.find((entry) => entry.row.id === item.id);
        return found ? [toProduct(found.row, found.parts)] : [];
      });

      const facets: ProductFacets = {
        sizes: [...new Set(built.flatMap((product) => product.variants.flatMap((item) => item.size ?? [])))].sort(),
        types: [...new Set(built.map((product) => product.fulfilmentType))],
        hasRatings: built.some((product) => product.ratingAverage !== null),
      };
      return { items, total: matching.length, facets };
    },

    async productDetail(slug: string): Promise<ProductDetail | null> {
      const row = await repository.findProductBySlug(database.db, slug);
      if (!row || row.status !== 'published') return null;
      const collection = (await collectionList()).find((item) => item.id === row.collectionId) ?? null;
      // A product in a hidden collection is not shown.
      if (!collection) return null;
      const [loaded] = await loadProducts(deps, [row]);
      const siblings = (await repository.listProducts(database.db, { publicOnly: true, collectionId: row.collectionId }))
        .filter((item) => item.id !== row.id)
        .slice(0, 8);
      const related = (await loadProducts(deps, siblings)).map((entry) => toProduct(entry.row, entry.parts));
      const { subcategories: _subs, ...plain } = collection;
      return { product: toProduct(row, loaded!.parts), collection: plain, related };
    },
  };
}
