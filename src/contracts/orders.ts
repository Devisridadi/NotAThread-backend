/** Checkout, orders (paid before they are confirmed), tracking, and the admin's order management. */
import { z } from 'zod';
import { addressSchema, emailSchema, mobileSchema } from './identity/schemas';
import { PAYMENT_METHODS } from './payments';
import type { Address, AppliedPromotion, IsoDateTime, Order, PriceBreakdown, Uuid } from './entities';
import type { CartLine } from './cart';
import type { OrderStatus, OrderType, PaymentMethod, PaymentStatus } from './enums';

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

/* ---- Orders the admin adds for a sale made outside the website ---- */

export const DIRECT_SOURCES = ['whatsapp', 'instagram', 'phone', 'in_person'] as const;
export type DirectSource = (typeof DIRECT_SOURCES)[number];
export type OrderSource = 'website' | DirectSource;
export const MANUAL_ORDER_MAX_LINES = 30;

const paise = z.number({ error: 'Enter the price in rupees.' }).int('Enter the price in rupees.').min(0, 'Enter the price in rupees.').max(10_000_000, 'That amount is too large.');
const quantity = z.number({ error: 'Enter the quantity.' }).int('Enter a whole number.').min(1, 'Enter at least 1.').max(100, 'Use at most 100.');

/** A piece from the catalogue, or something typed in (a one-off piece). The price is what was agreed. */
const manualLine = z.union([
  z.object({ variantId: z.uuid({ error: 'Choose the product.' }), quantity, unitPricePaise: paise }),
  z.object({
    name: z.string({ error: 'Write what was sold.' }).trim().min(1, 'Write what was sold.').max(120, 'Use at most 120 characters.'),
    quantity,
    unitPricePaise: paise,
  }),
]);

const optionalEmail = z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : (value ?? undefined)), emailSchema.optional());

export const manualOrderSchema = z.object({
  source: z.enum(DIRECT_SOURCES, { error: 'Choose where the order came from.' }),
  /** Someone already in the shop's customers, or a new person. An email is optional for both. */
  customer: z.union([
    z.object({ id: z.uuid({ error: 'Choose the customer.' }), email: optionalEmail }),
    z.object({
      name: z.string({ error: 'Enter the customer name.' }).trim().min(1, 'Enter the customer name.').max(100, 'Use at most 100 characters.'),
      mobile: mobileSchema,
      email: optionalEmail,
    }),
  ]),
  address: addressSchema,
  items: z.array(manualLine).min(1, 'Add at least one item.').max(MANUAL_ORDER_MAX_LINES, `Use at most ${MANUAL_ORDER_MAX_LINES} lines.`),
  /** Null when the delivery charge is not known yet. */
  deliveryChargePaise: paise.nullable().default(null),
  /** Money already received. Null when nothing has been paid. */
  payment: z
    .object({
      amountPaise: paise.refine((value) => value > 0, 'Enter the amount received.'),
      method: z.enum(PAYMENT_METHODS as [PaymentMethod, ...PaymentMethod[]], { error: 'Choose how it was paid.' }),
      reference: optionalText(120),
    })
    .nullable()
    .default(null),
  /** An internal note; the customer never sees it. */
  note: optionalText(1000),
  /** Email the order to the customer, when they have an email address. */
  emailCustomer: z.boolean().default(true),
});
export type ManualOrderRequest = z.input<typeof manualOrderSchema>;

export interface OrderCustomer {
  id: Uuid;
  name: string;
  email: string | null;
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
  /** Where the sale was made. */
  source: OrderSource;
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
  source: OrderSource;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  customerName: string;
  totalPaise: number;
  itemCount: number;
  placedAt: IsoDateTime;
}

export type { Address };
