/** The only place that touches the content blocks and contact enquiries. Settings go through core. */
import { asc, count, desc, eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../../core/db/database';
import { contactEnquiries, contentBlocks, enquiryNotes } from '../../core/db/schema/content.schema';

export type BlockRow = typeof contentBlocks.$inferSelect;
export type EnquiryRow = typeof contactEnquiries.$inferSelect;
export type EnquiryNoteRow = typeof enquiryNotes.$inferSelect;

export async function findBlock(db: Db, key: string): Promise<BlockRow | null> {
  const [row] = await db.select().from(contentBlocks).where(eq(contentBlocks.key, key));
  return row ?? null;
}
export async function saveBlock(db: Db, key: string, data: object, updatedBy: string) {
  await db
    .insert(contentBlocks)
    .values({ key, data, updatedBy })
    .onConflictDoUpdate({ target: contentBlocks.key, set: { data, updatedBy, updatedAt: new Date() } });
}

export async function insertEnquiry(db: Db, values: typeof contactEnquiries.$inferInsert) {
  const [row] = await db.insert(contactEnquiries).values(values).returning();
  return row!;
}
export async function findEnquiry(db: Db, id: string) {
  const [row] = await db.select().from(contactEnquiries).where(eq(contactEnquiries.id, id));
  return row ?? null;
}
export async function updateEnquiry(db: Db, id: string, values: Partial<typeof contactEnquiries.$inferInsert>) {
  await db.update(contactEnquiries).set(values).where(eq(contactEnquiries.id, id));
}
export async function pageEnquiries(db: Db, page: number, pageSize: number) {
  const rows = await db.select().from(contactEnquiries).orderBy(desc(contactEnquiries.createdAt), desc(contactEnquiries.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(contactEnquiries);
  return { rows, total: counted?.total ?? 0 };
}
export const notesOf = (db: Db, enquiryIds: string[]): Promise<EnquiryNoteRow[]> =>
  enquiryIds.length === 0 ? Promise.resolve([]) : db.select().from(enquiryNotes).where(inArray(enquiryNotes.enquiryId, enquiryIds)).orderBy(asc(enquiryNotes.createdAt));
export async function insertNote(db: Db, values: typeof enquiryNotes.$inferInsert) {
  const [row] = await db.insert(enquiryNotes).values(values).returning();
  return row!;
}

/** Notes go with their enquiry. */
export const deleteEnquiriesBefore = async (db: Db, before: Date): Promise<number> =>
  (await db.delete(contactEnquiries).where(lt(contactEnquiries.createdAt, before)).returning({ id: contactEnquiries.id })).length;
