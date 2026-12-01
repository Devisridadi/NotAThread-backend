/** Stock levels and manual changes (D6, D14). Materials come later. */
import { z } from 'zod';
import type { IsoDateTime, Uuid } from './entities';

export interface StockRow {
  variantId: Uuid;
  sku: string;
  productName: string;
  variantLabel: string;
  /** Pieces left to sell. Orders take their pieces off when they are placed (D6). */
  onHand: number;
  /** Pieces inside orders that are placed but not yet delivered. Already taken off `onHand`. */
  inOpenOrders: number;
  lowAt: number;
}

export type StockMoveKind = 'received' | 'correction' | 'damaged' | 'order' | 'cancelled_order';

export interface StockMove {
  id: Uuid;
  at: IsoDateTime;
  sku: string;
  change: number;
  kind: StockMoveKind;
  reason: string;
}

export interface MadeToOrderRow {
  productId: Uuid;
  productName: string;
  accepting: boolean;
  leadTimeDays: number;
  openOrders: number;
}

export interface StockOverview {
  rows: StockRow[];
  moves: StockMove[];
  madeToOrder: MadeToOrderRow[];
}

export const stockAdjustSchema = z.object({
  kind: z.enum(['received', 'correction', 'damaged']),
  /** Plus adds pieces, minus takes them away. Never zero. */
  change: z
    .number({ error: 'Enter a whole number, such as 5 or -2.' })
    .int('Enter a whole number, such as 5 or -2.')
    .refine((value) => value !== 0, 'Enter a whole number, such as 5 or -2.')
    .refine((value) => Math.abs(value) <= 100_000, 'That is too many.'),
  reason: z.string({ error: 'Write a reason of at least 5 characters.' }).trim().min(5, 'Write a reason of at least 5 characters.').max(300),
});

export const acceptingSchema = z.object({ accepting: z.boolean() });
