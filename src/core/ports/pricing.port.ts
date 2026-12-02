import type { AreaCheck } from '@nat/contracts/pricing';
import type { AppliedPromotion, PriceBreakdown } from '@nat/contracts/entities';
import type { Tx } from '../db/database';

/** One priced piece of a cart, as the catalogue says it costs now. */
export interface PriceLine {
  unitPricePaise: number;
  quantity: number;
  collectionId: string;
  /** The product's own free-delivery flag. */
  freeDelivery: boolean;
}

export interface PriceRequest {
  userId: string;
  lines: PriceLine[];
  pinCode: string;
  countryCode: string;
  couponCode?: string | null;
  /** Set by the admin on an order to replace the delivery charge (D17, first in line). */
  deliveryOverridePaise?: number | null;
}

export interface CouponResult {
  code: string;
  valid: boolean;
  /** What to tell the customer when the code is not accepted. */
  message: string | null;
}

export interface PriceQuote {
  breakdown: PriceBreakdown;
  /** False outside the local delivery areas: the shop adds the delivery charge after the order. */
  serviceable: boolean;
  city: string | null;
  coupon: CouponResult | null;
  notServiceableMessage: string | null;
}

export interface PricingPort {
  /**
   * The one price calculation for quotes and orders. Prices sent by a browser are never used. With a
   * transaction, offers that have a usage limit are locked until it ends, so a limit cannot be passed.
   */
  price(request: PriceRequest, tx?: Tx): Promise<PriceQuote>;
  /** Records which offers an order used. */
  redeem(tx: Tx, input: { orderId: string; userId: string; applied: AppliedPromotion[] }): Promise<void>;
  /** Frees the offers an order used (when it is cancelled), so their limits count only live orders. */
  release(tx: Tx, orderId: string): Promise<void>;
  checkArea(pinCode: string): Promise<AreaCheck>;
  /** Whether an address is in a local delivery area with a fixed charge. */
  isLocal(address: { countryCode: string; pinCode: string }, tx?: Tx): Promise<boolean>;
}
