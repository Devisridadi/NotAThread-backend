import { invalid } from '../../core/errors/app-error';
import type { CatalogPort, PurchasableVariant } from '../../core/ports/catalog.port';
import { toProduct } from './catalog.mapper';
import * as repository from './catalog.repository';
import { loadProducts, type CatalogDeps } from './catalog.service';

const label = (variant: repository.VariantRow) =>
  [variant.size, variant.colour, variant.design].filter(Boolean).join(', ') || null;

export function createCatalogPort(deps: CatalogDeps): CatalogPort {
  const { database } = deps;
  return {
    async setMainImage(tx, productId, fileId, alt) {
      const row = await repository.lockProduct(tx.db, productId);
      if (!row) throw invalid('One of the products is no longer there.');
      const images = await repository.imagesOf(tx.db, [productId]);
      const rest = images.slice(1).filter((item) => item.fileId !== fileId);
      await repository.replaceImages(tx.db, productId, [{ fileId, alt }, ...rest.map((item) => ({ fileId: item.fileId, alt: item.alt }))]);
    },

    async publicProductId(slug) {
      const row = await repository.findProductBySlug(database.db, slug);
      if (!row || row.status !== 'published') return null;
      const [collection] = await repository.collectionsByIds(database.db, [row.collectionId]);
      return collection?.isVisible ? row.id : null;
    },

    async productNames(ids) {
      const rows = await repository.productsByIds(database.db, [...new Set(ids)]);
      const collections = await repository.collectionsByIds(database.db, [...new Set(rows.map((row) => row.collectionId))]);
      const images = await repository.imagesOf(database.db, rows.map((row) => row.id));
      const files = await deps.files.refs(images.map((item) => item.fileId));
      return new Map(
        rows.map((row) => {
          const first = images.find((item) => item.productId === row.id);
          const file = first ? files.get(first.fileId) : undefined;
          return [
            row.id,
            {
              id: row.id,
              name: row.name,
              slug: row.slug,
              collectionId: row.collectionId,
              image: file && first ? { ...file, alt: first.alt } : null,
              public: row.status === 'published' && Boolean(collections.find((item) => item.id === row.collectionId)?.isVisible),
            },
          ] as const;
        }),
      );
    },

    async collectionNames(ids) {
      const rows = await repository.collectionsByIds(database.db, [...new Set(ids)]);
      const files = await deps.files.refs(rows.flatMap((row) => (row.imageFileId ? [row.imageFileId] : [])));
      return new Map(
        rows.map((row) => [row.id, { id: row.id, name: row.name, visible: row.isVisible, image: (row.imageFileId ? files.get(row.imageFileId) : undefined) ?? null }] as const),
      );
    },

    async setRating(tx, productId, average, count) {
      await repository.updateProduct(tx.db, productId, { ratingAverage: average === null ? null : Math.round(average * 100) / 100, ratingCount: count });
    },

    async variants(ids) {
      const variants = await repository.variantsByIds(database.db, [...new Set(ids)]);
      const productRows = await repository.productsByIds(database.db, [...new Set(variants.map((item) => item.productId))]);
      const [collections, images, levels] = await Promise.all([
        repository.collectionsByIds(database.db, [...new Set(productRows.map((item) => item.collectionId))]),
        repository.imagesOf(database.db, productRows.map((item) => item.id)),
        deps.inventory.levels(variants.map((item) => item.id)),
      ]);
      const files = await deps.files.refs(images.map((item) => item.fileId));
      return variants.flatMap((variant): PurchasableVariant[] => {
        const product = productRows.find((item) => item.id === variant.productId);
        if (!product) return [];
        const collection = collections.find((item) => item.id === product.collectionId);
        const first = images.find((item) => item.productId === product.id);
        const file = first ? files.get(first.fileId) : undefined;
        const keepsStock = product.fulfilmentType === 'ready_made';
        return [
          {
            variantId: variant.id,
            productId: product.id,
            slug: product.slug,
            name: product.name,
            sku: variant.sku,
            variantLabel: label(variant),
            image: file && first ? { ...file, alt: first.alt } : null,
            collectionId: product.collectionId,
            fulfilmentType: product.fulfilmentType,
            pricePaise: variant.pricePaise,
            freeDelivery: product.freeDelivery,
            customisationFields: product.customisationFields as PurchasableVariant['customisationFields'],
            availableQuantity: keepsStock ? (levels.get(variant.id)?.quantity ?? 0) : null,
            orderable:
              product.status === 'published' &&
              Boolean(collection?.isVisible) &&
              variant.isActive &&
              product.fulfilmentType !== 'quotation_only' &&
              (keepsStock || product.acceptingOrders),
          },
        ];
      });
    },

    async products(ids) {
      const rows = (await repository.productsByIds(database.db, [...new Set(ids)])).filter((row) => row.status === 'published');
      const collections = await repository.collectionsByIds(database.db, [...new Set(rows.map((row) => row.collectionId))]);
      const visible = rows.filter((row) => collections.find((item) => item.id === row.collectionId)?.isVisible);
      return (await loadProducts(deps, visible)).map(({ row, parts }) => toProduct(row, parts));
    },

    async madeToOrder() {
      return (await repository.madeToOrderProducts(database.db)).map((row) => ({
        productId: row.id,
        name: row.name,
        accepting: row.acceptingOrders,
        leadTimeDays: row.leadTimeDays ?? 0,
      }));
    },
  };
}
