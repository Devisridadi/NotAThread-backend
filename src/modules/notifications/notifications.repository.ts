/** The only place that touches the notification tables. */
import { eq } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { emailDeliveries } from '../../core/db/schema/notifications.schema';

export type DeliveryRow = typeof emailDeliveries.$inferSelect;

export async function insertDelivery(db: Db, values: typeof emailDeliveries.$inferInsert): Promise<string> {
  const [row] = await db.insert(emailDeliveries).values(values).returning({ id: emailDeliveries.id });
  return row!.id;
}

export async function findDelivery(db: Db, id: string): Promise<DeliveryRow | null> {
  const [row] = await db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id));
  return row ?? null;
}

export async function updateDelivery(
  db: Db,
  id: string,
  values: Partial<typeof emailDeliveries.$inferInsert>,
): Promise<void> {
  await db.update(emailDeliveries).set(values).where(eq(emailDeliveries.id, id));
}
