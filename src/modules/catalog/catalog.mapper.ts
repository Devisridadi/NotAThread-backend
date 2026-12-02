/** Database rows to the shapes that cross the API. */
import type { AdminProduct, AdminVariant } from '@nat/contracts/catalog';
import type { Collection, CustomisationField, FileRef, Product, ProductVariant, Subcategory } from '@nat/contracts/entities';
import type { StockLevel } from '../../core/ports/inventory.port';
import type { CollectionRow, ImageRow, ProductRow, SubcategoryRow, VariantRow } from './catalog.repository';

export const toCollection = (row: CollectionRow, image: FileRef | null): Collection => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  description: row.description,
  image,
  sortOrder: row.sortOrder,
  isVisible: row.isVisible,
});

export const toSubcategory = (row: SubcategoryRow): Subcategory => ({
  id: row.id,
  collectionId: row.collectionId,
  slug: row.slug,
  name: row.name,
  sortOrder: row.sortOrder,
  isVisible: row.isVisible,
});

/** Everything the mapper needs to describe one product. */
export interface ProductParts {
  variants: VariantRow[];
  images: ImageRow[];
  levels: Map<string, StockLevel>;
  files: Map<string, FileRef>;
  /** The shop-wide switch: show how many are left for every ready-made piece. */
  showAllStock?: boolean;
}

/** Ready-made pieces are in stock while some is left; the others while the shop takes orders. */
export function isAvailable(product: ProductRow, variant: VariantRow, level: StockLevel | undefined): boolean {
  if (!variant.isActive) return false;
  if (product.fulfilmentType === 'ready_made') return (level?.quantity ?? 0) > 0;
  return product.acceptingOrders;
}

function toVariant(product: ProductRow, row: VariantRow, levels: Map<string, StockLevel>, showAll = false): ProductVariant {
  const level = levels.get(row.id);
  const keepsStock = product.fulfilmentType === 'ready_made';
  return {
    id: row.id,
    sku: row.sku,
    size: row.size,
    colour: row.colour,
    design: row.design,
    pricePaise: row.pricePaise,
    comparePricePaise: row.comparePricePaise,
    inStock: isAvailable(product, row, level),
    stockQuantity: keepsStock && (product.showStock || showAll) ? (level?.quantity ?? 0) : null,
  };
}

function toImages(rows: ImageRow[], files: Map<string, FileRef>): FileRef[] {
  return rows.flatMap((row) => {
    const file = files.get(row.fileId);
    return file ? [{ ...file, alt: row.alt }] : [];
  });
}

export function toProduct(row: ProductRow, parts: ProductParts): Product {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    collectionId: row.collectionId,
    subcategoryId: row.subcategoryId,
    fulfilmentType: row.fulfilmentType,
    status: row.status,
    images: toImages(parts.images, parts.files),
    variants: parts.variants.filter((item) => item.isActive).map((item) => toVariant(row, item, parts.levels, parts.showAllStock)),
    leadTimeDays: row.leadTimeDays,
    customisationFields: row.customisationFields as CustomisationField[],
    isFeatured: row.isFeatured,
    ratingAverage: row.ratingAverage,
    ratingCount: row.ratingCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAdminProduct(row: ProductRow, parts: ProductParts): AdminProduct {
  const { variants: _public, ...rest } = toProduct(row, { ...parts, variants: [] });
  const variants: AdminVariant[] = parts.variants
    .filter((item) => item.isActive)
    .map((item) => {
      const level = parts.levels.get(item.id);
      return {
        id: item.id,
        sku: item.sku,
        size: item.size,
        colour: item.colour,
        design: item.design,
        pricePaise: item.pricePaise,
        comparePricePaise: item.comparePricePaise,
        isActive: item.isActive,
        stockQuantity: row.fulfilmentType === 'ready_made' ? (level?.quantity ?? 0) : null,
        lowStockThreshold: level?.lowStockThreshold ?? 0,
      };
    });
  return {
    ...rest,
    variants,
    freeDelivery: row.freeDelivery,
    showStock: row.showStock,
    acceptingOrders: row.acceptingOrders,
    updatedAt: row.updatedAt.toISOString(),
    isSample: row.isSample,
  };
}
