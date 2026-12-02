/** The only place that touches `file_assets`. */
import { and, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { fileAssets } from '../../core/db/schema/files.schema';

export type FileRow = typeof fileAssets.$inferSelect;
export type NewFileRow = typeof fileAssets.$inferInsert;

/** Pictures of the shop are public; what customers upload stays in the private bucket (D9). */
export const PUBLIC_PURPOSES = ['product', 'collection', 'content'] as const;

export const findFiles = (db: Db, ids: string[]): Promise<FileRow[]> =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(fileAssets).where(inArray(fileAssets.id, ids));

export const findReadyPublic = (db: Db, ids: string[]): Promise<FileRow[]> =>
  ids.length === 0
    ? Promise.resolve([])
    : db
        .select()
        .from(fileAssets)
        .where(
          and(
            inArray(fileAssets.id, ids),
            eq(fileAssets.status, 'ready'),
            eq(fileAssets.bucket, 'public'),
            inArray(fileAssets.purpose, [...PUBLIC_PURPOSES]),
          ),
        );

export const findReadyPrivate = (db: Db, ids: string[]): Promise<FileRow[]> =>
  ids.length === 0
    ? Promise.resolve([])
    : db.select().from(fileAssets).where(and(inArray(fileAssets.id, ids), eq(fileAssets.status, 'ready'), eq(fileAssets.bucket, 'private')));

export async function insertFile(db: Db, values: NewFileRow): Promise<FileRow> {
  const [row] = await db.insert(fileAssets).values(values).returning();
  return row!;
}

export async function findFile(db: Db, id: string): Promise<FileRow | null> {
  return (await db.select().from(fileAssets).where(eq(fileAssets.id, id)))[0] ?? null;
}

export async function updateFile(db: Db, id: string, values: Partial<NewFileRow>): Promise<void> {
  await db.update(fileAssets).set(values).where(eq(fileAssets.id, id));
}

/** Uploads that were never finished, or were refused, and are older than the cut-off. */
export const findAbandoned = (db: Db, before: Date): Promise<FileRow[]> =>
  db
    .select()
    .from(fileAssets)
    .where(and(inArray(fileAssets.status, ['pending', 'rejected']), lt(fileAssets.createdAt, before)))
    .limit(500);

export async function deleteFiles(db: Db, ids: string[]): Promise<void> {
  if (ids.length > 0) await db.delete(fileAssets).where(inArray(fileAssets.id, ids));
}
