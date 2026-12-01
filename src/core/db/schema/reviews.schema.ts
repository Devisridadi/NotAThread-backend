import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core';
import { products } from './catalog.schema';
import { createdAt, id, inList, timestamps, timestamptz } from './columns';
import { fileAssets } from './files.schema';
import { users } from './identity.schema';
import { orders } from './orders.schema';

const STATUS = ['pending', 'approved', 'rejected', 'hidden'] as const;

export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id), // xmod
    productId: uuid('product_id').references(() => products.id), // xmod
    orderId: uuid('order_id').notNull().references(() => orders.id), // xmod
    rating: integer('rating').notNull(),
    body: text('body').notNull(),
    status: text('status', { enum: STATUS }).notNull().default('pending'),
    featuredOnLanding: boolean('featured_on_landing').notNull().default(false),
    featuredOnHome: boolean('featured_on_home').notNull().default(false),
    moderatedBy: uuid('moderated_by').references(() => users.id), // xmod
    moderatedAt: timestamptz('moderated_at'),
    ...timestamps(),
  },
  (t) => [
    // A custom order has no product: it still gets one review.
    unique('reviews_user_product_order_key').on(t.userId, t.productId, t.orderId).nullsNotDistinct(),
    index('reviews_product_status_idx').on(t.productId, t.status),
    index('reviews_status_idx').on(t.status, t.createdAt),
    index('reviews_order_idx').on(t.orderId),
    index('reviews_moderator_idx').on(t.moderatedBy),
    check('reviews_rating_check', sql`${t.rating} between 1 and 5`),
    check('reviews_status_check', sql`${t.status} in (${inList(STATUS)})`),
    check(
      'reviews_featured_check',
      sql`${t.status} = 'approved' or (not ${t.featuredOnLanding} and not ${t.featuredOnHome})`,
    ),
  ],
);

export const reviewImages = pgTable(
  'review_images',
  {
    reviewId: uuid('review_id').notNull().references(() => reviews.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull().references(() => fileAssets.id), // xmod
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.fileId] }), index('review_images_file_idx').on(t.fileId)],
);
