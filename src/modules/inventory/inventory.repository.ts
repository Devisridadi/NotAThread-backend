/** The only place that touches the stock tables. No business rules here. */
import { count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { inventoryItems, stockMovements } from '../../core/db/schema/inventory.schema';

export type MovementRow = typeof stockMovements.$inferSelect;

export const findLevels = (db: Db, variantIds: string[]) =>
  variantIds.length === 0
    ? Promise.resolve([])
    : db.select().from(inventoryItems).where(inArray(inventoryItems.variantId, variantIds));

export const listItems = (db: Db) => db.select().from(inventoryItems);

export async function insertItem(db: Db, values: typeof inventoryItems.$inferInsert): Promise<void> {
  await db.insert(inventoryItems).values(values);
}

export async function insertMovement(db: Db, values: typeof stockMovements.$inferInsert): Promise<void> {
  await db.insert(stockMovements).values(values);
}

/** Takes `quantity` off only if that many are there. Returns the new level, or null when they are not. */
export async function takeIfEnough(db: Db, variantId: string, quantity: number): Promise<number | null> {
  const rows = await db
    .update(inventoryItems)
    .set({ quantityOnHand: sql`${inventoryItems.quantityOnHand} - ${quantity}`, updatedAt: new Date() })
    .where(sql`${inventoryItems.variantId} = ${variantId} and ${inventoryItems.quantityOnHand} >= ${quantity}`)
    .returning({ quantity: inventoryItems.quantityOnHand });
  return rows[0]?.quantity ?? null;
}

export async function addStock(db: Db, variantId: string, delta: number): Promise<number | null> {
  const rows = await db
    .update(inventoryItems)
    .set({ quantityOnHand: sql`${inventoryItems.quantityOnHand} + ${delta}`, updatedAt: new Date() })
    .where(sql`${inventoryItems.variantId} = ${variantId} and ${inventoryItems.quantityOnHand} + ${delta} >= 0`)
    .returning({ quantity: inventoryItems.quantityOnHand });
  return rows[0]?.quantity ?? null;
}

export async function quantityOf(db: Db, variantId: string): Promise<number> {
  const [row] = await db.select({ quantity: inventoryItems.quantityOnHand }).from(inventoryItems).where(eq(inventoryItems.variantId, variantId));
  return row?.quantity ?? 0;
}

/** Records a movement for an order line once; returns false when it was already there. */
export async function insertOrderMovement(db: Db, values: typeof stockMovements.$inferInsert): Promise<boolean> {
  const rows = await db.insert(stockMovements).values(values).onConflictDoNothing().returning({ id: stockMovements.id });
  return rows.length > 0;
}

export const recentMovements = (db: Db, limit: number) =>
  db.select().from(stockMovements).orderBy(desc(stockMovements.createdAt)).limit(limit);

export async function pageMovements(db: Db, variantId: string | undefined, page: number, pageSize: number) {
  const where = variantId ? eq(stockMovements.variantId, variantId) : undefined;
  const rows = await db.select().from(stockMovements).where(where).orderBy(desc(stockMovements.createdAt), desc(stockMovements.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(stockMovements).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export async function lockItem(db: Db, variantId: string) {
  const [row] = await db.select().from(inventoryItems).where(eq(inventoryItems.variantId, variantId)).for('update');
  return row ?? null;
}

/** True when stock was taken off for this order line. */
export async function wasTaken(db: Db, orderItemId: string): Promise<boolean> {
  const rows = await db
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(sql`${stockMovements.orderItemId} = ${orderItemId} and ${stockMovements.reason} = 'order_placed'`);
  return rows.length > 0;
}
