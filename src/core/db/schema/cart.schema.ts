import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { productVariants, products } from './catalog.schema';
import { createdAt, id, timestamps } from './columns';
import { users } from './identity.schema';

export const carts = pgTable(
  'carts',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), // xmod
    ...timestamps(),
  },
  (t) => [uniqueIndex('carts_user_key').on(t.userId)],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: id(),
    cartId: uuid('cart_id').notNull().references(() => carts.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }), // xmod
    variantId: uuid('variant_id').notNull().references(() => productVariants.id, { onDelete: 'cascade' }), // xmod
    quantity: integer('quantity').notNull(),
    customisation: jsonb('customisation'),
    /** Empty text when there is no customisation, so the same choice is one line. */
    customisationHash: text('customisation_hash').notNull().default(''),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('cart_items_line_key').on(t.cartId, t.variantId, t.customisationHash),
    index('cart_items_product_idx').on(t.productId),
    index('cart_items_variant_idx').on(t.variantId),
    check('cart_items_quantity_check', sql`${t.quantity} between 1 and 99`),
  ],
);

export const wishlistItems = pgTable(
  'wishlist_items',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), // xmod
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }), // xmod
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] }), index('wishlist_items_product_idx').on(t.productId)],
);
