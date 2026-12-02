/** The money record of an order: payments, voids and refunds. Status and balance are worked out from these (PRD 5.14). */
import { z } from 'zod';
import type { IsoDateTime, Paise, Payment, Uuid } from './entities';
import type { PaymentKind, PaymentMethod, PaymentStatus, RefundStatus } from './enums';

/** The kinds that can be recorded now. `cod_collection` remains only on old records: there is no Cash on Delivery. */
export const PAYMENT_KINDS: readonly PaymentKind[] = ['advance', 'balance', 'offline'];
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'upi_offline', 'bank_transfer', 'other'];

export const REFUND_TRANSITIONS: Record<RefundStatus, RefundStatus[]> = {
  pending: ['approved', 'processed', 'rejected'],
  approved: ['processed', 'rejected'],
  processed: [],
  rejected: [],
};

/** Paid, refunded and the status that follows from them. Cancelled orders owe nothing. */
export function paymentStatusOf(totalPaise: number, paidPaise: number, refundedPaise: number): PaymentStatus {
  if (refundedPaise > 0) return refundedPaise >= paidPaise ? 'refunded' : 'partially_refunded';
  if (paidPaise <= 0) return totalPaise === 0 ? 'paid' : 'unpaid';
  return paidPaise >= totalPaise ? 'paid' : 'partially_paid';
}

const amount = z
  .number({ error: 'Enter the amount in rupees.' })
  .int('Enter the amount in rupees.')
  .min(1, 'Enter the amount in rupees.')
  .max(100_000_000, 'That amount is too large.');

const reference = z.string().trim().max(120, 'Use at most 120 characters.').nullish().transform((value) => value || null);

const reason = z
  .string({ error: 'Write a reason of at least 5 characters.' })
  .trim()
  .min(5, 'Write a reason of at least 5 characters.')
  .max(300, 'Use at most 300 characters.');

export const recordPaymentSchema = z.object({
  /** The order's id or number. */
  orderId: z.string({ error: 'Choose the order.' }).trim().min(1).max(60),
  kind: z.enum(PAYMENT_KINDS as [PaymentKind, ...PaymentKind[]], { error: 'Choose the type of payment.' }),
  method: z.enum(PAYMENT_METHODS as [PaymentMethod, ...PaymentMethod[]], { error: 'Choose how it was paid.' }),
  amountPaise: amount,
  reference,
  receivedAt: z.iso.datetime({ error: 'Choose when it was received.', offset: true }),
});

export const voidPaymentSchema = z.object({ reason });

export const recordRefundSchema = z.object({
  orderId: z.string({ error: 'Choose the order.' }).trim().min(1).max(60),
  paymentId: z.uuid().nullish().transform((value) => value ?? null),
  amountPaise: amount,
  status: z.enum(['pending', 'approved', 'processed']).default('pending'),
  reason,
  reference,
});

export const refundStatusSchema = z.object({
  status: z.enum(['approved', 'processed', 'rejected']),
  reason,
  reference,
});

export interface PaymentRecord extends Payment {
  recordedAt: IsoDateTime;
  voidedAt: IsoDateTime | null;
  voidReason: string | null;
}

export interface RefundRecord {
  id: Uuid;
  orderId: Uuid;
  paymentId: Uuid | null;
  amountPaise: Paise;
  status: RefundStatus;
  reason: string;
  reference: string | null;
  createdAt: IsoDateTime;
  processedAt: IsoDateTime | null;
}

export interface PaymentLedger {
  orderId: Uuid;
  orderRef: string;
  totalPaise: Paise;
  paidPaise: Paise;
  refundedPaise: Paise;
  balancePaise: Paise;
  /** Money received that is not already refunded or waiting to be. */
  refundablePaise: Paise;
  paymentStatus: PaymentStatus;
  /** False for a cancelled order, which takes no new payments. */
  canRecordPayment: boolean;
  payments: PaymentRecord[];
  refunds: RefundRecord[];
}
