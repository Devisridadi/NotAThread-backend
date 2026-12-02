// reviews module: eligibility, writing, moderation, featuring and product ratings.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { ReviewsPort } from '../../core/ports/reviews.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { reviewsRoutes } from './reviews.routes';
import { createReviewsService, type ReviewsDeps } from './reviews.service';

export function createReviewsModule(deps: ReviewsDeps & { auth: Auth }): { port: ReviewsPort; routes(limiters: Limiters): Router } {
  const service = createReviewsService(deps);
  return { port: service.port, routes: (limiters) => reviewsRoutes(service, deps.auth, limiters) };
}
