/**
 * Only a delivered order can be reviewed, once for each piece of it (D12). A review is the customer's
 * to edit until it is approved. Only approved reviews are public, and a product's rating follows them.
 */
import type { FileRef, Review } from '@nat/contracts/entities';
import type { FeaturedReview } from '@nat/contracts/content/landing';
import type {
  adminReviewQuerySchema,
  AdminReview,
  createReviewSchema,
  featureReviewSchema,
  moderateReviewSchema,
  ProductReviewList,
  PublicReview,
  ReviewTarget,
  updateReviewSchema,
} from '@nat/contracts/reviews';
import { REVIEW_MOVES } from '@nat/contracts/reviews';
import { API_PREFIX } from '@nat/contracts/auth';
import { routes } from '@nat/contracts/routes';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { isUniqueViolation, type Database, type Tx } from '../../core/db/database';
import { AppError, conflict, invalid, notFound } from '../../core/errors/app-error';
import type { AlertsPort } from '../../core/ports/alerts.port';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { FilesPort } from '../../core/ports/files.port';
import type { IdentityPort } from '../../core/ports/identity.port';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import type { DeliveredOrder, OrdersPort } from '../../core/ports/orders.port';
import type { Queue } from '../../core/queue/queue';
import { queueRevalidate } from '../../core/queue/revalidate';
import * as repository from './reviews.repository';

export interface ReviewsDeps {
  database: Database;
  audit: Audit;
  queue: Queue;
  catalog: CatalogPort;
  files: FilesPort;
  identity: Pick<IdentityPort, 'people'>;
  orders: OrdersPort;
  notifications: NotificationsPort;
  alerts: AlertsPort;
  adminBaseUrl: string;
}

export interface Actor {
  userId: string;
  context: RequestContext;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notThere = () => notFound('That review was not found.');
const STATUS_OF = { approve: 'approved', reject: 'rejected', hide: 'hidden' } as const;

/** First name and the first letter of the last: enough to be a person, not enough to find one. */
export function displayName(name: string | undefined): string {
  const [first, ...rest] = (name ?? '').trim().split(/\s+/);
  if (!first) return 'A customer';
  return rest.length > 0 ? `${first} ${rest[rest.length - 1]![0]!.toUpperCase()}.` : first;
}

/** Words that look like contact details deserve a second look before they go public. */
const flagOf = (body: string) =>
  /\d[\d\s-]{8,}\d/.test(body) || /[\w.+-]+@[\w-]+\.\w+/.test(body) || /https?:\/\//i.test(body)
    ? 'The words seem to contain a phone number, email address or link.'
    : null;

const publicPhoto = (reviewId: string, fileId: string): FileRef => ({
  id: fileId,
  url: `${API_PREFIX}/reviews/${reviewId}/photos/${fileId}`,
  mimeType: 'image/webp',
  width: null,
  height: null,
  alt: 'Photo from a customer’s review',
});

export type ReviewsService = ReturnType<typeof createReviewsService>;

export function createReviewsService(deps: ReviewsDeps) {
  const { database, audit, catalog, files, identity, orders, notifications } = deps;

  /** The writer's own and the admin's view: pictures get short-lived addresses. */
  async function toReviews(rows: repository.ReviewRow[]): Promise<Review[]> {
    const images = await repository.imagesOf(database.db, rows.map((row) => row.id));
    const [refs, people] = await Promise.all([files.privateRefs(images.map((item) => item.fileId)), identity.people(rows.map((row) => row.userId))]);
    return rows.map((row) => ({
      id: row.id,
      userDisplayName: displayName(people.get(row.userId)?.name),
      productId: row.productId,
      orderId: row.orderId,
      rating: row.rating as Review['rating'],
      body: row.body,
      images: images.filter((item) => item.reviewId === row.id).flatMap((item) => refs.get(item.fileId) ?? []),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async function toPublic(rows: repository.ReviewRow[]): Promise<PublicReview[]> {
    const images = await repository.imagesOf(database.db, rows.map((row) => row.id));
    const people = await identity.people(rows.map((row) => row.userId));
    return rows.map((row) => ({
      id: row.id,
      userDisplayName: displayName(people.get(row.userId)?.name),
      rating: row.rating as Review['rating'],
      body: row.body,
      images: images.filter((item) => item.reviewId === row.id).map((item) => publicPhoto(row.id, item.fileId)),
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async function toAdmin(rows: repository.ReviewRow[]): Promise<AdminReview[]> {
    const [reviews, names, refs] = await Promise.all([
      toReviews(rows),
      catalog.productNames(rows.flatMap((row) => (row.productId ? [row.productId] : []))),
      orders.summaries(rows.map((row) => row.orderId)),
    ]);
    return rows.map((row, index) => {
      const order = refs.get(row.orderId);
      return {
        ...reviews[index]!,
        productName: row.productId ? (names.get(row.productId)?.name ?? 'A removed product') : (order?.itemName ?? 'Custom order'),
        orderRef: order?.ref ?? '',
        flag: flagOf(row.body),
        featuredOnLanding: row.featuredOnLanding,
        featuredOnHome: row.featuredOnHome,
      };
    });
  }

  /** The pieces of delivered orders, one for each product of a shop order and one for each custom order. */
  async function targetsOf(delivered: DeliveredOrder[]) {
    const names = await catalog.productNames(delivered.flatMap((order) => order.items.flatMap((item) => (item.productId ? [item.productId] : []))));
    return delivered.flatMap((order) => {
      const lines = order.type === 'custom' ? [{ productId: null, name: order.items[0]?.name ?? 'Custom order' }] : order.items.filter((item) => item.productId !== null);
      return [...new Map(lines.map((line) => [line.productId, line])).values()].map((line) => ({
        orderRef: order.ref,
        orderId: order.id,
        productId: line.productId,
        name: line.name,
        image: (line.productId ? names.get(line.productId)?.image : null) ?? null,
        deliveredAt: order.deliveredAt,
      }));
    });
  }

  async function mine(userId: string, id: string) {
    const row = UUID.test(id) ? await repository.findReview(database.db, id) : null;
    if (!row || row.userId !== userId) throw notThere();
    return row;
  }

  /** Keeps the product's rating, and the cached pages that show reviews, in step. */
  async function reflect(tx: Tx, productId: string | null) {
    if (productId) {
      const { average, total } = await repository.figuresOfProduct(tx.db, productId);
      await catalog.setRating(tx, productId, average, total);
    }
    await queueRevalidate(deps.queue, tx, ['reviews', 'catalog']);
  }

  return {
    async eligible(userId: string): Promise<ReviewTarget[]> {
      const [delivered, rows] = await Promise.all([orders.deliveredFor(userId), repository.ofUser(database.db, userId)]);
      const [targets, reviews] = await Promise.all([targetsOf(delivered), toReviews(rows)]);
      return targets.map((target) => ({
        ...target,
        review: reviews.find((review) => review.orderId === target.orderId && review.productId === target.productId) ?? null,
      }));
    },

    async create(userId: string, input: z.output<typeof createReviewSchema>, context: RequestContext): Promise<Review> {
      const targets = await targetsOf(await orders.deliveredFor(userId));
      const target = targets.find((item) => item.orderRef === input.orderRef && item.productId === input.productId);
      if (!target) throw new AppError(403, 'FORBIDDEN', 'You can review a piece after its order has been delivered.');
      const [people, shop] = await Promise.all([identity.people([userId]), deps.alerts.adminEmail('review')]);
      let row: repository.ReviewRow;
      try {
        row = await database.withTx(async (tx) => {
          await files.assertOwnedPrivate(tx, input.photoFileIds, userId, 'review');
          const made = await repository.insertReview(tx.db, { userId, productId: target.productId, orderId: target.orderId, rating: input.rating, body: input.body });
          await repository.replaceImages(tx.db, made.id, input.photoFileIds);
          await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'review.submitted', entityType: 'review', entityId: made.id, after: { orderRef: target.orderRef, rating: input.rating } }, context);
          if (shop) {
            await notifications.queueEmail(tx, {
              template: 'review_received_admin',
              to: shop,
              data: { subject: `New review to check: ${target.orderRef}`, lines: [`${people.get(userId)?.name ?? 'A customer'} reviewed ${target.name} (${input.rating} out of 5).`], linkUrl: new URL('/reviews', deps.adminBaseUrl).toString(), linkLabel: 'Open reviews' },
              relatedEntityType: 'review',
              relatedEntityId: made.id,
            });
          }
          return made;
        });
      } catch (error) {
        if (isUniqueViolation(error, 'reviews_user_product_order_key')) throw conflict('You have already reviewed this piece. You can edit that review until it is approved.');
        throw error;
      }
      return (await toReviews([row]))[0]!;
    },

    async update(userId: string, id: string, input: z.output<typeof updateReviewSchema>, context: RequestContext): Promise<Review> {
      await mine(userId, id);
      const row = await database.withTx(async (tx) => {
        const held = (await repository.lockReview(tx.db, id))!;
        if (held.status !== 'pending') throw conflict('This review has been decided and can no longer be changed.');
        await files.assertOwnedPrivate(tx, input.photoFileIds, userId, 'review');
        const saved = await repository.updateReview(tx.db, id, { rating: input.rating, body: input.body });
        await repository.replaceImages(tx.db, id, input.photoFileIds);
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'review.edited', entityType: 'review', entityId: id, before: { rating: held.rating }, after: { rating: input.rating } }, context);
        return saved;
      });
      return (await toReviews([row]))[0]!;
    },

    async adminList(query: z.output<typeof adminReviewQuerySchema>) {
      const { rows, total } = await repository.pageAll(database.db, query.status, query.page, query.pageSize);
      return { items: await toAdmin(rows), total };
    },

    async moderate(id: string, input: z.output<typeof moderateReviewSchema>, actor: Actor): Promise<AdminReview> {
      if (!UUID.test(id) || !(await repository.findReview(database.db, id))) throw notThere();
      const row = await database.withTx(async (tx) => {
        const held = (await repository.lockReview(tx.db, id))!;
        if (!REVIEW_MOVES[held.status].includes(input.action)) throw new AppError(409, 'INVALID_STATE_TRANSITION', `A review that is ${held.status} cannot be ${STATUS_OF[input.action]}.`);
        const status = STATUS_OF[input.action];
        const saved = await repository.updateReview(tx.db, id, {
          status,
          moderatedBy: actor.userId,
          moderatedAt: new Date(),
          ...(status === 'approved' ? {} : { featuredOnLanding: false, featuredOnHome: false }),
        });
        await reflect(tx, saved.productId);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: `review.${status}`, entityType: 'review', entityId: id, before: { status: held.status }, after: { status }, reason: input.reason ?? undefined }, actor.context);
        if (status === 'approved' || held.status === 'pending') {
          await notifications.notify(tx, {
            userId: saved.userId,
            type: 'review_moderated',
            title: status === 'approved' ? 'Your review is published' : 'Your review was not published',
            body: status === 'approved' ? 'Thank you. Other visitors can now read your review.' : 'Thank you for writing. We could not publish this review.',
            linkPath: routes.orders.list(),
          });
        }
        return saved;
      });
      return (await toAdmin([row]))[0]!;
    },

    async feature(id: string, input: z.output<typeof featureReviewSchema>, actor: Actor): Promise<AdminReview> {
      if (!UUID.test(id) || !(await repository.findReview(database.db, id))) throw notThere();
      const row = await database.withTx(async (tx) => {
        const held = (await repository.lockReview(tx.db, id))!;
        if (held.status !== 'approved') throw conflict('Only an approved review can be featured.');
        const saved = await repository.updateReview(tx.db, id, {
          ...(input.onLanding === undefined ? {} : { featuredOnLanding: input.onLanding }),
          ...(input.onHome === undefined ? {} : { featuredOnHome: input.onHome }),
        });
        await queueRevalidate(deps.queue, tx, ['reviews']);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'review.featured', entityType: 'review', entityId: id, before: { onLanding: held.featuredOnLanding, onHome: held.featuredOnHome }, after: { onLanding: saved.featuredOnLanding, onHome: saved.featuredOnHome } }, actor.context);
        return saved;
      });
      return (await toAdmin([row]))[0]!;
    },

    async ofProduct(slug: string): Promise<ProductReviewList> {
      const productId = await catalog.publicProductId(slug);
      if (!productId) throw notFound('That product was not found.');
      const [rows, figures] = await Promise.all([repository.approvedOfProduct(database.db, productId, 50), repository.figuresOfProduct(database.db, productId)]);
      return { reviews: await toPublic(rows), average: figures.average, count: figures.total };
    },

    /**
     * The reviews for the landing or home page: the ones the admin chose, or, on the landing page, the
     * latest approved ones while none is chosen. The picture is the shop's own, never the customer's.
     */
    async featured(placement: 'landing' | 'home'): Promise<FeaturedReview[]> {
      let rows = await repository.featured(database.db, placement, 12);
      if (rows.length === 0 && placement === 'landing') rows = await repository.latestApproved(database.db, 10);
      const admin = await toAdmin(rows);
      const names = await catalog.productNames(rows.flatMap((row) => (row.productId ? [row.productId] : [])));
      return admin.map((review) => ({
        id: review.id,
        userDisplayName: review.userDisplayName,
        productName: review.productName,
        rating: review.rating,
        body: review.body,
        image: (review.productId && names.get(review.productId)?.public ? names.get(review.productId)?.image : null) ?? null,
      }));
    },

    /** A picture of an approved review. It stops the moment the review is hidden. */
    async photo(reviewId: string, fileId: string) {
      if (!UUID.test(reviewId) || !UUID.test(fileId)) throw notThere();
      const row = await repository.findReview(database.db, reviewId);
      if (!row || row.status !== 'approved') throw notThere();
      if (!(await repository.imagesOf(database.db, [reviewId])).some((item) => item.fileId === fileId)) throw notThere();
      const found = await files.readPrivate(fileId);
      if (!found) throw notThere();
      return found;
    },

    /** For the content editor, which chooses the landing page reviews too. */
    port: {
      async choices() {
        const rows = await repository.latestApproved(database.db, 100);
        const chosen = await repository.featuredOnLandingIds(database.db);
        const reviews = await toAdmin(rows);
        return {
          choices: reviews.map((review) => ({ value: review.id, label: `${review.userDisplayName} on ${review.productName} (${review.rating}★)` })),
          landingIds: chosen,
        };
      },
      async setLandingFeatured(tx: Tx, ids: string[]) {
        if (ids.some((id) => !UUID.test(id))) throw invalid('One of the reviews is not known.');
        await repository.setLandingFeatured(tx.db, ids);
      },
    },
  };
}
