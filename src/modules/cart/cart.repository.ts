/** The only place that touches the cart and wishlist tables. No business rules here. */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { cartItems, carts, wishlistItems } from '../../core/db/schema/cart.schema';

export type CartItemRow = typeof cartItems.$inferSelect;

export async function ensureCart(db: Db, userId: string): Promise<string> {
  const [row] = await db
    .insert(carts)
    .values({ userId })
    .onConflictDoUpdate({ target: carts.userId, set: { updatedAt: new Date() } })
    .returning({ id: carts.id });
  return row!.id;
}

export const findCartId = async (db: Db, userId: string) =>
  (await db.select({ id: carts.id }).from(carts).where(eq(carts.userId, userId)))[0]?.id ?? null;

export const itemsOf = (db: Db, cartId: string): Promise<CartItemRow[]> =>
  db.select().from(cartItems).where(eq(cartItems.cartId, cartId)).orderBy(asc(cartItems.createdAt), asc(cartItems.id));

export const findItem = async (db: Db, cartId: string, id: string) =>
  (await db.select().from(cartItems).where(and(eq(cartItems.cartId, cartId), eq(cartItems.id, id))))[0] ?? null;

export const findLine = async (db: Db, cartId: string, variantId: string, hash: string) =>
  (
    await db
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.variantId, variantId), eq(cartItems.customisationHash, hash)))
  )[0] ?? null;

/** Adds a line, or more of the same line. The result never passes `cap`. */
export async function addLine(
  db: Db,
  values: { cartId: string; productId: string; variantId: string; quantity: number; customisation: object | null; customisationHash: string },
  cap: number,
): Promise<CartItemRow> {
  const [row] = await db
    .insert(cartItems)
    .values({ ...values, quantity: Math.min(values.quantity, cap) })
    .onConflictDoUpdate({
      target: [cartItems.cartId, cartItems.variantId, cartItems.customisationHash],
      set: { quantity: sql`least(${cap}, ${cartItems.quantity} + ${values.quantity})`, updatedAt: new Date() },
    })
    .returning();
  return row!;
}

export async function setQuantity(db: Db, id: string, quantity: number) {
  await db.update(cartItems).set({ quantity, updatedAt: new Date() }).where(eq(cartItems.id, id));
}

export async function removeItem(db: Db, id: string) {
  await db.delete(cartItems).where(eq(cartItems.id, id));
}

export async function removeItems(db: Db, cartId: string, ids: string[]) {
  if (ids.length > 0) await db.delete(cartItems).where(and(eq(cartItems.cartId, cartId), inArray(cartItems.id, ids)));
}

/* Wishlist */

export const wishlistIds = async (db: Db, userId: string) =>
  (await db.select({ productId: wishlistItems.productId }).from(wishlistItems).where(eq(wishlistItems.userId, userId)).orderBy(asc(wishlistItems.createdAt))).map(
    (row) => row.productId,
  );

export async function addWish(db: Db, userId: string, productId: string) {
  await db.insert(wishlistItems).values({ userId, productId }).onConflictDoNothing();
}

export async function removeWish(db: Db, userId: string, productId: string) {
  await db.delete(wishlistItems).where(and(eq(wishlistItems.userId, userId), eq(wishlistItems.productId, productId)));
}
