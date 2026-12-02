/** The only place that touches the offer and delivery tables. No business rules here. */
import { and, asc, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { deliveryRules, promotionRedemptions, promotions, serviceAreas } from '../../core/db/schema/pricing.schema';

export type PromotionRow = typeof promotions.$inferSelect;
export type ServiceAreaRow = typeof serviceAreas.$inferSelect;
const one = <T>(rows: T[]): T | null => rows[0] ?? null;

export const listPromotions = (db: Db) => db.select().from(promotions).orderBy(desc(promotions.startsAt), asc(promotions.name));
export const findPromotion = async (db: Db, id: string) => one(await db.select().from(promotions).where(eq(promotions.id, id)));
export const lockPromotion = async (db: Db, id: string) =>
  one(await db.select().from(promotions).where(eq(promotions.id, id)).for('update'));

/** Holds every offer that has a usage limit until the transaction ends (always in the same order). */
export const lockLimitedPromotions = (db: Db) =>
  db
    .select({ id: promotions.id })
    .from(promotions)
    .where(and(eq(promotions.isActive, true), sql`(${promotions.usageLimitTotal} is not null or ${promotions.usageLimitPerUser} is not null)`))
    .orderBy(asc(promotions.id))
    .for('update');

export async function insertPromotion(db: Db, values: typeof promotions.$inferInsert) {
  const [row] = await db.insert(promotions).values(values).returning();
  return row!;
}
export async function updatePromotion(db: Db, id: string, values: Partial<typeof promotions.$inferInsert>) {
  const [row] = await db.update(promotions).set(values).where(eq(promotions.id, id)).returning();
  return row!;
}

export const usedTotals = (db: Db) =>
  db.select({ promotionId: promotionRedemptions.promotionId, total: count() }).from(promotionRedemptions).groupBy(promotionRedemptions.promotionId);

export const usedByUser = (db: Db, userId: string) =>
  db
    .select({ promotionId: promotionRedemptions.promotionId, total: count() })
    .from(promotionRedemptions)
    .where(eq(promotionRedemptions.userId, userId))
    .groupBy(promotionRedemptions.promotionId);

export async function insertRedemptions(db: Db, rows: (typeof promotionRedemptions.$inferInsert)[]) {
  if (rows.length > 0) await db.insert(promotionRedemptions).values(rows);
}
export async function deleteRedemptions(db: Db, orderId: string) {
  await db.delete(promotionRedemptions).where(eq(promotionRedemptions.orderId, orderId));
}

/* Service areas and delivery rules */

export const listAreas = (db: Db) => db.select().from(serviceAreas).orderBy(asc(serviceAreas.pinCode));
export const findAreaByPin = async (db: Db, pin: string) => one(await db.select().from(serviceAreas).where(eq(serviceAreas.pinCode, pin)));
export const lockArea = async (db: Db, id: string) =>
  one(await db.select().from(serviceAreas).where(eq(serviceAreas.id, id)).for('update'));
export async function insertArea(db: Db, values: typeof serviceAreas.$inferInsert) {
  const [row] = await db.insert(serviceAreas).values(values).returning();
  return row!;
}
export async function updateArea(db: Db, id: string, values: Partial<typeof serviceAreas.$inferInsert>) {
  const [row] = await db.update(serviceAreas).set(values).where(eq(serviceAreas.id, id)).returning();
  return row!;
}

/** The one order-value rule: a global rule that makes delivery free from an amount. */
export const findFreeAboveRule = async (db: Db) =>
  one(await db.select().from(deliveryRules).where(and(eq(deliveryRules.scope, 'global'), eq(deliveryRules.isFree, true), isNotNull(deliveryRules.minOrderPaise))));
export async function saveFreeAboveRule(db: Db, amount: number | null) {
  const existing = await findFreeAboveRule(db);
  if (amount === null) {
    if (existing) await db.update(deliveryRules).set({ isActive: false }).where(eq(deliveryRules.id, existing.id));
    return;
  }
  if (existing) await db.update(deliveryRules).set({ minOrderPaise: amount, isActive: true }).where(eq(deliveryRules.id, existing.id));
  else await db.insert(deliveryRules).values({ name: 'Free delivery above an order value', scope: 'global', isFree: true, minOrderPaise: amount });
}
export async function deleteArea(db: Db, id: string) {
  await db.delete(serviceAreas).where(eq(serviceAreas.id, id));
}
export const hasAnyArea = async (db: Db, ids: string[]) =>
  ids.length === 0 ? 0 : (await db.select({ total: count() }).from(serviceAreas).where(inArray(serviceAreas.id, ids)))[0]!.total;
