/** Column helpers shared by every table definition (ARCHITECTURE.md 2.4, D23, D24). */
import { sql } from 'drizzle-orm';
import { customType, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Case-insensitive text (extension citext). */
export const citext = customType<{ data: string }>({ dataType: () => 'citext' });

/** Full-text search vector. */
export const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** UUIDv7 primary key, made by the database (function created in the first migration). */
export const id = () => uuid('id').primaryKey().default(sql`uuid_generate_v7()`);

/** A UTC timestamp with time zone. */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const createdAt = () => timestamptz('created_at').notNull().defaultNow();

/** `updated_at` is also kept current by a database trigger. */
export const timestamps = () => ({
  createdAt: createdAt(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

/** `'a','b'` for a CHECK (column IN (...)) constraint. Values are constants from this code only. */
export const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));
