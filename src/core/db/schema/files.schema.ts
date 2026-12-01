import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, inList, timestamps } from './columns';
import { users } from './identity.schema';

const PURPOSES = ['product', 'request', 'review', 'collection', 'content'] as const;
const STATUSES = ['pending', 'ready', 'rejected'] as const;

export const fileAssets = pgTable(
  'file_assets',
  {
    id: id(),
    ownerUserId: uuid('owner_user_id').references(() => users.id), // xmod
    purpose: text('purpose', { enum: PURPOSES }).notNull(),
    bucket: text('bucket').notNull(),
    objectKey: text('object_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    status: text('status', { enum: STATUSES }).notNull().default('pending'),
    width: integer('width'),
    height: integer('height'),
    variants: jsonb('variants').notNull().default({}),
    alt: text('alt'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('file_assets_object_key_key').on(t.objectKey),
    index('file_assets_owner_idx').on(t.ownerUserId),
    index('file_assets_status_idx').on(t.status, t.createdAt),
    check('file_assets_purpose_check', sql`${t.purpose} in (${inList(PURPOSES)})`),
    check('file_assets_status_check', sql`${t.status} in (${inList(STATUSES)})`),
    check('file_assets_mime_check', sql`${t.mimeType} in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')`),
    check('file_assets_size_check', sql`${t.sizeBytes} > 0`),
  ],
);
