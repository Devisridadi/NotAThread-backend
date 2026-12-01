import type { Tx } from '../db/database';

export interface CartRow {
  lineId: string;
  productId: string;
  variantId: string;
  quantity: number;
  customisation: Record<string, string> | null;
}

export interface CartPort {
  /** The customer's saved cart lines, from the server (never from the browser). */
  items(userId: string, tx?: Tx): Promise<CartRow[]>;
  /** Empties the cart once an order is placed. */
  clear(tx: Tx, userId: string): Promise<void>;
}
