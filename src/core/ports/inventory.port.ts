import type { Tx } from '../db/database';

export interface StockLevel {
  quantity: number;
  lowStockThreshold: number;
}

export interface InventoryPort {
  /** Stock on hand for each variant that keeps stock. Variants without a stock record are absent. */
  levels(variantIds: string[]): Promise<Map<string, StockLevel>>;
  /** Starts the stock record of a new variant, with opening stock recorded as a movement. */
  open(tx: Tx, input: { variantId: string; quantity: number; lowStockThreshold: number; actorUserId: string }): Promise<void>;
}
