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
  /** Removes the lines that became an order. A line added meanwhile stays. */
  clear(tx: Tx, userId: string, lineIds: string[]): Promise<void>;
}
