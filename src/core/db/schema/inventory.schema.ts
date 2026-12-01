import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, numeric, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { productVariants, products } from './catalog.schema';
import { createdAt, id, inList, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';
import { orderItems, orders } from './orders.schema';

const MOVEMENT_REASONS = ['order_placed', 'order_cancelled', 'manual_adjust', 'restock', 'return', 'damaged'] as const;
const USAGE_KINDS = ['purchase', 'usage', 'wastage', 'correction'] as const;
const MATERIAL_CATEGORIES = ['yarn', 'backing', 'frame', 'adhesive', 'packaging', 'other'] as const;

export const inventoryItems = pgTable(
  'inventory_items',
  {
    variantId: uuid('variant_id').primaryKey().references(() => productVariants.id, { onDelete: 'cascade' }), // xmod
    quantityOnHand: integer('quantity_on_hand').notNull().default(0),
    lowStockThreshold: integer('low_stock_threshold').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('inventory_items_quantity_check', sql`${t.quantityOnHand} >= 0`),
    check('inventory_items_threshold_check', sql`${t.lowStockThreshold} >= 0`),
  ],
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: id(),
    variantId: uuid('variant_id').notNull().references(() => productVariants.id), // xmod
    delta: integer('delta').notNull(),
    reason: text('reason', { enum: MOVEMENT_REASONS }).notNull(),
    orderItemId: uuid('order_item_id').references(() => orderItems.id), // xmod
    actorUserId: uuid('actor_user_id').references(() => users.id), // xmod
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [
    // Makes releasing or retrying an order line safe to repeat.
    uniqueIndex('stock_movements_order_item_reason_key').on(t.orderItemId, t.reason),
    index('stock_movements_variant_idx').on(t.variantId, t.createdAt),
    index('stock_movements_actor_idx').on(t.actorUserId),
    check('stock_movements_reason_check', sql`${t.reason} in (${inList(MOVEMENT_REASONS)})`),
    check('stock_movements_delta_check', sql`${t.delta} <> 0`),
  ],
);

export const materials = pgTable(
  'materials',
  {
    id: id(),
    name: text('name').notNull(),
    category: text('category', { enum: MATERIAL_CATEGORIES }).notNull().default('other'),
    unit: text('unit').notNull(),
    quantityOnHand: numeric('quantity_on_hand', { precision: 12, scale: 3 }).notNull().default('0'),
    lowThreshold: numeric('low_threshold', { precision: 12, scale: 3 }).notNull().default('0'),
    costPerUnitPaise: integer('cost_per_unit_paise').notNull().default(0),
    supplier: text('supplier'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check('materials_category_check', sql`${t.category} in (${inList(MATERIAL_CATEGORIES)})`),
    check('materials_quantity_check', sql`${t.quantityOnHand} >= 0 and ${t.lowThreshold} >= 0 and ${t.costPerUnitPaise} >= 0`),
  ],
);

/** Every change to a material: bought, used, wasted or corrected. */
export const materialUsages = pgTable(
  'material_usages',
  {
    id: id(),
    materialId: uuid('material_id').notNull().references(() => materials.id),
    kind: text('kind', { enum: USAGE_KINDS }).notNull().default('usage'),
    orderId: uuid('order_id').references(() => orders.id), // xmod
    productId: uuid('product_id').references(() => products.id), // xmod
    quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
    costPaise: integer('cost_paise'),
    note: text('note'),
    recordedBy: uuid('recorded_by').notNull().references(() => users.id), // xmod
    ...timestamps(),
  },
  (t) => [
    index('material_usages_material_idx').on(t.materialId, t.createdAt),
    index('material_usages_order_idx').on(t.orderId),
    index('material_usages_product_idx').on(t.productId),
    index('material_usages_recorder_idx').on(t.recordedBy),
    check('material_usages_kind_check', sql`${t.kind} in (${inList(USAGE_KINDS)})`),
    check('material_usages_quantity_check', sql`${t.quantity} <> 0 and (${t.costPaise} is null or ${t.costPaise} >= 0)`),
  ],
);
