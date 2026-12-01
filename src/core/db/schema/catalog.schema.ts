import { sql, type SQL } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, numeric, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, inList, timestamps, tsvector } from './columns';
import { fileAssets } from './files.schema';

const FULFILMENT = ['ready_made', 'made_to_order', 'quotation_only'] as const;
const PRODUCT_STATUS = ['draft', 'published', 'archived'] as const;

export const collections = pgTable(
  'collections',
  {
    id: id(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    imageFileId: uuid('image_file_id').references(() => fileAssets.id), // xmod
    sortOrder: integer('sort_order').notNull().default(0),
    isVisible: boolean('is_visible').notNull().default(true),
    isSample: boolean('is_sample').notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex('collections_slug_key').on(t.slug), index('collections_image_idx').on(t.imageFileId)],
);

export const subcategories = pgTable(
  'subcategories',
  {
    id: id(),
    collectionId: uuid('collection_id').notNull().references(() => collections.id),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isVisible: boolean('is_visible').notNull().default(true),
    isSample: boolean('is_sample').notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex('subcategories_collection_slug_key').on(t.collectionId, t.slug)],
);

export const products = pgTable(
  'products',
  {
    id: id(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    collectionId: uuid('collection_id').notNull().references(() => collections.id),
    subcategoryId: uuid('subcategory_id').references(() => subcategories.id),
    fulfilmentType: text('fulfilment_type', { enum: FULFILMENT }).notNull(),
    status: text('status', { enum: PRODUCT_STATUS }).notNull().default('draft'),
    leadTimeDays: integer('lead_time_days'),
    customisationFields: jsonb('customisation_fields').notNull().default([]),
    freeDelivery: boolean('free_delivery').notNull().default(false),
    showStock: boolean('show_stock').notNull().default(false),
    /** The admin's "Taking new orders" switch for made-to-order pieces. */
    acceptingOrders: boolean('accepting_orders').notNull().default(true),
    isFeatured: boolean('is_featured').notNull().default(false),
    ratingAverage: numeric('rating_average', { precision: 3, scale: 2, mode: 'number' }),
    ratingCount: integer('rating_count').notNull().default(0),
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      (): SQL => sql`setweight(to_tsvector('english', coalesce(name, '')), 'A') || setweight(to_tsvector('english', coalesce(description, '')), 'B')`,
    ),
    isSample: boolean('is_sample').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('products_slug_key').on(t.slug),
    index('products_listing_idx').on(t.status, t.collectionId, t.subcategoryId),
    index('products_collection_idx').on(t.collectionId),
    index('products_subcategory_idx').on(t.subcategoryId),
    index('products_search_idx').using('gin', t.searchVector),
    index('products_name_trgm_idx').using('gin', sql`${t.name} gin_trgm_ops`),
    check('products_fulfilment_check', sql`${t.fulfilmentType} in (${inList(FULFILMENT)})`),
    check('products_status_check', sql`${t.status} in (${inList(PRODUCT_STATUS)})`),
    check('products_lead_time_check', sql`${t.leadTimeDays} is null or ${t.leadTimeDays} >= 0`),
    check('products_rating_check', sql`${t.ratingCount} >= 0 and (${t.ratingAverage} is null or ${t.ratingAverage} between 1 and 5)`),
  ],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    size: text('size'),
    colour: text('colour'),
    design: text('design'),
    pricePaise: integer('price_paise').notNull(),
    comparePricePaise: integer('compare_price_paise'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('product_variants_sku_key').on(t.sku),
    index('product_variants_product_idx').on(t.productId),
    check('product_variants_price_check', sql`${t.pricePaise} >= 0`),
    check('product_variants_compare_check', sql`${t.comparePricePaise} is null or ${t.comparePricePaise} >= 0`),
  ],
);

export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull().references(() => fileAssets.id), // xmod
    alt: text('alt').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (t) => [index('product_images_product_idx').on(t.productId), index('product_images_file_idx').on(t.fileId)],
);
