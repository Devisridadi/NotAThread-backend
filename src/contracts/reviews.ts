/** Reviews: who may write one, moderation and featuring (D12, PRD 5.15). */
import { z } from 'zod';
import type { FileRef, IsoDateTime, Review, Uuid } from './entities';
import type { ReviewStatus } from './enums';

/** Photos allowed on one review (D9). */
export const REVIEW_MAX_PHOTOS = 3;

export type ModerationAction = 'approve' | 'reject' | 'hide';

/** What the admin may do from each status. */
export const REVIEW_MOVES: Record<ReviewStatus, ModerationAction[]> = {
  pending: ['approve', 'reject', 'hide'],
  approved: ['hide', 'reject'],
  rejected: ['approve'],
  hidden: ['approve', 'reject'],
};

const rating = z.number({ error: 'Choose a rating.' }).int('Choose a rating.').min(1, 'Choose a rating.').max(5, 'Choose a rating.');
const body = z.string({ error: 'Write a few words.' }).trim().min(3, 'Write a few words.').max(2000, 'Use at most 2000 characters.');
const photos = z
  .array(z.uuid())
  .max(REVIEW_MAX_PHOTOS, `Attach at most ${REVIEW_MAX_PHOTOS} photos.`)
  .default([])
  .transform((ids) => [...new Set(ids)]);

export const createReviewSchema = z.object({
  orderRef: z.string({ error: 'Choose what to review.' }).trim().min(1).max(40),
  /** Empty for a custom order, which is reviewed as a whole. */
  productId: z.uuid().nullish().transform((value) => value ?? null),
  rating,
  body,
  photoFileIds: photos,
});

export const updateReviewSchema = z.object({ rating, body, photoFileIds: photos });

export const moderateReviewSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'hide']),
    reason: z.string().trim().max(300).nullish().transform((value) => value || null),
  })
  .superRefine((value, context) => {
    if (value.action !== 'approve' && (value.reason?.length ?? 0) < 5) {
      context.addIssue({ code: 'custom', path: ['reason'], message: 'Write a reason of at least 5 characters.' });
    }
  });

export const featureReviewSchema = z
  .object({ onLanding: z.boolean().optional(), onHome: z.boolean().optional() })
  .refine((value) => value.onLanding !== undefined || value.onHome !== undefined, 'Nothing to change.');

export const adminReviewQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'hidden']).optional(),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  pageSize: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).default(100),
});

/** A delivered piece the customer may review, with their review of it if there is one. */
export interface ReviewTarget {
  orderRef: string;
  orderId: Uuid;
  /** Null for a custom order. */
  productId: Uuid | null;
  name: string;
  image: FileRef | null;
  deliveredAt: IsoDateTime | null;
  review: Review | null;
}

/** An approved review as anyone may read it: no account or order details. */
export interface PublicReview {
  id: Uuid;
  userDisplayName: string;
  rating: Review['rating'];
  body: string;
  images: FileRef[];
  createdAt: IsoDateTime;
}

export interface ProductReviewList {
  reviews: PublicReview[];
  average: number | null;
  count: number;
}

export interface AdminReview extends Review {
  productName: string;
  orderRef: string;
  /** Set when the words look as if they need a second look. */
  flag: string | null;
  featuredOnLanding: boolean;
  featuredOnHome: boolean;
}
