/** The only place that touches the material tables. No business rules here. */
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { materials, materialUsages } from '../../core/db/schema/inventory.schema';

export type MaterialRow = typeof materials.$inferSelect;
export type MaterialMoveRow = typeof materialUsages.$inferSelect;

export const listMaterials = (db: Db) => db.select().from(materials).orderBy(asc(materials.name));
export const recentMoves = (db: Db, limit: number) => db.select().from(materialUsages).orderBy(desc(materialUsages.createdAt), desc(materialUsages.id)).limit(limit);

export async function lockMaterial(db: Db, id: string) {
  const [row] = await db.select().from(materials).where(eq(materials.id, id)).for('update');
  return row ?? null;
}
export async function insertMaterial(db: Db, values: typeof materials.$inferInsert) {
  const [row] = await db.insert(materials).values(values).returning();
  return row!;
}
export async function updateMaterial(db: Db, id: string, values: Partial<typeof materials.$inferInsert>) {
  const [row] = await db.update(materials).set(values).where(eq(materials.id, id)).returning();
  return row!;
}
/** Changes the amount in store only if it stays at zero or more; null when it would not. */
export async function addQuantity(db: Db, id: string, change: string, costPerUnitPaise: number | undefined) {
  const rows = await db
    .update(materials)
    .set({ quantityOnHand: sql`${materials.quantityOnHand} + ${change}::numeric`, ...(costPerUnitPaise === undefined ? {} : { costPerUnitPaise }) })
    .where(sql`${materials.id} = ${id} and ${materials.quantityOnHand} + ${change}::numeric >= 0`)
    .returning();
  return rows[0] ?? null;
}
export async function insertMove(db: Db, values: typeof materialUsages.$inferInsert) {
  const [row] = await db.insert(materialUsages).values(values).returning();
  return row!;
}
