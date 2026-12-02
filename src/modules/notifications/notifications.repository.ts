/** The only place that touches the notification tables. */
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { emailDeliveries, notifications } from '../../core/db/schema/notifications.schema';

export type DeliveryRow = typeof emailDeliveries.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;

export async function insertDelivery(db: Db, values: typeof emailDeliveries.$inferInsert): Promise<string> {
  const [row] = await db.insert(emailDeliveries).values(values).returning({ id: emailDeliveries.id });
  return row!.id;
}

export async function findDelivery(db: Db, id: string): Promise<DeliveryRow | null> {
  const [row] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id));
  return row ?? null;
}

export async function lockDelivery(db: Db, id: string): Promise<DeliveryRow | null> {
  const [row] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id)).for('update');
  return row ?? null;
}

export async function updateDelivery(db: Db, id: string, values: Partial<typeof emailDeliveries.$inferInsert>): Promise<void> {
  await db.update(emailDeliveries).set(values).where(eq(emailDeliveries.id, id));
}

export async function pageDeliveries(db: Db, status: DeliveryRow['status'] | undefined, page: number, pageSize: number) {
  const where = status ? eq(emailDeliveries.status, status) : undefined;
  const rows = await db.select().from(emailDeliveries).where(where).orderBy(desc(emailDeliveries.createdAt), desc(emailDeliveries.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(emailDeliveries).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export async function insertNotification(db: Db, values: typeof notifications.$inferInsert): Promise<void> {
  await db.insert(notifications).values(values);
}

export async function pageNotifications(db: Db, userId: string, page: number, pageSize: number) {
  const where = eq(notifications.userId, userId);
  const rows = await db.select().from(notifications).where(where).orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(notifications).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export async function countUnread(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ total: count() }).from(notifications).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.total ?? 0;
}

/** False when the notification is not this customer's. */
export async function markRead(db: Db, userId: string, id: string): Promise<boolean> {
  const [found] = await db.select({ readAt: notifications.readAt }).from(notifications).where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
  if (!found) return false;
  if (!found.readAt) await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, id));
  return true;
}

export async function markAllRead(db: Db, userId: string): Promise<void> {
  await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}
