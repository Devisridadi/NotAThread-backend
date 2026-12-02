import type { Tx } from '../db/database';

export interface StockLevel {
  quantity: number;
  lowStockThreshold: number;
}

/** Thrown inside a transaction when a piece is not there in the quantity asked for. */
export class StockShortage extends Error {
  constructor(
    readonly variantId: string,
    readonly available: number,
  ) {
    super(`Only ${available} left.`);
    this.name = 'StockShortage';
  }
}

export interface StockLine {
  variantId: string;
  quantity: number;
  orderItemId: string;
}

export interface InventoryPort {
  /** Pieces and materials that are low or gone, in words, for the daily alert. */
  lowStock(): Promise<string[]>;
  /** Stock on hand for each variant that keeps stock. Variants without a stock record are absent. */
  levels(variantIds: string[]): Promise<Map<string, StockLevel>>;
  /** Starts the stock record of a new variant, with opening stock recorded as a movement. */
  open(tx: Tx, input: { variantId: string; quantity: number; lowStockThreshold: number; actorUserId: string }): Promise<void>;
  /**
   * Takes pieces off for an order, so that stock never goes below zero however many orders arrive at
   * once (D6). Throws `StockShortage` for the first line that cannot be met; the caller's transaction
   * then rolls everything back.
   */
  take(tx: Tx, lines: StockLine[], actorUserId: string): Promise<void>;
  /** Puts an order's pieces back. Doing it twice for the same line changes nothing. */
  restore(tx: Tx, lines: StockLine[], actorUserId: string | null): Promise<void>;
}
