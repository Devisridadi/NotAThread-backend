/** The only place that touches the identity tables. No business rules here. */
import { and, count, desc, eq, ilike, inArray, isNull, lt, max, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { addresses, passwordResetTokens, sessions, users } from '../../core/db/schema/identity.schema';

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type SessionRow = typeof sessions.$inferSelect;
export type AddressRow = typeof addresses.$inferSelect;
export type NewAddressRow = typeof addresses.$inferInsert;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;

/* Users */

export const findUsersByIds = (db: Db, ids: string[]) =>
  ids.length === 0 ? Promise.resolve([]) : db.select().from(users).where(inArray(users.id, ids));

/** Customers whose name, email or mobile contains the text. Characters that mean something to LIKE are literal. */
export const searchUsers = (db: Db, text: string, limit: number) => {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  return db
    .select({ id: users.id })
    .from(users)
    .where(or(ilike(users.name, pattern), ilike(users.email, pattern), ilike(users.mobileE164, pattern)))
    .limit(limit);
};

export async function pageCustomers(db: Db, text: string | undefined, page: number, pageSize: number) {
  const pattern = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
  const where = and(
    eq(users.role, 'customer'),
    pattern ? or(ilike(users.name, pattern), ilike(users.email, pattern), ilike(users.mobileE164, pattern)) : undefined,
  );
  const rows = await db.select().from(users).where(where).orderBy(desc(users.createdAt), desc(users.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(users).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export const addressesOf = (db: Db, userIds: string[]) =>
  userIds.length === 0 ? Promise.resolve([]) : db.select().from(addresses).where(inArray(addresses.userId, userIds)).orderBy(desc(addresses.isDefault), addresses.createdAt);

/** When each of these people was last active. */
export async function lastSeen(db: Db, userIds: string[]): Promise<Map<string, Date>> {
  if (userIds.length === 0) return new Map();
  const rows = await db.select({ userId: sessions.userId, at: max(sessions.lastSeenAt) }).from(sessions).where(inArray(sessions.userId, userIds)).groupBy(sessions.userId);
  return new Map(rows.flatMap((row) => (row.at ? [[row.userId, row.at] as const] : [])));
}

export const findUserById = async (db: Db, id: string) => one(await db.select().from(users).where(eq(users.id, id)));

export const findUserByMobile = async (db: Db, mobileE164: string) =>
  one(await db.select().from(users).where(eq(users.mobileE164, mobileE164)));

export const findUserByEmail = async (db: Db, email: string) =>
  one(await db.select().from(users).where(eq(users.email, email)));

export const findUserByGoogleSub = async (db: Db, googleSub: string) =>
  one(await db.select().from(users).where(eq(users.googleSub, googleSub)));

/** Holds the user's row until the transaction ends, so two changes cannot cross. */
export const lockUser = async (db: Db, id: string) =>
  one(await db.select().from(users).where(eq(users.id, id)).for('update'));

export async function insertUser(db: Db, values: NewUserRow): Promise<UserRow> {
  const [row] = await db.insert(users).values(values).returning();
  return row!;
}

export async function updateUser(db: Db, id: string, values: Partial<NewUserRow>): Promise<UserRow> {
  const [row] = await db.update(users).set(values).where(eq(users.id, id)).returning();
  return row!;
}

/** Adds one failed try, safely when several arrive at once, and returns the new count. */
export async function addFailedLogin(db: Db, id: string): Promise<number> {
  const [row] = await db
    .update(users)
    .set({ failedLoginCount: sql`${users.failedLoginCount} + 1` })
    .where(eq(users.id, id))
    .returning({ count: users.failedLoginCount });
  return row?.count ?? 0;
}

/* Sessions */

export async function insertSession(db: Db, values: typeof sessions.$inferInsert): Promise<void> {
  await db.insert(sessions).values(values);
}

export async function findSessionWithUser(db: Db, id: string): Promise<{ session: SessionRow; user: UserRow } | null> {
  return one(
    await db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id)),
  );
}

export async function touchSession(db: Db, id: string, lastSeenAt: Date, expiresAt: Date): Promise<void> {
  await db.update(sessions).set({ lastSeenAt, expiresAt }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
}

export async function revokeSession(db: Db, id: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
}

export async function revokeUserSessions(db: Db, userId: string, keepId?: string): Promise<void> {
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keepId ? ne(sessions.id, keepId) : undefined));
}

export async function deleteEndedSessions(db: Db, before: Date): Promise<void> {
  await db.delete(sessions).where(or(lt(sessions.expiresAt, before), lt(sessions.revokedAt, before)));
}

/* Password reset links */

export async function insertResetToken(db: Db, userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
  await db.insert(passwordResetTokens).values({ userId, tokenHash, expiresAt });
}

/** Ends every unused link of the user. */
export async function useUpResetTokens(db: Db, userId: string): Promise<void> {
  await db
    .update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
}

/** Holds the link's row, so it can only be used once. */
export const lockResetToken = async (db: Db, tokenHash: string) =>
  one(await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, tokenHash)).for('update'));

export async function deleteEndedResetTokens(db: Db, before: Date): Promise<void> {
  await db.delete(passwordResetTokens).where(lt(passwordResetTokens.expiresAt, before));
}

/* Addresses. Every query is limited to the owner. */

const owned = (id: string, userId: string) => and(eq(addresses.id, id), eq(addresses.userId, userId));

export const listAddresses = (db: Db, userId: string) =>
  db
    .select()
    .from(addresses)
    .where(eq(addresses.userId, userId))
    .orderBy(desc(addresses.isDefault), desc(addresses.createdAt), desc(addresses.id));

export async function countAddresses(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ total: count() }).from(addresses).where(eq(addresses.userId, userId));
  return row?.total ?? 0;
}

export const findAddress = async (db: Db, id: string, userId: string) =>
  one(await db.select().from(addresses).where(owned(id, userId)));

export async function insertAddress(db: Db, values: NewAddressRow): Promise<AddressRow> {
  const [row] = await db.insert(addresses).values(values).returning();
  return row!;
}

export async function updateAddress(db: Db, id: string, userId: string, values: Partial<NewAddressRow>) {
  return one(await db.update(addresses).set(values).where(owned(id, userId)).returning());
}

export async function deleteAddress(db: Db, id: string, userId: string): Promise<void> {
  await db.delete(addresses).where(owned(id, userId));
}

export async function clearDefaultAddress(db: Db, userId: string): Promise<void> {
  await db
    .update(addresses)
    .set({ isDefault: false })
    .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)));
}
