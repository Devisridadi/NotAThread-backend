import { randomUUID } from 'node:crypto';
import express, { type Express, type Router } from 'express';
import { errorHandler, notFoundHandler } from '../errors/error-handlers';

export function createApp(routers: Router[]): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
    res.locals.requestId = requestId;
    res.set('X-Request-Id', requestId);
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  for (const router of routers) app.use('/api/v1', router);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
