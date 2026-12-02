/** Collections, subcategories and products: what the shop shows and what the admin saves. */
import { z } from 'zod';
import type { Collection, Product, Subcategory, Uuid } from './entities';
import type { FulfilmentType } from './enums';

export const FULFILMENT_TYPES = ['ready_made', 'made_to_order', 'quotation_only'] as const satisfies readonly FulfilmentType[];
export const PRODUCT_STATUSES = ['draft', 'published', 'archived'] as const;
export const PRODUCT_SORTS = ['featured', 'newest', 'price_asc', 'price_desc', 'rating'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const MAX_PAGE_SIZE = 100;
export const MAX_VARIANTS = 30;
export const MAX_IMAGES = 12;
const PAISE_LIMIT = 100_000_000; // ₹10,00,000

const text = (what: string, max: number) =>
  z.string({ error: `Enter ${what}.` }).trim().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters.`);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((value) => value || null);

export const slugSchema = z
  .string({ error: 'Enter a web address name.' })
  .trim()
  .toLowerCase()
  .min(1, 'Enter a web address name.')
  .max(80, 'Use at most 80 characters.')
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower-case letters, numbers and single hyphens.');

export const uuidSchema = z.uuid('That is not a valid id.');

const paise = (what: string) =>
  z.number({ error: `${what} must be a rupee amount.` }).int(`${what} must be a whole number of paise.`).min(0, `${what} cannot be negative.`).max(PAISE_LIMIT, `${what} is too large.`);

/** Words a visitor typed: a pattern from a URL is never trusted, only trimmed and cut. */
const searchText = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((value) => value || undefined);
const number = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .transform(Number)
    .pipe(z.number().min(min).max(max));
const whole = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));

/** `GET /products`. Prices are in paise. Unknown or malformed values are refused, not guessed. */
export const productQuerySchema = z.object({
  q: searchText,
  collection: slugSchema.optional(),
  subcategory: slugSchema.optional(),
  minPrice: whole(0, PAISE_LIMIT).optional(),
  maxPrice: whole(0, PAISE_LIMIT).optional(),
  size: z.string().trim().max(60).optional(),
  availability: z.enum(['in_stock']).optional(),
  type: z.enum(FULFILMENT_TYPES).optional(),
  minRating: number(1, 5).optional(),
  featured: z.enum(['true']).optional(),
  /** Some pieces by id, for the cart, wishlist and order screens. */
  ids: z
    .string()
    .max(50 * 37)
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).max(50))
    .optional(),
  sort: z.enum(PRODUCT_SORTS).default('featured'),
  page: whole(1, 10_000).default(1),
  pageSize: whole(1, MAX_PAGE_SIZE).default(20),
});
export type ProductQuery = z.output<typeof productQuerySchema>;

export interface CollectionWithSubcategories extends Collection {
  subcategories: Subcategory[];
}

export interface ProductDetail {
  product: Product;
  collection: Collection | null;
  related: Product[];
}

/** What the shop's filters can offer, for the pieces that match the other filters. */
export interface ProductFacets {
  sizes: string[];
  types: FulfilmentType[];
  hasRatings: boolean;
}

// ---- Admin ----

export const collectionInputSchema = z.object({
  name: text('a collection name', 80),
  slug: slugSchema,
  description: optionalText(400),
  imageFileId: uuidSchema.nullish().transform((value) => value ?? null),
  isVisible: z.boolean().default(true),
});

export const subcategoryInputSchema = z.object({
  collectionId: uuidSchema,
  name: text('a subcollection name', 80),
  slug: slugSchema,
  isVisible: z.boolean().default(true),
});

export const reorderSchema = z.object({ ids: z.array(uuidSchema).min(1).max(200) });

export const customisationFieldSchema = z
  .object({
    key: z.string().trim().min(1).max(40).regex(/^[a-z][a-zA-Z0-9_]*$/, 'Use letters and numbers, starting with a letter.'),
    label: text('a field label', 80),
    type: z.enum(['text', 'select', 'textarea']),
    required: z.boolean().default(false),
    options: z.array(text('an option', 60)).max(20).optional(),
  })
  .refine((field) => field.type !== 'select' || (field.options?.length ?? 0) > 0, {
    message: 'Add the options to choose from.',
    path: ['options'],
  });

export const variantInputSchema = z.object({
  /** Missing for a new variant. */
  id: uuidSchema.optional(),
  sku: text('a SKU', 40).transform((value) => value.toUpperCase()),
  size: optionalText(60),
  colour: optionalText(60),
  design: optionalText(60),
  pricePaise: paise('The price'),
  comparePricePaise: paise('The "was" price').nullish().transform((value) => value ?? null),
  isActive: z.boolean().default(true),
  /** Counts only for a new variant of a ready-made piece: later changes use the inventory screen. */
  openingStock: z.number().int().min(0).max(100_000).default(0),
  lowStockThreshold: z.number().int().min(0).max(100_000).default(0),
});

export const productInputSchema = z
  .object({
    name: text('a product name', 120),
    slug: slugSchema,
    description: z.string().trim().max(4000, 'Use at most 4000 characters.').default(''),
    collectionId: uuidSchema,
    subcategoryId: uuidSchema.nullish().transform((value) => value ?? null),
    fulfilmentType: z.enum(FULFILMENT_TYPES),
    leadTimeDays: z.number().int().min(0).max(365).nullish().transform((value) => value ?? null),
    customisationFields: z.array(customisationFieldSchema).max(12).default([]),
    freeDelivery: z.boolean().default(false),
    showStock: z.boolean().default(false),
    acceptingOrders: z.boolean().default(true),
    isFeatured: z.boolean().default(false),
    variants: z.array(variantInputSchema).max(MAX_VARIANTS),
    images: z
      .array(z.object({ fileId: uuidSchema, alt: text('a photo description', 200) }))
      .max(MAX_IMAGES, `Use at most ${MAX_IMAGES} photos.`)
      .default([]),
  })
  .superRefine((product, context) => {
    if (product.fulfilmentType !== 'quotation_only' && product.variants.length === 0) {
      context.addIssue({ code: 'custom', path: ['variants'], message: 'Add at least one size or variant with a price.' });
    }
    const skus = new Set<string>();
    product.variants.forEach((variant, index) => {
      if (skus.has(variant.sku)) {
        context.addIssue({ code: 'custom', path: ['variants', index, 'sku'], message: 'Two variants share this SKU.' });
      }
      skus.add(variant.sku);
    });
    const keys = new Set<string>();
    product.customisationFields.forEach((field, index) => {
      if (keys.has(field.key)) {
        context.addIssue({ code: 'custom', path: ['customisationFields', index, 'key'], message: 'Two fields share this key.' });
      }
      keys.add(field.key);
    });
  });
export type ProductInput = z.output<typeof productInputSchema>;

export const featureSchema = z.object({ featured: z.boolean() });

/** `GET /admin/products` */
export const adminProductQuerySchema = z.object({
  q: searchText,
  status: z.enum(PRODUCT_STATUSES).optional(),
  collection: uuidSchema.optional(),
  page: whole(1, 10_000).default(1),
  pageSize: whole(1, MAX_PAGE_SIZE).default(20),
});

export interface AdminVariant {
  id: Uuid;
  sku: string;
  size: string | null;
  colour: string | null;
  design: string | null;
  pricePaise: number;
  comparePricePaise: number | null;
  isActive: boolean;
  /** `null` for pieces that keep no stock. */
  stockQuantity: number | null;
  lowStockThreshold: number;
}

export interface AdminProduct
  extends Omit<Product, 'variants'> {
  variants: AdminVariant[];
  freeDelivery: boolean;
  showStock: boolean;
  acceptingOrders: boolean;
  updatedAt: string;
  /** Sample data is marked so it can be removed before launch. */
  isSample: boolean;
}
