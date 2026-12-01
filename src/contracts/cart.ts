/** The server cart and wishlist. Prices are always the catalogue's current prices. */
import { z } from 'zod';
import type { FileRef, Product, Uuid } from './entities';
import type { FulfilmentType } from './enums';

export const MAX_LINE_QUANTITY = 99;
export const MAX_MERGE_LINES = 50;

/** Answers to a product's questions, such as the names to stitch. */
const customisationSchema = z
  .record(z.string().max(40), z.string().trim().max(300, 'Use at most 300 characters.'))
  .refine((value) => Object.keys(value).length <= 12, 'Too many answers.')
  .nullish()
  .transform((value) => (value && Object.keys(value).length > 0 ? value : null));

const quantity = z
  .number({ error: 'Choose how many.' })
  .int('Choose a whole number.')
  .min(1, 'Choose at least one.')
  .max(MAX_LINE_QUANTITY, `You can order up to ${MAX_LINE_QUANTITY} of one piece.`);

/** Sets the quantity of a choice, adding it when it is not in the cart yet. */
export const cartSetSchema = z.object({ variantId: z.uuid(), quantity, customisation: customisationSchema });
export const cartQuantitySchema = z.object({ quantity });
export const cartMergeSchema = z.object({
  items: z.array(z.object({ variantId: z.uuid(), quantity, customisation: customisationSchema })).max(MAX_MERGE_LINES),
});

export type CartIssue = 'unavailable' | 'out_of_stock' | 'not_enough_stock';

export interface CartLine {
  id: Uuid;
  productId: Uuid;
  variantId: Uuid;
  slug: string;
  name: string;
  /** For example "60 × 40 cm, Plum". */
  variantLabel: string | null;
  image: FileRef | null;
  fulfilmentType: FulfilmentType;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
  customisation: Record<string, string> | null;
  /** How many can be bought now (ready-made pieces only). */
  availableQuantity: number | null;
  issue: CartIssue | null;
  message: string | null;
}

export interface CartView {
  lines: CartLine[];
  itemCount: number;
  subtotalPaise: number;
  /** True when a line cannot be bought as it is. */
  hasIssues: boolean;
}

export interface MergeResult {
  cart: CartView;
  /** Lines that could not be added, so the page can say so. */
  skipped: { variantId: Uuid; reason: string }[];
}

export interface WishlistView {
  productIds: Uuid[];
  items: Product[];
}
