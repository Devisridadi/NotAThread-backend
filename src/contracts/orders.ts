/** Checkout, orders (paid before they are confirmed), tracking, and the admin's order management. */
import { z } from 'zod';
import type { Address, AppliedPromotion, IsoDateTime, Order, PriceBreakdown, Uuid } from './entities';
import type { CartLine } from './cart';
import type { OrderStatus, OrderType, PaymentStatus } from './enums';

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'placed', 'confirmed', 'in_production', 'quality_check', 'ready_for_delivery', 'out_for_delivery', 'delivered', 'cancelled',
];

/**
 * The moves the status machine allows (the server checks every one). Cancelling is not a status move:
 * it has its own request with a reason, and it returns the stock. Going back one step is allowed.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  placed: ['confirmed'],
  confirmed: ['in_production', 'ready_for_delivery'],
  in_production: ['quality_check'],
  quality_check: ['ready_for_delivery', 'in_production'],
  ready_for_delivery: ['out_for_delivery', 'delivered'],
  out_for_delivery: ['delivered', 'ready_for_delivery'],
  delivered: [],
  cancelled: [],
};

/**
 * Why an order cannot be confirmed yet, or null when it can. A regular order is paid in full first; a
 * custom order needs at least an advance. The delivery charge must be known.
 */
export function confirmationBlock(order: { type: OrderType; deliveryPending: boolean; totalPaise: number; paidPaise: number; refundedPaise: number }): string | null {
  if (order.deliveryPending) return 'Add the delivery charge before confirming this order.';
  const received = order.paidPaise - order.refundedPaise;
  if (order.type === 'custom') return received > 0 || order.totalPaise === 0 ? null : 'Record an advance or the payment before confirming this order.';
  return received >= order.totalPaise ? null : 'Record the full payment before confirming this order.';
}

/** A customer may cancel only before production starts (D15). */
export const CUSTOMER_CANCEL_STATUSES: readonly OrderStatus[] = ['placed', 'confirmed'];
export const FINAL_STATUSES: readonly OrderStatus[] = ['delivered', 'cancelled'];

const optionalText = (max: number) =>
  z.string().trim().max(max, `Use at most ${max} characters.`).nullish().transform((value) => value || null);

/* ---- Customer ---- */

export const quoteRequestSchema = z.object({
  addressId: z.uuid({ error: 'Choose a delivery address.' }),
  couponCode: z.string().trim().max(24).nullish().transform((value) => value || null),
});

export const placeOrderSchema = z.object({
  addressId: z.uuid({ error: 'Choose a delivery address.' }),
  couponCode: z.string().trim().max(24).nullish().transform((value) => value || null),
  quoteToken: z.string().min(10).max(2000),
  note: optionalText(300),
});

export const customerCancelSchema = z.object({ reason: optionalText(300) });

export interface CouponResult {
  code: string;
  valid: boolean;
  message: string | null;
}

export interface CheckoutQuote {
  lines: CartLine[];
  pricing: PriceBreakdown;
  /** True outside the local delivery areas: the order is placed first and the shop adds the charge. */
  deliveryPending: boolean;
  /** What to tell that customer. Null when the delivery charge is already known. */
  deliveryMessage: string | null;
  coupon: CouponResult | null;
  /** True for a customer who signed in with Google and has not added a mobile number (D11). */
  mobileRequired: boolean;
  /** Things to fix before the order can be placed, in plain words. */
  problems: string[];
  canPlace: boolean;
  /** Signed, expires in 15 minutes. Sent back when placing the order. Null when it cannot be placed. */
  quoteToken: string | null;
}

export interface OrderEvent {
  status: OrderStatus;
  at: IsoDateTime;
}

export interface DeliveryDetails {
  method: 'own' | 'courier' | 'pickup';
  carrierName: string | null;
  trackingRef: string | null;
  trackingUrl: string | null;
  expectedOn: string | null; // YYYY-MM-DD
  deliveryNote: string | null;
}

/** An order as its customer sees it. Internal notes and admin reasons never appear. */
export interface OrderDetail extends Order {
  history: OrderEvent[];
  delivery: DeliveryDetails | null;
  /** How to pay the shop directly, while money is due and the total is final. Null when the shop has not written it. */
  paymentInstructions: string | null;
}

export interface OrderSummary {
  id: Uuid;
  ref: string;
  status: OrderStatus;
  totalPaise: number;
  itemCount: number;
  firstItemName: string;
  placedAt: IsoDateTime;
}

/* ---- Admin ---- */

export const adminOrderQuerySchema = z.object({
  q: z.string().trim().max(100).optional().transform((value) => value || undefined),
  status: z.enum(ORDER_STATUSES as [OrderStatus, ...OrderStatus[]]).optional(),
  type: z.enum(['regular', 'custom']).default('regular'),
  paymentStatus: z.enum(['unpaid', 'partially_paid', 'paid', 'partially_refunded', 'refunded']).optional(),
  customer: z.uuid().optional(),
  /** `full` returns each order as the order screen needs it (items, history, notes), in one answer. */
  detail: z.enum(['full']).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  pageSize: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).default(20),
});

export const statusChangeSchema = z.object({
  toStatus: z.enum(ORDER_STATUSES.filter((item) => item !== 'cancelled' && item !== 'placed') as [OrderStatus, ...OrderStatus[]]),
  reason: optionalText(300),
});

export const adminCancelSchema = z.object({
  reason: z.string({ error: 'Write why the order is cancelled.' }).trim().min(3, 'Write why the order is cancelled.').max(300),
});

export const orderNoteSchema = z.object({
  body: z.string({ error: 'Write a note.' }).trim().min(1, 'Write a note.').max(1000, 'Use at most 1000 characters.'),
});

export const deliveryUpdateSchema = z
  .object({
    method: z.enum(['own', 'courier', 'pickup']),
    expectedOn: z.iso.date().nullish().transform((value) => value ?? null),
    carrierName: optionalText(80),
    trackingRef: optionalText(120),
    trackingUrl: z
      .string()
      .trim()
      .max(300)
      .nullish()
      .transform((value) => value || null)
      .refine((value) => value === null || /^https?:\/\//i.test(value), 'Use an address that starts with http:// or https://'),
    deliveryNote: optionalText(300),
    /** A new delivery charge for this order, in paise. It needs a reason. */
    deliveryChargePaise: z.number().int().min(0).max(10_000_000).nullish().transform((value) => value ?? null),
    reason: optionalText(300),
  })
  .superRefine((value, context) => {
    if (value.deliveryChargePaise !== null && !value.reason) {
      context.addIssue({ code: 'custom', path: ['reason'], message: 'Write why the delivery charge changes.' });
    }
  });

export interface OrderCustomer {
  id: Uuid;
  name: string;
  email: string;
  phoneE164: string | null;
}

export interface StatusChange {
  id: Uuid;
  at: IsoDateTime;
  from: OrderStatus | null;
  to: OrderStatus;
  note: string | null;
  by: 'admin' | 'customer' | 'system';
}

export interface InternalNote {
  id: Uuid;
  at: IsoDateTime;
  body: string;
}

export interface AdminOrder extends Order {
  customer: OrderCustomer;
  history: StatusChange[];
  notes: InternalNote[];
  delivery: DeliveryDetails & { trackingNote?: string | null };
  /** True when every item comes from stock, so the making steps are skipped. */
  allReadyMade: boolean;
  customerNote: string | null;
  /** The offers used, for the order screen. */
  appliedPromotions: AppliedPromotion[];
  couponCode: string | null;
  deliveryRule: string;
}

export interface AdminOrderListItem {
  id: Uuid;
  ref: string;
  type: OrderType;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customerName: string;
  totalPaise: number;
  itemCount: number;
  placedAt: IsoDateTime;
}

export type { Address };
