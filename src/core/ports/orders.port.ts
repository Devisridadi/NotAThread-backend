import type { Tx } from '../db/database';

export interface OrdersPort {
  /** Orders a customer has placed and not cancelled. Inside a transaction, pass it, so no second connection is used. */
  countOrders(userId: string, tx?: Tx): Promise<number>;
  /** Pieces inside orders that are placed but not yet delivered, by variant. */
  openQuantities(variantIds: string[]): Promise<Map<string, number>>;
  /** Open orders by product. */
  openOrderCounts(productIds: string[]): Promise<Map<string, number>>;
}
