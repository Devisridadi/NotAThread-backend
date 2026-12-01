import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, id, inList, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';
import { orders } from './orders.schema';

/** The kinds the admin offers screen uses. Everything but a coupon applies by itself (D17). */
const KINDS = ['coupon', 'automatic', 'first_order', 'free_delivery', 'festival'] as const;
const DISCOUNT_TYPES = ['percent', 'fixed', 'free_delivery'] as const;
const SCOPES = ['global', 'service_area', 'product_type'] as const;

export const promotions = pgTable(
  'promotions',
  {
    id: id(),
    kind: text('kind', { enum: KINDS }).notNull(),
    code: citext('code'),
    name: text('name').notNull(),
    discountType: text('discount_type', { enum: DISCOUNT_TYPES }).notNull(),
    percentBps: integer('percent_bps'),
    fixedPaise: integer('fixed_paise'),
    maxDiscountPaise: integer('max_discount_paise'),
    minOrderPaise: integer('min_order_paise'),
    firstOrderOnly: boolean('first_order_only').notNull().default(false),
    appliesTo: jsonb('applies_to'),
    stackable: boolean('stackable').notNull().default(false),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at'),
    usageLimitTotal: integer('usage_limit_total'),
    usageLimitPerUser: integer('usage_limit_per_user'),
    isActive: boolean('is_active').notNull().default(true),
    showOnLanding: boolean('show_on_landing').notNull().default(false),
    showOnHome: boolean('show_on_home').notNull().default(false),
    isSample: boolean('is_sample').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('promotions_code_key').on(t.code),
    index('promotions_active_idx').on(t.isActive, t.startsAt),
    check('promotions_kind_check', sql`${t.kind} in (${inList(KINDS)})`),
    check('promotions_discount_type_check', sql`${t.discountType} in (${inList(DISCOUNT_TYPES)})`),
    check('promotions_code_check', sql`(${t.kind} = 'coupon') = (${t.code} is not null)`),
    check(
      'promotions_value_check',
      sql`(${t.discountType} = 'percent' and ${t.percentBps} between 1 and 10000 and ${t.fixedPaise} is null)
        or (${t.discountType} = 'fixed' and ${t.fixedPaise} > 0 and ${t.percentBps} is null)
        or (${t.discountType} = 'free_delivery' and ${t.percentBps} is null and ${t.fixedPaise} is null)`,
    ),
    check(
      'promotions_limits_check',
      sql`coalesce(${t.maxDiscountPaise}, 0) >= 0 and coalesce(${t.minOrderPaise}, 0) >= 0
        and coalesce(${t.usageLimitTotal}, 1) > 0 and coalesce(${t.usageLimitPerUser}, 1) > 0
        and (${t.endsAt} is null or ${t.endsAt} > ${t.startsAt})`,
    ),
  ],
);

export const promotionRedemptions = pgTable(
  'promotion_redemptions',
  {
    id: id(),
    promotionId: uuid('promotion_id').notNull().references(() => promotions.id),
    userId: uuid('user_id').notNull().references(() => users.id), // xmod
    orderId: uuid('order_id').notNull().references(() => orders.id), // xmod
    discountPaise: integer('discount_paise').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('promotion_redemptions_promotion_order_key').on(t.promotionId, t.orderId),
    index('promotion_redemptions_user_idx').on(t.userId),
    index('promotion_redemptions_order_idx').on(t.orderId),
    check('promotion_redemptions_discount_check', sql`${t.discountPaise} >= 0`),
  ],
);

export const serviceAreas = pgTable(
  'service_areas',
  {
    id: id(),
    pinCode: text('pin_code').notNull(),
    areaName: text('area_name'),
    city: text('city').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    baseDeliveryChargePaise: integer('base_delivery_charge_paise').notNull(),
    isSample: boolean('is_sample').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('service_areas_pin_key').on(t.pinCode),
    check('service_areas_pin_check', sql`${t.pinCode} ~ '^[1-9][0-9]{5}$'`),
    check('service_areas_charge_check', sql`${t.baseDeliveryChargePaise} >= 0`),
  ],
);

export const deliveryRules = pgTable(
  'delivery_rules',
  {
    id: id(),
    name: text('name').notNull(),
    scope: text('scope', { enum: SCOPES }).notNull(),
    serviceAreaId: uuid('service_area_id').references(() => serviceAreas.id, { onDelete: 'cascade' }),
    fulfilmentType: text('fulfilment_type', { enum: ['ready_made', 'made_to_order', 'quotation_only'] }),
    minOrderPaise: integer('min_order_paise'),
    chargePaise: integer('charge_paise').notNull().default(0),
    isFree: boolean('is_free').notNull().default(false),
    priority: integer('priority').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    index('delivery_rules_area_idx').on(t.serviceAreaId),
    check('delivery_rules_scope_check', sql`${t.scope} in (${inList(SCOPES)})`),
    check('delivery_rules_area_check', sql`${t.scope} <> 'service_area' or ${t.serviceAreaId} is not null`),
    check('delivery_rules_type_check', sql`${t.scope} <> 'product_type' or ${t.fulfilmentType} is not null`),
    check('delivery_rules_money_check', sql`${t.chargePaise} >= 0 and coalesce(${t.minOrderPaise}, 0) >= 0`),
  ],
);
