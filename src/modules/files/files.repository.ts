/** The only place that touches `file_assets`. */
import { and, eq, inArray } from 'drizzle-orm';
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
