/** The only place that touches the request tables. No business rules here. */
import { and, asc, count, desc, eq, gte, ilike, inArray, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { CustomOrderStatus } from '@nat/contracts/enums';
import type { Db } from '../../core/db/database';
import {
  customRequests,
  quotationVersions,
  requestAttachments,
  requestEvents,
  requestMessages,
  requestNotes,
} from '../../core/db/schema/requests.schema';

export type RequestRow = typeof customRequests.$inferSelect;
export type QuotationRow = typeof quotationVersions.$inferSelect;
export type MessageRow = typeof requestMessages.$inferSelect;
export type NoteRow = typeof requestNotes.$inferSelect;
export type EventRow = typeof requestEvents.$inferSelect;
export type AttachmentRow = typeof requestAttachments.$inferSelect;

const one = <T>(rows: T[]): T | null => rows[0] ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ownedByRef = (userId: string, ref: string): SQL => and(eq(customRequests.userId, userId), eq(customRequests.ref, ref))!;
export const byIdOrRef = (value: string): SQL => (UUID.test(value) ? eq(customRequests.id, value) : eq(customRequests.ref, value));

export async function insertRequest(db: Db, values: typeof customRequests.$inferInsert) {
  const [row] = await db.insert(customRequests).values(values).returning();
  return row!;
}
export async function updateRequest(db: Db, id: string, values: Partial<typeof customRequests.$inferInsert>) {
  const [row] = await db.update(customRequests).set(values).where(eq(customRequests.id, id)).returning();
  return row!;
}
export const findRequest = async (db: Db, where: SQL) => one(await db.select().from(customRequests).where(where));
/** Holds the request until the transaction ends, so two answers cannot cross. */
export const lockRequest = async (db: Db, where: SQL) => one(await db.select().from(customRequests).where(where).for('update'));

export async function listForUser(db: Db, userId: string, page: number, pageSize: number) {
  const where = eq(customRequests.userId, userId);
  const rows = await db.select().from(customRequests).where(where).orderBy(desc(customRequests.createdAt), desc(customRequests.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(customRequests).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export interface AdminFilter {
  kind?: 'custom' | 'bulk';
  status?: CustomOrderStatus;
  customer?: string;
  from?: string;
  to?: string;
  q?: string;
  /** Customers matching the search text, found through identity. */
  userIds: string[];
}

export async function listForAdmin(db: Db, filter: AdminFilter, page: number, pageSize: number) {
  const parts: SQL[] = [];
  if (filter.kind) parts.push(eq(customRequests.kind, filter.kind));
  if (filter.status) parts.push(eq(customRequests.status, filter.status));
  if (filter.customer) parts.push(eq(customRequests.userId, filter.customer));
  // Dates are days in India (D24).
  if (filter.from) parts.push(gte(customRequests.createdAt, sql`(${filter.from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`));
  if (filter.to) parts.push(lt(customRequests.createdAt, sql`((${filter.to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`));
  if (filter.q) {
    const pattern = `%${filter.q.replace(/[\\%_]/g, '\\$&')}%`;
    const match = or(
      ilike(customRequests.ref, pattern),
      ilike(customRequests.description, pattern),
      filter.userIds.length > 0 ? inArray(customRequests.userId, filter.userIds) : undefined,
    );
    if (match) parts.push(match);
  }
  const where = parts.length > 0 ? and(...parts) : undefined;
  const rows = await db.select().from(customRequests).where(where).orderBy(desc(customRequests.createdAt), desc(customRequests.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(customRequests).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export async function insertAttachments(db: Db, requestId: string, fileIds: string[]) {
  if (fileIds.length > 0) await db.insert(requestAttachments).values(fileIds.map((fileId) => ({ requestId, fileId })));
}
export const attachmentsOf = (db: Db, requestIds: string[]): Promise<AttachmentRow[]> =>
  requestIds.length === 0
    ? Promise.resolve([])
    : db.select().from(requestAttachments).where(inArray(requestAttachments.requestId, requestIds)).orderBy(asc(requestAttachments.createdAt), asc(requestAttachments.fileId));

/** Newest version first. */
export const quotationsOf = (db: Db, requestIds: string[]): Promise<QuotationRow[]> =>
  requestIds.length === 0
    ? Promise.resolve([])
    : db.select().from(quotationVersions).where(inArray(quotationVersions.requestId, requestIds)).orderBy(desc(quotationVersions.version));

export const lockQuotation = async (db: Db, requestId: string, version: number) =>
  one(await db.select().from(quotationVersions).where(and(eq(quotationVersions.requestId, requestId), eq(quotationVersions.version, version))).for('update'));

export async function insertQuotation(db: Db, values: typeof quotationVersions.$inferInsert) {
  const [row] = await db.insert(quotationVersions).values(values).returning();
  return row!;
}
export async function updateQuotation(db: Db, id: string, values: Partial<typeof quotationVersions.$inferInsert>) {
  await db.update(quotationVersions).set(values).where(eq(quotationVersions.id, id));
}
/** Every offer that is still open is replaced (the one kept, if any, stays). */
export async function supersedeSent(db: Db, requestId: string, keepId?: string) {
  const parts = [eq(quotationVersions.requestId, requestId), eq(quotationVersions.status, 'sent')];
  if (keepId) parts.push(ne(quotationVersions.id, keepId));
  await db.update(quotationVersions).set({ status: 'superseded' }).where(and(...parts));
}
/** Requests with an open offer whose time has passed. */
export async function overdueRequestIds(db: Db, now: Date, requestIds?: string[]): Promise<string[]> {
  if (requestIds && requestIds.length === 0) return [];
  const parts = [eq(quotationVersions.status, 'sent'), lte(quotationVersions.validUntil, now)];
  if (requestIds) parts.push(inArray(quotationVersions.requestId, requestIds));
  const rows = await db.select({ requestId: quotationVersions.requestId }).from(quotationVersions).where(and(...parts)).limit(500);
  return rows.map((row) => row.requestId);
}

export async function insertMessage(db: Db, values: typeof requestMessages.$inferInsert) {
  const [row] = await db.insert(requestMessages).values(values).returning();
  return row!;
}
export const messagesOf = (db: Db, requestIds: string[]): Promise<MessageRow[]> =>
  requestIds.length === 0
    ? Promise.resolve([])
    : db.select().from(requestMessages).where(inArray(requestMessages.requestId, requestIds)).orderBy(asc(requestMessages.createdAt), asc(requestMessages.id));

export async function insertNote(db: Db, values: typeof requestNotes.$inferInsert) {
  const [row] = await db.insert(requestNotes).values(values).returning();
  return row!;
}
export const notesOf = (db: Db, requestIds: string[]): Promise<NoteRow[]> =>
  requestIds.length === 0 ? Promise.resolve([]) : db.select().from(requestNotes).where(inArray(requestNotes.requestId, requestIds)).orderBy(desc(requestNotes.createdAt));

export async function insertEvent(db: Db, values: typeof requestEvents.$inferInsert) {
  await db.insert(requestEvents).values(values);
}
export const eventsOf = (db: Db, requestIds: string[]): Promise<EventRow[]> =>
  requestIds.length === 0
    ? Promise.resolve([])
    : db.select().from(requestEvents).where(inArray(requestEvents.requestId, requestIds)).orderBy(asc(requestEvents.createdAt), asc(requestEvents.id));

/** Closed requests, unchanged since the cut-off, that still hold photos. */
export async function oldRequestIdsWithPhotos(db: Db, before: Date): Promise<string[]> {
  const rows = await db
    .select({ id: customRequests.id })
    .from(customRequests)
    .where(
      and(
        inArray(customRequests.status, ['accepted', 'rejected', 'expired', 'withdrawn']),
        lt(customRequests.updatedAt, before),
        or(
          sql`exists (select 1 from ${requestAttachments} where ${requestAttachments.requestId} = ${customRequests.id})`,
          sql`exists (select 1 from ${requestMessages} where ${requestMessages.requestId} = ${customRequests.id} and cardinality(${requestMessages.attachmentFileIds}) > 0)`,
        ),
      ),
    )
    .limit(200);
  return rows.map((row) => row.id);
}

/** Takes every photo off a request and answers which files they were. */
export async function detachPhotos(db: Db, requestId: string): Promise<string[]> {
  const attached = await db.delete(requestAttachments).where(eq(requestAttachments.requestId, requestId)).returning({ fileId: requestAttachments.fileId });
  const messages = await db.select().from(requestMessages).where(eq(requestMessages.requestId, requestId));
  await db.update(requestMessages).set({ attachmentFileIds: [] }).where(eq(requestMessages.requestId, requestId));
  return [...new Set([...attached.map((row) => row.fileId), ...messages.flatMap((row) => row.attachmentFileIds)])];
}
