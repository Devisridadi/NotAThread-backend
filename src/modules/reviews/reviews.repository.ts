/** The only place that touches the review tables. No business rules here. */
import { and, asc, avg, count, desc, eq, inArray } from 'drizzle-orm';
import type { ReviewStatus } from '@nat/contracts/enums';
import type { Db } from '../../core/db/database';
import { reviewImages, reviews } from '../../core/db/schema/reviews.schema';

export type ReviewRow = typeof reviews.$inferSelect;
export type ImageRow = typeof reviewImages.$inferSelect;

export async function findReview(db: Db, id: string): Promise<ReviewRow | null> {
  const [row] = await db.select().from(reviews).where(eq(reviews.id, id));
  return row ?? null;
}
export async function lockReview(db: Db, id: string): Promise<ReviewRow | null> {
  const [row] = await db.select().from(reviews).where(eq(reviews.id, id)).for('update');
  return row ?? null;
}
export async function insertReview(db: Db, values: typeof reviews.$inferInsert) {
  const [row] = await db.insert(reviews).values(values).returning();
  return row!;
}
export async function updateReview(db: Db, id: string, values: Partial<typeof reviews.$inferInsert>) {
  const [row] = await db.update(reviews).set(values).where(eq(reviews.id, id)).returning();
  return row!;
}
export async function replaceImages(db: Db, reviewId: string, fileIds: string[]) {
  await db.delete(reviewImages).where(eq(reviewImages.reviewId, reviewId));
  if (fileIds.length > 0) await db.insert(reviewImages).values(fileIds.map((fileId, sortOrder) => ({ reviewId, fileId, sortOrder })));
}
export const imagesOf = (db: Db, reviewIds: string[]): Promise<ImageRow[]> =>
  reviewIds.length === 0 ? Promise.resolve([]) : db.select().from(reviewImages).where(inArray(reviewImages.reviewId, reviewIds)).orderBy(asc(reviewImages.sortOrder));

export const ofUser = (db: Db, userId: string): Promise<ReviewRow[]> => db.select().from(reviews).where(eq(reviews.userId, userId)).orderBy(desc(reviews.createdAt));

export async function pageAll(db: Db, status: ReviewStatus | undefined, page: number, pageSize: number) {
  const where = status ? eq(reviews.status, status) : undefined;
  const rows = await db.select().from(reviews).where(where).orderBy(desc(reviews.createdAt), desc(reviews.id)).limit(pageSize).offset((page - 1) * pageSize);
  const [counted] = await db.select({ total: count() }).from(reviews).where(where);
  return { rows, total: counted?.total ?? 0 };
}

export const approvedOfProduct = (db: Db, productId: string, limit: number) =>
  db.select().from(reviews).where(and(eq(reviews.productId, productId), eq(reviews.status, 'approved'))).orderBy(desc(reviews.createdAt)).limit(limit);

export async function figuresOfProduct(db: Db, productId: string) {
  const [row] = await db.select({ average: avg(reviews.rating), total: count() }).from(reviews).where(and(eq(reviews.productId, productId), eq(reviews.status, 'approved')));
  return { average: row?.average ? Number(row.average) : null, total: row?.total ?? 0 };
}

export const featured = (db: Db, placement: 'landing' | 'home', limit: number) =>
  db
    .select()
    .from(reviews)
    .where(and(eq(reviews.status, 'approved'), eq(placement === 'landing' ? reviews.featuredOnLanding : reviews.featuredOnHome, true)))
    .orderBy(desc(reviews.createdAt))
    .limit(limit);

export const latestApproved = (db: Db, limit: number) => db.select().from(reviews).where(eq(reviews.status, 'approved')).orderBy(desc(reviews.createdAt)).limit(limit);

export const featuredOnLandingIds = async (db: Db) => (await db.select({ id: reviews.id }).from(reviews).where(eq(reviews.featuredOnLanding, true))).map((row) => row.id);

/** Features exactly these approved reviews on the landing page; others lose the place. */
export async function setLandingFeatured(db: Db, ids: string[]) {
  await db.update(reviews).set({ featuredOnLanding: false }).where(eq(reviews.featuredOnLanding, true));
  if (ids.length > 0) await db.update(reviews).set({ featuredOnLanding: true }).where(and(inArray(reviews.id, ids), eq(reviews.status, 'approved')));
}
