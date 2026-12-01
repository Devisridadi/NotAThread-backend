/** Database rows to the shapes that cross the API. */
import type { AdminVariant } from '@nat/contracts/catalog';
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

/** Ready-made pieces are available while stock lasts. The rest while the shop takes orders for them. */
export function isAvailable(product: ProductRow, variant: VariantRow, stock: StockLevel | undefined): boolean {
  if (!variant.isActive) return false;
  if (product.fulfilmentType === 'ready_made') return (stock?.quantity ?? 0) > 0;
  return product.acceptingOrders;
}

export function toVariant(product: ProductRow, row: VariantRow, stock: StockLevel | undefined): ProductVariant {
  const keepsStock = product.fulfilmentType === 'ready_made';
  return {
    id: row.id,
    sku: row.sku,
    size: row.size,
    colour: row.colour,
    design: row.design,
    pricePaise: row.pricePaise,
    comparePricePaise: row.comparePricePaise,
    inStock: isAvailable(product, row, stock),
    stockQuantity: keepsStock && product.showStock ? (stock?.quantity ?? 0) : null,
  };
}

export const toAdminVariant = (product: ProductRow, row: VariantRow, stock: StockLevel | undefined): AdminVariant => ({
  id: row.id,
  sku: row.sku,
  size: row.size,
  colour: row.colour,
  design: row.design,
  pricePaise: row.pricePaise,
  comparePricePaise: row.comparePricePaise,
  isActive: row.isActive,
  stockQuantity: product.fulfilmentType === 'ready_made' ? (stock?.quantity ?? 0) : null,
  lowStockThreshold: stock?.lowStockThreshold ?? 0,
});

export interface ProductParts {
  variants: VariantRow[];
  images: ImageRow[];
  stock: Map<string, StockLevel>;
  files: Map<string, FileRef>;
}

export function toImages(rows: ImageRow[], files: Map<string, FileRef>): FileRef[] {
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
    variants: parts.variants.filter((variant) => variant.isActive).map((variant) => toVariant(row, variant, parts.stock.get(variant.id))),
    leadTimeDays: row.leadTimeDays,
    customisationFields: row.customisationFields as CustomisationField[],
    isFeatured: row.isFeatured,
    ratingAverage: row.ratingAverage,
    ratingCount: row.ratingCount,
    createdAt: row.createdAt.toISOString(),
  };
}
