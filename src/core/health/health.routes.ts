import { Router } from 'express';
import { AppError } from '../errors/app-error';
import { sendData } from '../http/respond';

export interface ReadinessChecks {
  database(): Promise<void>;
  queue(): Promise<void>;
}

/** `/health`: the process is up. `/ready`: it can also reach the database and the queue. */
export function healthRoutes(checks: ReadinessChecks): Router {
  const router = Router();
  router.get('/health', (_req, res) => sendData(res, { status: 'ok' }));
  router.get('/ready', async (_req, res) => {
    const names = ['database', 'queue'] as const;
    const results = await Promise.allSettled(names.map((name) => checks[name]()));
    const failed = names.filter((_, index) => results[index]?.status === 'rejected');
    if (failed.length > 0) {
      throw new AppError(
        503,
        'INTERNAL_ERROR',
        'The service is not ready.',
        failed.map((field) => ({ field, issue: 'unavailable' })),
      );
    }
    sendData(res, { status: 'ready' });
  });
  return router;
}
