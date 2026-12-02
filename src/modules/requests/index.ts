// requests module: custom and bulk requests, quotation versions, messages and private notes.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import { createRequestsAdmin } from './requests.admin';
import { createRequestsContext, type RequestsDeps } from './requests.context';
import { createRequestsController } from './requests.controller';
import { purgeOldPhotos } from './requests.retention';
import { requestsRoutes } from './requests.routes';
import { createRequestsService } from './requests.service';

export function createRequestsModule(deps: RequestsDeps & { auth: Auth }): {
  routes(limiters: Limiters): Router;
  /** For the worker's hourly job. */
  expireDue(now?: Date): Promise<number>;
  /** Removes the photos of requests closed before the date. */
  purgeOldPhotos(before: Date): Promise<number>;
} {
  const shared = createRequestsContext(deps);
  const controller = createRequestsController(deps.auth, createRequestsService(deps, shared), createRequestsAdmin(deps, shared));
  return { routes: (limiters) => requestsRoutes(controller, deps.auth, limiters), expireDue: (now?: Date) => shared.expireDue(undefined, now), purgeOldPhotos: (before) => purgeOldPhotos(deps, before) };
}
