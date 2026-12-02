/** Stock levels, manual changes and the materials register (D6, D14). */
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
  /** The order that took or returned the pieces. */
  orderRef: string | null;
  productName: string;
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

/* ---- Materials (PRD 5.11) ---- */

export const MATERIAL_CATEGORIES = ['yarn', 'backing', 'frame', 'adhesive', 'packaging', 'other'] as const;
export const MATERIAL_UNITS = ['kg', 'm', 'sq m', 'piece', 'litre'] as const;
export const MATERIAL_MOVE_KINDS = ['purchase', 'usage', 'wastage', 'correction'] as const;

export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];
export type MaterialUnit = (typeof MATERIAL_UNITS)[number];
export type MaterialMoveKind = (typeof MATERIAL_MOVE_KINDS)[number];

const quantity = z
  .number({ error: 'Enter a quantity, such as 0.5.' })
  .refine((value) => Math.abs(value) <= 1_000_000, 'That is too much.')
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, 'Use at most three decimals.');

const supplier = z.string().trim().max(120).nullish().transform((value) => value || null);

export const materialSchema = z.object({
  name: z.string({ error: 'Enter a name.' }).trim().min(1, 'Enter a name.').max(100),
  category: z.enum(MATERIAL_CATEGORIES),
  unit: z.enum(MATERIAL_UNITS),
  reorderAt: quantity.refine((value) => value >= 0, 'Reorder level must be 0 or more.'),
  costPerUnitPaise: z.number({ error: 'Enter the cost per unit.' }).int().min(0).max(10_000_000),
  supplier,
});

export const materialUpdateSchema = materialSchema.extend({ isActive: z.boolean().default(true) });

export const materialMoveSchema = z
  .object({
    kind: z.enum(MATERIAL_MOVE_KINDS),
    /** How much. A correction may be negative; the others are counted as bought or used up. */
    quantity: quantity.refine((value) => value !== 0, 'Enter a quantity above 0, such as 0.5.'),
    costPaise: z.number().int().min(0).max(100_000_000).nullish().transform((value) => value ?? null),
    orderRef: z.string().trim().max(40).nullish().transform((value) => value || null),
    note: z.string().trim().max(300).nullish().transform((value) => value || null),
  })
  .superRefine((value, context) => {
    if (value.kind !== 'correction' && value.quantity < 0) context.addIssue({ code: 'custom', path: ['quantity'], message: 'Enter a quantity above 0, such as 0.5.' });
    if (value.kind === 'purchase' && value.costPaise === null) context.addIssue({ code: 'custom', path: ['costPaise'], message: 'Enter what the purchase cost.' });
    if ((value.kind === 'correction' || value.kind === 'wastage') && (value.note?.length ?? 0) < 5) {
      context.addIssue({ code: 'custom', path: ['note'], message: 'Write a reason of at least 5 characters.' });
    }
  });

export interface Material {
  id: Uuid;
  name: string;
  category: MaterialCategory;
  unit: MaterialUnit;
  onHand: number;
  reorderAt: number;
  costPerUnitPaise: number;
  supplier: string | null;
  isActive: boolean;
}

export interface MaterialMove {
  id: Uuid;
  at: IsoDateTime;
  materialId: Uuid;
  /** Plus came in, minus went out. */
  change: number;
  kind: MaterialMoveKind;
  note: string | null;
  costPaise: number | null;
  orderRef: string | null;
}

export interface MaterialRegisterView {
  materials: Material[];
  /** The latest changes, newest first. */
  moves: MaterialMove[];
}
