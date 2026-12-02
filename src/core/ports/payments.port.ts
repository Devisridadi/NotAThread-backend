import type { Tx } from '../db/database';

export interface Statement {
  payments: { receivedAt: Date; kind: string; method: string; amountPaise: number }[];
  /** Money paid back. */
  refunds: { processedAt: Date; amountPaise: number }[];
}

export interface PaymentsPort {
  /** The entries that count, for a receipt. */
  statement(orderId: string): Promise<Statement>;
  /**
   * After an order is cancelled: when money was received and not refunded, a pending refund is opened
   * for it (2.7). Returns the amount, or 0.
   */
  openRefundForCancellation(tx: Tx, input: { orderId: string; actorUserId: string; actorRole: 'customer' | 'admin' }): Promise<number>;
}
