import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { productVariants, products } from './catalog.schema';
import { createdAt, id, inList, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';
import { customRequests, quotationVersions } from './requests.schema';

const ORDER_TYPES = ['regular', 'custom'] as const;
const ORDER_STATUS = [
  'placed', 'confirmed', 'in_production', 'quality_check', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'cancelled',
] as const;
const ORDER_SOURCES = ['website', 'whatsapp', 'instagram', 'phone', 'in_person'] as const;
const PAYMENT_STATUS = ['unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded'] as const;

export const orders = pgTable(
  'orders',
  {
    id: id(),
    /** Regular orders take the next number. A custom order reuses its request's NAT-CUS number (D23). */
    ref: text('ref').notNull().default(sql`next_order_ref()`),
    type: text('type', { enum: ORDER_TYPES }).notNull().default('regular'),
    userId: uuid('user_id').notNull().references(() => users.id), // xmod
    /** Where the sale was made. Anything but the website was added by the admin. */
    source: text('source', { enum: ORDER_SOURCES }).notNull().default('website'),
    status: text('status', { enum: ORDER_STATUS }).notNull().default('placed'),
    paymentStatus: text('payment_status', { enum: PAYMENT_STATUS }).notNull().default('unpaid'),
    addressSnapshot: jsonb('address_snapshot').notNull(),
    subtotalPaise: integer('subtotal_paise').notNull(),
    discountPaise: integer('discount_paise').notNull().default(0),
    deliveryChargePaise: integer('delivery_charge_paise').notNull().default(0),
    deliveryOverridePaise: integer('delivery_override_paise'),
    taxPaise: integer('tax_paise').notNull().default(0),
    totalPaise: integer('total_paise').notNull(),
    paidPaise: integer('paid_paise').notNull().default(0),
    refundedPaise: integer('refunded_paise').notNull().default(0),
    customRequestId: uuid('custom_request_id').references(() => customRequests.id), // xmod
    quotationVersionId: uuid('quotation_version_id').references(() => quotationVersions.id), // xmod
    pricingSnapshot: jsonb('pricing_snapshot').notNull(),
    placedAt: timestamptz('placed_at').notNull().defaultNow(),
    confirmedAt: timestamptz('confirmed_at'),
    productionStartedAt: timestamptz('production_started_at'),
    deliveredAt: timestamptz('delivered_at'),
    cancelledAt: timestamptz('cancelled_at'),
    cancelReason: text('cancel_reason'),
    cancelledBy: uuid('cancelled_by').references(() => users.id), // xmod
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('orders_ref_key').on(t.ref),
    uniqueIndex('orders_custom_request_key').on(t.customRequestId),
    index('orders_user_type_placed_idx').on(t.userId, t.type, t.placedAt.desc()),
    index('orders_status_placed_idx').on(t.status, t.placedAt.desc()),
    index('orders_quotation_idx').on(t.quotationVersionId),
    index('orders_cancelled_by_idx').on(t.cancelledBy),
    check('orders_type_check', sql`${t.type} in (${inList(ORDER_TYPES)})`),
    check('orders_source_check', sql`${t.source} in (${inList(ORDER_SOURCES)})`),
    check('orders_status_check', sql`${t.status} in (${inList(ORDER_STATUS)})`),
    check('orders_payment_status_check', sql`${t.paymentStatus} in (${inList(PAYMENT_STATUS)})`),
    check(
      'orders_money_check',
      sql`${t.subtotalPaise} >= 0 and ${t.discountPaise} >= 0 and ${t.discountPaise} <= ${t.subtotalPaise}
        and ${t.deliveryChargePaise} >= 0 and (${t.deliveryOverridePaise} is null or ${t.deliveryOverridePaise} >= 0)
        and ${t.taxPaise} >= 0 and ${t.paidPaise} >= 0 and ${t.refundedPaise} >= 0 and ${t.totalPaise} >= 0
        and ${t.totalPaise} = ${t.subtotalPaise} - ${t.discountPaise} + ${t.deliveryChargePaise} + ${t.taxPaise}`,
    ),
    check(
      'orders_custom_link_check',
      sql`(${t.type} = 'custom' and ${t.customRequestId} is not null and ${t.quotationVersionId} is not null and ${t.ref} ~ '^NAT-CUS-[0-9]{6,}$')
        or (${t.type} = 'regular' and ${t.customRequestId} is null and ${t.quotationVersionId} is null and ${t.ref} ~ '^NAT-ORD-[0-9]{6,}$')`,
    ),
    check('orders_cancel_check', sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    /** Empty only for the single line of a custom order priced by a quotation. */
    productId: uuid('product_id').references(() => products.id), // xmod
    variantId: uuid('variant_id').references(() => productVariants.id), // xmod
    nameSnapshot: text('name_snapshot').notNull(),
    variantSnapshot: text('variant_snapshot'),
    unitPricePaise: integer('unit_price_paise').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalPaise: integer('line_total_paise').notNull(),
    customisation: jsonb('customisation'),
    ...timestamps(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    index('order_items_product_idx').on(t.productId),
    index('order_items_variant_idx').on(t.variantId),
    check('order_items_money_check', sql`${t.unitPricePaise} >= 0 and ${t.lineTotalPaise} = ${t.unitPricePaise} * ${t.quantity}`),
    check('order_items_quantity_check', sql`${t.quantity} > 0`),
  ],
);

export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    fromStatus: text('from_status', { enum: ORDER_STATUS }),
    toStatus: text('to_status', { enum: ORDER_STATUS }).notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id), // xmod
    actorRole: text('actor_role', { enum: ['customer', 'admin', 'system'] }).notNull(),
    reason: text('reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('order_status_history_order_idx').on(t.orderId, t.createdAt),
    index('order_status_history_actor_idx').on(t.actorUserId),
    check('order_status_history_from_check', sql`${t.fromStatus} is null or ${t.fromStatus} in (${inList(ORDER_STATUS)})`),
    check('order_status_history_to_check', sql`${t.toStatus} in (${inList(ORDER_STATUS)})`),
    check('order_status_history_role_check', sql`${t.actorRole} in ('customer', 'admin', 'system')`),
  ],
);

/** Internal only, never shown to customers. */
export const orderNotes = pgTable(
  'order_notes',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    authorUserId: uuid('author_user_id').notNull().references(() => users.id), // xmod
    body: text('body').notNull(),
    ...timestamps(),
  },
  (t) => [index('order_notes_order_idx').on(t.orderId), index('order_notes_author_idx').on(t.authorUserId)],
);

export const deliveryRecords = pgTable(
  'delivery_records',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id),
    method: text('method', { enum: ['own', 'courier', 'pickup'] }).notNull().default('own'),
    expectedOn: date('expected_on'),
    carrierName: text('carrier_name'),
    trackingRef: text('tracking_ref'),
    trackingUrl: text('tracking_url'),
    deliveryNote: text('delivery_note'),
    dispatchedAt: timestamptz('dispatched_at'),
    deliveredAt: timestamptz('delivered_at'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('delivery_records_order_key').on(t.orderId),
    check('delivery_records_method_check', sql`${t.method} in ('own', 'courier', 'pickup')`),
  ],
);

