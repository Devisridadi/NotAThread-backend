/** Offers, coupons, delivery areas and charges (D10, D17). Money is integer paise. */
import { z } from 'zod';
import type { IsoDateTime, Paise, Uuid } from './entities';

export const PROMOTION_KINDS = ['coupon', 'automatic', 'first_order', 'free_delivery', 'festival'] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];
export const DISCOUNT_TYPES = ['percent', 'fixed', 'free_delivery'] as const;
export type DiscountType = (typeof DISCOUNT_TYPES)[number];

const PAISE_LIMIT = 100_000_000;

/** An offer as the admin sees and edits it. */
export interface Promotion {
  id: Uuid;
  name: string;
  kind: PromotionKind;
  /** Only coupons have a code. */
  code: string | null;
  discountType: DiscountType;
  /** Percent as a whole number, or paise for a fixed amount. Zero for free delivery. */
  value: number;
  minOrderPaise: Paise;
  maxDiscountPaise: Paise | null;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime | null;
  usageLimit: number | null;
  perCustomerLimit: number | null;
  /** Orders that used it and were not cancelled. */
  usedCount: number;
  isActive: boolean;
  /** When false, a coupon cannot be added on top of an automatic discount. */
  stackable: boolean;
  showOnLanding: boolean;
  showOnHome: boolean;
  /** Empty means every collection. */
  collectionIds: Uuid[];
  isSample: boolean;
}

export interface ServiceArea {
  id: Uuid;
  pinCode: string;
  city: string;
  chargePaise: Paise;
  isActive: boolean;
  isSample: boolean;
}

export interface DeliveryRules {
  /** Orders at or above this value travel free. Null turns the rule off. */
  freeAbovePaise: Paise | null;
  notServiceableMessage: string;
}

export const DEFAULT_NOT_SERVICEABLE_MESSAGE =
  'We work out the delivery charge to this address after you order, and tell you the new total before you pay.';

const text = (what: string, max: number) =>
  z.string({ error: `Enter ${what}.` }).trim().min(1, `Enter ${what}.`).max(max, `Use at most ${max} characters.`);
const money = (what: string) =>
  z.number({ error: `${what} must be a rupee amount.` }).int().min(0, `${what} cannot be negative.`).max(PAISE_LIMIT, `${what} is too large.`);
const date = (what: string) => z.iso.datetime({ error: `${what} must be a date and time.` });

export const pinCodeSchema = z
  .string({ error: 'Enter a 6-digit PIN code.' })
  .trim()
  .regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit PIN code.');

export const couponCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{2,23}$/, 'Use 3 to 24 letters, numbers, hyphens or underscores.');

export const promotionInputSchema = z
  .object({
    name: text('an offer name', 80),
    kind: z.enum(PROMOTION_KINDS),
    code: couponCodeSchema.nullish().transform((value) => value ?? null),
    discountType: z.enum(DISCOUNT_TYPES),
    value: z.number().int().min(0).max(PAISE_LIMIT),
    minOrderPaise: money('The minimum order').default(0),
    maxDiscountPaise: money('The largest discount').nullish().transform((value) => value ?? null),
    startsAt: date('The start'),
    endsAt: date('The end').nullish().transform((value) => value ?? null),
    usageLimit: z.number().int().min(1).max(1_000_000).nullish().transform((value) => value ?? null),
    perCustomerLimit: z.number().int().min(1).max(1000).nullish().transform((value) => value ?? null),
    isActive: z.boolean().default(true),
    stackable: z.boolean().default(false),
    showOnLanding: z.boolean().default(false),
    showOnHome: z.boolean().default(false),
    collectionIds: z.array(z.uuid()).max(20).default([]),
  })
  .superRefine((offer, context) => {
    const issue = (path: string, message: string) => context.addIssue({ code: 'custom', path: [path], message });
    if (offer.kind === 'coupon' && !offer.code) issue('code', 'A coupon needs a code.');
    if (offer.kind !== 'coupon' && offer.code) issue('code', 'Only a coupon has a code.');
    if (offer.discountType === 'percent' && (offer.value < 1 || offer.value > 100)) issue('value', 'Enter a percentage from 1 to 100.');
    if (offer.discountType === 'fixed' && offer.value < 1) issue('value', 'Enter an amount above zero.');
    if (offer.discountType === 'free_delivery' && offer.value !== 0) issue('value', 'Free delivery has no amount.');
    if (offer.kind === 'free_delivery' && offer.discountType !== 'free_delivery') issue('discountType', 'A free-delivery offer gives free delivery.');
    if (offer.kind !== 'free_delivery' && offer.kind !== 'coupon' && offer.discountType === 'free_delivery') {
      issue('discountType', 'Choose a percentage or an amount.');
    }
    if (offer.endsAt && Date.parse(offer.endsAt) <= Date.parse(offer.startsAt)) issue('endsAt', 'The end must be after the start.');
    if ((offer.showOnLanding || offer.showOnHome) && offer.kind === 'coupon' && !offer.code) issue('code', 'A coupon needs a code.');
  });
export type PromotionInput = z.output<typeof promotionInputSchema>;

export const serviceAreaInputSchema = z.object({
  pinCode: pinCodeSchema,
  city: text('a city', 80),
  chargePaise: money('The delivery charge'),
  isActive: z.boolean().default(true),
});

export const deliveryRulesInputSchema = z.object({
  freeAbovePaise: money('The free-delivery amount').nullable(),
  notServiceableMessage: text('a message', 300),
});

export const offersQuerySchema = z.object({ placement: z.enum(['landing', 'home']),
  /** The offers the page content picked, in this order. Only running ones come back. */
  ids: z
    .string()
    .max(400)
    .optional()
    .transform((value) => value?.split(',').filter((id) => /^[0-9a-f-]{36}$/i.test(id))),
});
export const areaCheckQuerySchema = z.object({ pin: pinCodeSchema });

export interface AreaCheck {
  pinCode: string;
  serviceable: boolean;
  city: string | null;
  deliveryChargePaise: Paise | null;
  /** What to tell a visitor outside the delivery areas. */
  message: string | null;
}

/** The rule that set the delivery charge, in the order of D17. */
export type DeliveryRuleName = 'to_be_quoted' | 'admin_override' | 'promotion' | 'product_free_delivery' | 'free_above' | 'area_charge';
