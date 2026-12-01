/** Small named settings kept in `site_settings`. */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/database';
import { siteSettings } from '../db/schema/content.schema';

export async function getSetting<T>(db: Db, key: string): Promise<T | null> {
  const [row] = await db.select().from(siteSettings).where(eq(siteSettings.key, key));
  return row ? (row.value as T) : null;
}

export async function putSetting(db: Db, key: string, value: unknown): Promise<void> {
  await db
    .insert(siteSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
}
