export interface OrdersPort {
  /** Orders a customer has placed and not cancelled. */
  countOrders(userId: string): Promise<number>;
  /** Pieces inside orders that are placed but not yet delivered, by variant. */
  openQuantities(variantIds: string[]): Promise<Map<string, number>>;
  /** Open orders by product. */
  openOrderCounts(productIds: string[]): Promise<Map<string, number>>;
}
