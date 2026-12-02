/**
 * The price calculation, with no database in it. Offers apply in the order of D17:
 *   1. the best automatic discount (automatic, festival, first-order),
 *   2. one coupon on what remains, unless the coupon may not be combined; then the better of the two wins,
 *   3. delivery: admin override; outside the local areas it is quoted later; otherwise an offer, the product's flag, the order-value rule, the area charge.
 * All money is integer paise and every division rounds down.
 */
import type { AppliedPromotion, PriceBreakdown } from '@nat/contracts/entities';
import type { DeliveryRuleName, DiscountType, PromotionKind } from '@nat/contracts/pricing';
import type { CouponResult, PriceLine } from '../../core/ports/pricing.port';

export interface PromotionRule {
  id: string;
  name: string;
  kind: PromotionKind;
  code: string | null;
  discountType: DiscountType;
  percentBps: number | null;
  fixedPaise: number | null;
  maxDiscountPaise: number | null;
  minOrderPaise: number;
  firstOrderOnly: boolean;
  collectionIds: string[];
  stackable: boolean;
  startsAt: Date;
  endsAt: Date | null;
  usageLimitTotal: number | null;
  usageLimitPerUser: number | null;
  isActive: boolean;
  usedTotal: number;
  usedByUser: number;
}

export interface PriceInput {
  lines: PriceLine[];
  now: Date;
  couponCode: string | null;
  isFirstOrder: boolean;
  /** The charge of the local delivery area, or null for any other address. */
  areaChargePaise: number | null;
  freeAbovePaise: number | null;
  deliveryOverridePaise: number | null;
  promotions: PromotionRule[];
}

export interface PriceResult {
  breakdown: PriceBreakdown;
  serviceable: boolean;
  coupon: CouponResult | null;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** The pieces an offer covers: all of them, or those in its collections. */
const coveredSubtotal = (rule: PromotionRule, lines: PriceLine[]) =>
  lines
    .filter((line) => rule.collectionIds.length === 0 || rule.collectionIds.includes(line.collectionId))
    .reduce((sum, line) => sum + line.unitPricePaise * line.quantity, 0);

/** Why an offer cannot be used now, or null when it can. */
export function whyNot(rule: PromotionRule, input: PriceInput): string | null {
  if (!rule.isActive) return 'This offer is not available right now.';
  if (input.now < rule.startsAt) return 'This offer has not started yet.';
  if (rule.endsAt && input.now >= rule.endsAt) return 'This offer has ended.';
  if (rule.usageLimitTotal !== null && rule.usedTotal >= rule.usageLimitTotal) return 'This offer has been fully used.';
  if (rule.usageLimitPerUser !== null && rule.usedByUser >= rule.usageLimitPerUser) return 'You have already used this offer.';
  if ((rule.kind === 'first_order' || rule.firstOrderOnly) && !input.isFirstOrder) return 'This offer is only for a first order.';
  const covered = coveredSubtotal(rule, input.lines);
  if (covered === 0) return 'This offer does not apply to the pieces in your cart.';
  if (covered < rule.minOrderPaise) return `Spend ${rupees(rule.minOrderPaise)} or more to use this offer.`;
  return null;
}

/** What an offer takes off, from `base` (the part of the order it may reduce). */
function discountOf(rule: PromotionRule, base: number): number {
  if (base <= 0) return 0;
  let amount = 0;
  if (rule.discountType === 'percent') amount = Math.floor((base * (rule.percentBps ?? 0)) / 10_000);
  else if (rule.discountType === 'fixed') amount = rule.fixedPaise ?? 0;
  if (rule.maxDiscountPaise !== null) amount = Math.min(amount, rule.maxDiscountPaise);
  return Math.max(0, Math.min(amount, base));
}

const AUTOMATIC_KINDS: PromotionKind[] = ['automatic', 'festival', 'first_order'];

export function calculatePrice(input: PriceInput): PriceResult {
  const { lines } = input;
  const subtotal = lines.reduce((sum, line) => sum + line.unitPricePaise * line.quantity, 0);
  const applied: AppliedPromotion[] = [];
  const item = (rule: PromotionRule, discountPaise: number): AppliedPromotion => ({
    promotionId: rule.id,
    code: rule.code,
    name: rule.name,
    target: 'items',
    discountPaise,
  });

  // 1. The best automatic discount.
  const automatic = input.promotions
    .filter((rule) => AUTOMATIC_KINDS.includes(rule.kind) && rule.discountType !== 'free_delivery' && !whyNot(rule, input))
    .map((rule) => ({ rule, amount: discountOf(rule, coveredSubtotal(rule, lines)) }))
    .filter((entry) => entry.amount > 0)
    .sort((a, b) => b.amount - a.amount || a.rule.name.localeCompare(b.rule.name))[0];
  let discount = 0;
  if (automatic) {
    discount = automatic.amount;
    applied.push(item(automatic.rule, automatic.amount));
  }

  // 2. One coupon.
  let coupon: CouponResult | null = null;
  let couponDeliveryRule: PromotionRule | null = null;
  const code = input.couponCode?.trim().toUpperCase() || null;
  if (code) {
    const rule = input.promotions.find((item) => item.kind === 'coupon' && item.code?.toUpperCase() === code);
    const reason = rule ? whyNot(rule, input) : 'That code is not valid.';
    if (!rule || reason) {
      coupon = { code, valid: false, message: reason };
    } else if (rule.discountType === 'free_delivery' && input.areaChargePaise === null && input.deliveryOverridePaise === null) {
      coupon = { code, valid: false, message: 'Free delivery codes work only for local delivery addresses.' };
    } else if (rule.discountType === 'free_delivery') {
      couponDeliveryRule = rule;
      coupon = { code, valid: true, message: null };
    } else {
      const covered = coveredSubtotal(rule, lines);
      if (rule.stackable || !automatic) {
        const amount = discountOf(rule, Math.max(0, covered - (rule.stackable ? discount : 0)));
        if (amount > 0) {
          discount += amount;
          applied.push(item(rule, amount));
          coupon = { code, valid: true, message: null };
        } else coupon = { code, valid: false, message: 'This code gives no discount on your cart.' };
      } else {
        // The code may not be combined: the customer keeps whichever is worth more.
        const alone = discountOf(rule, covered);
        if (alone > automatic.amount) {
          applied.length = 0;
          discount = alone;
          applied.push(item(rule, alone));
          coupon = { code, valid: true, message: null };
        } else {
          coupon = { code, valid: false, message: `This code cannot be used with "${automatic.rule.name}", which is already applied and is worth more.` };
        }
      }
    }
  }
  discount = Math.min(discount, subtotal);

  // 3. Delivery.
  const serviceable = input.areaChargePaise !== null;
  const areaCharge = input.areaChargePaise ?? 0;
  const afterDiscount = subtotal - discount;
  let deliveryCharge = areaCharge;
  let deliveryRule: DeliveryRuleName = 'area_charge';
  const deliveryOffer =
    couponDeliveryRule ??
    input.promotions.find(
      (rule) =>
        rule.kind !== 'coupon' &&
        (rule.kind === 'free_delivery' || rule.discountType === 'free_delivery') &&
        !whyNot(rule, input),
    ) ??
    null;

  if (input.deliveryOverridePaise !== null) {
    deliveryCharge = input.deliveryOverridePaise;
    deliveryRule = 'admin_override';
  } else if (!serviceable) {
    // Outside the local areas no free-delivery rule applies: the shop quotes the charge after the order.
    deliveryCharge = 0;
    deliveryRule = 'to_be_quoted';
  } else if (deliveryOffer) {
    deliveryCharge = 0;
    deliveryRule = 'promotion';
    if (areaCharge > 0) {
      applied.push({ promotionId: deliveryOffer.id, code: deliveryOffer.code, name: deliveryOffer.name, target: 'delivery', discountPaise: areaCharge });
    }
  } else if (lines.length > 0 && lines.every((line) => line.freeDelivery)) {
    deliveryCharge = 0;
    deliveryRule = 'product_free_delivery';
  } else if (input.freeAbovePaise !== null && afterDiscount >= input.freeAbovePaise) {
    deliveryCharge = 0;
    deliveryRule = 'free_above';
  }

  const breakdown: PriceBreakdown = {
    subtotalPaise: subtotal,
    discountPaise: discount,
    deliveryChargePaise: deliveryCharge,
    taxPaise: 0,
    totalPaise: afterDiscount + deliveryCharge,
    appliedPromotions: applied,
    deliveryRule,
  };
  return { breakdown, serviceable, coupon };
}
