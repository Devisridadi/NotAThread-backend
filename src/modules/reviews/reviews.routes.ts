import { shopPaths } from '@nat/contracts/paths';
import { adminReviewQuerySchema, createReviewSchema, featureReviewSchema, moderateReviewSchema, updateReviewSchema } from '@nat/contracts/reviews';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendList } from '../../core/http/respond';
import type { Limiters } from '../../core/rate-limit/limiters';
import { validate } from '../../core/validation/validate';
import type { ReviewsService } from './reviews.service';

export function reviewsRoutes(reviews: ReviewsService, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const customer = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const customerChange = [...customer, auth.requireCsrf('customer'), limiters.messages];
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const adminChange = [...admin, auth.requireCsrf('admin')];
  const userId = (res: Response) => auth.current(res).userId;
  const actor = (req: Request, res: Response) => ({ userId: userId(res), context: auth.context(req, res) });
  const id = (req: Request) => String(req.params.id ?? '');

  // Public: only approved reviews.
  router.get('/products/:slug/reviews', limiters.publicReads, (async (req, res) => sendData(res, await reviews.ofProduct(String(req.params.slug ?? '')))) satisfies RequestHandler);
  router.get(shopPaths.reviews.featured, limiters.publicReads, (async (req, res) =>
    sendData(res, await reviews.featured(req.query.placement === 'home' ? 'home' : 'landing'))) satisfies RequestHandler);
  router.get('/reviews/:id/photos/:fileId', limiters.publicReads, (async (req, res) => {
    const found = await reviews.photo(id(req), String(req.params.fileId ?? ''));
    res.set({ 'Content-Type': found.mimeType, 'Cache-Control': 'public, max-age=300', 'Cross-Origin-Resource-Policy': 'same-site' }).send(found.body);
  }) satisfies RequestHandler);

  router.get(shopPaths.reviews.eligible, ...customer, (async (_req, res) => sendData(res, await reviews.eligible(userId(res)))) satisfies RequestHandler);
  router.post(shopPaths.reviews.root, ...customerChange, (async (req, res) =>
    sendData(res, await reviews.create(userId(res), validate(createReviewSchema, req.body), auth.context(req, res)), 201)) satisfies RequestHandler);
  router.patch('/reviews/:id', ...customerChange, (async (req, res) =>
    sendData(res, await reviews.update(userId(res), id(req), validate(updateReviewSchema, req.body), auth.context(req, res)))) satisfies RequestHandler);

  router.get(shopPaths.admin.reviews, ...admin, (async (req, res) => {
    const query = validate(adminReviewQuerySchema, req.query);
    sendList(res, await reviews.adminList(query), query.page, query.pageSize);
  }) satisfies RequestHandler);
  router.post('/admin/reviews/:id/moderate', ...adminChange, (async (req, res) =>
    sendData(res, await reviews.moderate(id(req), validate(moderateReviewSchema, req.body), actor(req, res)))) satisfies RequestHandler);
  router.patch('/admin/reviews/:id/feature', ...adminChange, (async (req, res) =>
    sendData(res, await reviews.feature(id(req), validate(featureReviewSchema, req.body), actor(req, res)))) satisfies RequestHandler);
  return router;
}
