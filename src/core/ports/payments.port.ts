import type { PaymentMethod } from '@nat/contracts/enums';
import type { RequestContext } from '../audit/audit';
import type { Tx } from '../db/database';

export interface Statement {
  payments: { receivedAt: Date; kind: string; method: string; amountPaise: number }[];
  /** Money paid back. */
  refunds: { processedAt: Date; amountPaise: number }[];
}

export interface PaymentsPort {
  /**
   * Money already received for an order the admin is adding, recorded in the same transaction. No separate
   * payment email is sent. Refuses an amount above the order's total.
   */
  recordForNewOrder(
    tx: Tx,
    input: { orderId: string; amountPaise: number; method: PaymentMethod; reference: string | null; actorUserId: string; context: RequestContext },
  ): Promise<void>;
  /** The entries that count, for a receipt. */
  statement(orderId: string): Promise<Statement>;
  /**
   * After an order is cancelled: when money was received and not refunded, a pending refund is opened
   * for it (2.7). Returns the amount, or 0.
   */
  openRefundForCancellation(tx: Tx, input: { orderId: string; actorUserId: string; actorRole: 'customer' | 'admin' }): Promise<number>;
}
