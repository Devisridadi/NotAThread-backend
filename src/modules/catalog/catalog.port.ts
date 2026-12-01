import type { CatalogPort, PurchasableVariant } from '../../core/ports/catalog.port';
import { toProduct } from './catalog.mapper';
import * as repository from './catalog.repository';
import { loadProducts, type CatalogDeps } from './catalog.service';

const label = (variant: repository.VariantRow) =>
  [variant.size, variant.colour, variant.design].filter(Boolean).join(', ') || null;

export function createCatalogPort(deps: CatalogDeps): CatalogPort {
  const { database } = deps;
  return {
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
