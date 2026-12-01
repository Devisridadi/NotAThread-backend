/** The only place that touches the stock tables. */
import { inArray } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { inventoryItems, stockMovements } from '../../core/db/schema/inventory.schema';

export const findLevels = (db: Db, variantIds: string[]) =>
  variantIds.length === 0
    ? Promise.resolve([])
    : db.select().from(inventoryItems).where(inArray(inventoryItems.variantId, variantIds));

export async function insertItem(db: Db, values: typeof inventoryItems.$inferInsert): Promise<void> {
  await db.insert(inventoryItems).values(values);
}

export async function insertMovement(db: Db, values: typeof stockMovements.$inferInsert): Promise<void> {
  await db.insert(stockMovements).values(values);
}
