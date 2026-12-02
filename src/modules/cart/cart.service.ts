import { createHash } from 'node:crypto';
import { MAX_LINE_QUANTITY, type CartView, type MergeResult, type WishlistView } from '@nat/contracts/cart';
import type { Database } from '../../core/db/database';
import { AppError, conflict, invalid, notFound } from '../../core/errors/app-error';
import type { CartPort, CartRow } from '../../core/ports/cart.port';
import type { CatalogPort, PurchasableVariant } from '../../core/ports/catalog.port';
import { lineOf } from '../../core/cart-line';
import * as repository from './cart.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CartDeps {
  database: Database;
  catalog: CatalogPort;
}

const hashOf = (customisation: Record<string, string> | null) =>
  customisation
    ? createHash('sha256').update(JSON.stringify(Object.entries(customisation).sort(([a], [b]) => a.localeCompare(b)))).digest('hex').slice(0, 32)
    : '';

/** Checks the answers against the product's questions. Unknown questions and bad choices are refused. */
function checkCustomisation(variant: PurchasableVariant, answers: Record<string, string> | null): Record<string, string> | null {
  const fields = variant.customisationFields;
  const given = answers ?? {};
  const problems: { field: string; issue: string }[] = [];
  for (const key of Object.keys(given)) {
    if (!fields.some((field) => field.key === key)) problems.push({ field: `customisation.${key}`, issue: 'unknown' });
  }
  const kept: Record<string, string> = {};
  for (const field of fields) {
    const value = (given[field.key] ?? '').trim();
    if (!value) {
      if (field.required) problems.push({ field: `customisation.${field.key}`, issue: 'required' });
      continue;
    }
    if (field.type === 'select' && !field.options?.includes(value)) problems.push({ field: `customisation.${field.key}`, issue: 'not_an_option' });
    kept[field.key] = value;
  }
  if (problems.length > 0) throw invalid('Check the details you chose for this piece.', problems);
  return Object.keys(kept).length > 0 ? kept : null;
}

const outOfStock = (variant: PurchasableVariant) =>
  new AppError(
    409,
    'OUT_OF_STOCK',
    variant.availableQuantity ? `Only ${variant.availableQuantity} left of ${variant.name}.` : `${variant.name} is sold out.`,
    [{ field: 'quantity', issue: `max_available_${variant.availableQuantity ?? 0}` }],
  );

export type CartService = ReturnType<typeof createCartService>;

export function createCartService({ database, catalog }: CartDeps) {
  async function rows(userId: string, db = database.db): Promise<CartRow[]> {
    const cartId = await repository.findCartId(db, userId);
    if (!cartId) return [];
    return (await repository.itemsOf(db, cartId)).map((item) => ({
      lineId: item.id,
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
      customisation: (item.customisation as Record<string, string> | null) ?? null,
    }));
  }

  async function viewOf(items: CartRow[]): Promise<CartView> {
    const variants = await catalog.variants(items.map((item) => item.variantId));
    const lines = items.flatMap((item) => {
      const line = lineOf(item, variants.find((variant) => variant.variantId === item.variantId));
      return line ? [line] : [];
    });
    return {
      lines,
      itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
      subtotalPaise: lines.reduce((sum, line) => sum + line.lineTotalPaise, 0),
      hasIssues: lines.some((line) => line.issue !== null),
    };
  }

  async function add(userId: string, input: { variantId: string; quantity: number; customisation: Record<string, string> | null }) {
    const [variant] = await catalog.variants([input.variantId]);
    if (!variant?.orderable) throw conflict('This piece is not available right now.');
    const customisation = checkCustomisation(variant, input.customisation);
    const hash = hashOf(customisation);
    await database.withTx(async (tx) => {
      const cartId = await repository.ensureCart(tx.db, userId);
      const existing = await repository.findLine(tx.db, cartId, variant.variantId, hash);
      const wanted = (existing?.quantity ?? 0) + input.quantity;
      // Pieces of the same variant in other lines count too.
      const elsewhere = (await repository.itemsOf(tx.db, cartId))
        .filter((item) => item.variantId === variant.variantId && item.id !== existing?.id)
        .reduce((sum, item) => sum + item.quantity, 0);
      if (variant.availableQuantity !== null && wanted + elsewhere > variant.availableQuantity) throw outOfStock(variant);
      if (wanted > MAX_LINE_QUANTITY) throw conflict(`You can order up to ${MAX_LINE_QUANTITY} of one piece.`);
      await repository.addLine(
        tx.db,
        { cartId, productId: variant.productId, variantId: variant.variantId, quantity: input.quantity, customisation, customisationHash: hash },
        MAX_LINE_QUANTITY,
      );
    });
  }

  return {
    port: {
      items: (userId, tx) => rows(userId, tx?.db ?? database.db),
      async clear(tx, userId, lineIds) {
        const cartId = await repository.findCartId(tx.db, userId);
        if (cartId) await repository.removeItems(tx.db, cartId, lineIds);
      },
    } satisfies CartPort,

    async view(userId: string): Promise<CartView> {
      return viewOf(await rows(userId));
    },

    async add(userId: string, input: { variantId: string; quantity: number; customisation: Record<string, string> | null }): Promise<CartView> {
      await add(userId, input);
      return viewOf(await rows(userId));
    },

    async setQuantity(userId: string, lineId: string, quantity: number): Promise<CartView> {
      if (!UUID.test(lineId)) throw notFound('That line was not found.');
      await database.withTx(async (tx) => {
        const cartId = await repository.findCartId(tx.db, userId);
        const item = cartId ? await repository.findItem(tx.db, cartId, lineId) : null;
        if (!cartId || !item) throw notFound('That line was not found.');
        const [variant] = await catalog.variants([item.variantId]);
        if (!variant?.orderable) throw conflict('This piece is not available right now.');
        const elsewhere = (await repository.itemsOf(tx.db, cartId))
          .filter((other) => other.variantId === item.variantId && other.id !== item.id)
          .reduce((sum, other) => sum + other.quantity, 0);
        if (variant.availableQuantity !== null && quantity + elsewhere > variant.availableQuantity) throw outOfStock(variant);
        await repository.setQuantity(tx.db, item.id, quantity);
      });
      return viewOf(await rows(userId));
    },

    async remove(userId: string, lineId: string): Promise<CartView> {
      if (!UUID.test(lineId)) throw notFound('That line was not found.');
      await database.withTx(async (tx) => {
        const cartId = await repository.findCartId(tx.db, userId);
        const item = cartId ? await repository.findItem(tx.db, cartId, lineId) : null;
        if (!item) throw notFound('That line was not found.');
        await repository.removeItem(tx.db, item.id);
      });
      return viewOf(await rows(userId));
    },

    /** The visitor's cart, joined to the account's at sign-in. A line that cannot be added is reported, not fatal. */
    async merge(userId: string, items: { variantId: string; quantity: number; customisation: Record<string, string> | null }[]): Promise<MergeResult> {
      const skipped: MergeResult['skipped'] = [];
      for (const item of items) {
        try {
          const [variant] = await catalog.variants([item.variantId]);
          // A piece with little stock is added only up to what is left after what the cart already holds.
          const held = (await rows(userId)).filter((row) => row.variantId === item.variantId).reduce((sum, row) => sum + row.quantity, 0);
          const room = variant?.availableQuantity != null ? Math.max(variant.availableQuantity - held, 0) : item.quantity;
          const quantity = Math.min(item.quantity, room);
          if (variant && quantity < 1) {
            skipped.push({ variantId: item.variantId, reason: held > 0 ? `You already have all ${variant.name} that is left in your cart.` : `${variant.name} is sold out.` });
            continue;
          }
          await add(userId, { ...item, quantity });
          if (quantity < item.quantity) skipped.push({ variantId: item.variantId, reason: `Only ${quantity} of ${variant!.name} could be added.` });
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          skipped.push({ variantId: item.variantId, reason: error.message });
        }
      }
      return { cart: await viewOf(await rows(userId)), skipped };
    },

    /* Wishlist */

    async wishlist(userId: string): Promise<WishlistView> {
      const ids = await repository.wishlistIds(database.db, userId);
      const items = await catalog.products(ids);
      // Saved pieces that were unpublished are left out, but stay saved.
      return { productIds: items.map((item) => item.id), items: ids.flatMap((id) => items.filter((item) => item.id === id)) };
    },

    async wish(userId: string, productId: string): Promise<WishlistView> {
      if (!UUID.test(productId) || (await catalog.products([productId])).length === 0) throw notFound('That piece was not found.');
      await repository.addWish(database.db, userId, productId);
      return this.wishlist(userId);
    },

    async unwish(userId: string, productId: string): Promise<WishlistView> {
      if (UUID.test(productId)) await repository.removeWish(database.db, userId, productId);
      return this.wishlist(userId);
    },
  };
}
