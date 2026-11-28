import { Router } from 'express';

/** Liveness only. /ready (database and queue) is added with core/db. */
export function healthRoutes(): Router {
  const router = Router();
  router.get('/health', (_req, res) => {
    res.json({ data: { status: 'ok' }, meta: { requestId: res.locals.requestId as string } });
  });
  return router;
}
