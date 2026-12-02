/** The only place that touches the order tables. No business rules here. */
import { and, count, desc, eq, gte, ilike, inArray, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { deliveryRecords, orderItems, orderNotes, orderStatusHistory, orders } from '../../core/db/schema/orders.schema';

export type OrderRow = typeof orders.$inferSelect;
export type ItemRow = typeof orderItems.$inferSelect;
export type HistoryRow = typeof orderStatusHistory.$inferSelect;
export type NoteRow = typeof orderNotes.$inferSelect;
export type DeliveryRow = typeof deliveryRecords.$inferSelect;
export type OrderUpdate = Partial<typeof orders.$inferInsert>;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

export async function insertOrder(db: Db, values: typeof orders.$inferInsert) {
  const [row] = await db.insert(orders).values(values).returning();
  return row!;
}

export async function insertItems(db: Db, values: (typeof orderItems.$inferInsert)[]) {
  return db.insert(orderItems).values(values).returning();
}

export async function insertHistory(db: Db, values: typeof orderStatusHistory.$inferInsert) {
  await db.insert(orderStatusHistory).values(values);
}

export async function updateOrder(db: Db, id: string, values: Partial<typeof orders.$inferInsert>) {
  const [row] = await db.update(orders).set(values).where(eq(orders.id, id)).returning();
  return row!;
}

/** Holds the order until the transaction ends, so two changes (a cancel and a status move) cannot cross. */
export const lockOrder = async (db: Db, where: SQL) => one(await db.select().from(orders).where(where).for('update'));
export const findOrder = async (db: Db, where: SQL) => one(await db.select().from(orders).where(where));

export const ownedByRef = (userId: string, ref: string): SQL =>
  and(eq(orders.userId, userId), eq(orders.ref, ref), eq(orders.type, 'regular'))!;
/** A customer's own order of either kind. */
export const mineByRef = (userId: string, ref: string): SQL => and(eq(orders.userId, userId), eq(orders.ref, ref))!;
export const byIdOrRef = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? eq(orders.id, value) : eq(orders.ref, value);

export const itemsOf = (db: Db, orderIds: string[]): Promise<ItemRow[]> =>
  orderIds.length === 0 ? Promise.resolve([]) : db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)).orderBy(orderItems.createdAt, orderItems.id);

export const historyOf = (db: Db, orderId: string): Promise<HistoryRow[]> =>
  db.select().from(orderStatusHistory).where(eq(orderStatusHistory.orderId, orderId)).orderBy(orderStatusHistory.createdAt, orderStatusHistory.id);

export const historiesOf = (db: Db, orderIds: string[]): Promise<HistoryRow[]> =>
  orderIds.length === 0
    ? Promise.resolve([])
    : db.select().from(orderStatusHistory).where(inArray(orderStatusHistory.orderId, orderIds)).orderBy(orderStatusHistory.createdAt, orderStatusHistory.id);

export const notesOfMany = (db: Db, orderIds: string[]): Promise<NoteRow[]> =>
  orderIds.length === 0 ? Promise.resolve([]) : db.select().from(orderNotes).where(inArray(orderNotes.orderId, orderIds)).orderBy(desc(orderNotes.createdAt));

export const deliveriesOf = (db: Db, orderIds: string[]): Promise<DeliveryRow[]> =>
  orderIds.length === 0 ? Promise.resolve([]) : db.select().from(deliveryRecords).where(inArray(deliveryRecords.orderId, orderIds));

export const notesOf = (db: Db, orderId: string): Promise<NoteRow[]> =>
  db.select().from(orderNotes).where(eq(orderNotes.orderId, orderId)).orderBy(desc(orderNotes.createdAt));

export async function insertNote(db: Db, values: typeof orderNotes.$inferInsert) {
  const [row] = await db.insert(orderNotes).values(values).returning();
  return row!;
}

export const deliveryOf = async (db: Db, orderId: string) =>
  one(await db.select().from(deliveryRecords).where(eq(deliveryRecords.orderId, orderId)));

export async function saveDelivery(db: Db, orderId: string, values: Partial<typeof deliveryRecords.$inferInsert>) {
  await db
    .insert(deliveryRecords)
    .values({ orderId, ...values })
    .onConflictDoUpdate({ target: deliveryRecords.orderId, set: { ...values, updatedAt: new Date() } });
}

/** A customer's own regular orders, newest first. */
export async function listForUser(db: Db, userId: string, page: number, pageSize: number) {
  const where = and(eq(orders.userId, userId), eq(orders.type, 'regular'));
  const rows = await db.select().from(orders).where(where).orderBy(desc(orders.placedAt), desc(orders.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(orders).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export interface AdminFilter {
  type: 'regular' | 'custom';
  status?: OrderRow['status'];
  paymentStatus?: OrderRow['paymentStatus'];
  from?: string;
  to?: string;
  q?: string;
  /** Only this customer's orders. */
  customer?: string;
  /** Customers matching the search text, found through identity. */
  userIds: string[];
}

export async function listForAdmin(db: Db, filter: AdminFilter, page: number, pageSize: number) {
  const parts: SQL[] = [eq(orders.type, filter.type)];
  if (filter.status) parts.push(eq(orders.status, filter.status));
  if (filter.paymentStatus) parts.push(eq(orders.paymentStatus, filter.paymentStatus));
  if (filter.customer) parts.push(eq(orders.userId, filter.customer));
  // Dates are days in India (D24).
  if (filter.from) parts.push(gte(orders.placedAt, sql`(${filter.from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`));
  if (filter.to) parts.push(lt(orders.placedAt, sql`((${filter.to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`));
  if (filter.q) {
    const pattern = `%${filter.q.replace(/[\\%_]/g, '\\$&')}%`;
    const match = or(ilike(orders.ref, pattern), filter.userIds.length > 0 ? inArray(orders.userId, filter.userIds) : undefined);
    if (match) parts.push(match);
  }
  const where = and(...parts);
  const rows = await db.select().from(orders).where(where).orderBy(desc(orders.placedAt), desc(orders.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(orders).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export const byRequestIds = (db: Db, requestIds: string[]) =>
  requestIds.length === 0 ? Promise.resolve([]) : db.select().from(orders).where(inArray(orders.customRequestId, requestIds));

export const refsByItemIds = (db: Db, itemIds: string[]) =>
  itemIds.length === 0
    ? Promise.resolve([])
    : db.select({ itemId: orderItems.id, ref: orders.ref }).from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId)).where(inArray(orderItems.id, itemIds));

export const deliveredOf = (db: Db, userId: string) =>
  db.select().from(orders).where(and(eq(orders.userId, userId), eq(orders.status, 'delivered'))).orderBy(desc(orders.deliveredAt)).limit(100);

export const ordersByIds = (db: Db, ids: string[]) =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(orders).where(inArray(orders.id, ids));

/** Orders a customer has placed and not cancelled. */
export async function countLive(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(orders)
    .where(and(eq(orders.userId, userId), eq(orders.type, 'regular'), sql`${orders.status} <> 'cancelled'`));
  return row?.total ?? 0;
}

const OPEN_STATUSES = ['delivered', 'cancelled'] as const;

export async function openQuantities(db: Db, variantIds: string[]) {
  if (variantIds.length === 0) return [];
  return db
    .select({ variantId: orderItems.variantId, total: sql<number>`sum(${orderItems.quantity})::int` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(inArray(orderItems.variantId, variantIds), notInArray(orders.status, [...OPEN_STATUSES])))
    .groupBy(orderItems.variantId);
}

export async function openOrderCounts(db: Db, productIds: string[]) {
  if (productIds.length === 0) return [];
  return db
    .select({ productId: orderItems.productId, total: sql<number>`count(distinct ${orders.id})::int` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(inArray(orderItems.productId, productIds), notInArray(orders.status, [...OPEN_STATUSES])))
    .groupBy(orderItems.productId);
}
