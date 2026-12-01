import { randomUUID } from 'node:crypto';
import { API_PREFIX, CSRF_HEADER } from '@nat/contracts/auth';
import express, { type Express, type RequestHandler, type Router } from 'express';
import helmet from 'helmet';
import { AppError, csrfInvalid } from '../errors/app-error';
import { errorHandler, notFoundHandler } from '../errors/error-handlers';
import type { Logger } from '../logger/logger';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const BODY_LIMIT = '100kb';

interface AppOptions {
  logger: Logger;
  /** The web and admin addresses: the only pages that may call the API from a browser. */
  allowedOrigins: string[];
  trustProxy: string;
  production: boolean;
  /** Routes that answer without the request limit, such as health checks. */
  open: Router[];
  rateLimit: RequestHandler;
  /** Routes that take a body that is not JSON (signed uploads). They are limited like the rest. */
  uploads?: Router[];
  routers: Router[];
}

const trustSetting = (value: string): number | boolean | string => {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === 'false') return false;
  return value;
};

const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('x-request-id');
  const id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.set('X-Request-Id', id);
  next();
};

/** One line per request. The query string is left out: it can carry codes and tokens. */
const requestLog =
  (logger: Logger): RequestHandler =>
  (req, res, next) => {
    const started = process.hrtime.bigint();
    const path = req.path;
    res.on('finish', () => {
      logger.info(
        {
          requestId: res.locals.requestId as string,
          method: req.method,
          path,
          status: res.statusCode,
          ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
        },
        'request',
      );
    });
    next();
  };

/** Browser calls from other sites are refused; the allowed origins get the CORS headers. */
function originCheck(allowed: Set<string>): RequestHandler {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!origin) return next();
    res.vary('Origin');
    if (!allowed.has(origin)) {
      if (!SAFE_METHODS.has(req.method)) throw csrfInvalid();
      return next();
    }
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      res.set('Access-Control-Allow-Headers', `Content-Type, ${CSRF_HEADER}, Idempotency-Key, X-Request-Id`);
      res.set('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}

/** The API speaks JSON only, so a form posted from another page is never read. */
const jsonOnly: RequestHandler = (req, _res, next) => {
  const hasBody = Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding') !== undefined;
  if (hasBody && !req.is('application/json')) {
    throw new AppError(415, 'VALIDATION_ERROR', 'Send the request as JSON.');
  }
  next();
};

export function createApp(options: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustSetting(options.trustProxy));

  app.use(requestId);
  app.use(requestLog(options.logger));
  app.use(
    helmet({
      // The API returns data only: it may load nothing and may not be framed.
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: options.production,
    }),
  );
  // Answers depend on who asks: nothing may keep a copy.
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(originCheck(new Set(options.allowedOrigins.map((value) => new URL(value).origin))));

  for (const router of options.open) app.use(API_PREFIX, router);

  app.use(options.rateLimit);
  for (const router of options.uploads ?? []) app.use(API_PREFIX, router);
  app.use(jsonOnly);
  app.use(express.json({ limit: BODY_LIMIT }));

  for (const router of options.routers) app.use(API_PREFIX, router);

  app.use(notFoundHandler);
  app.use(errorHandler(options.logger));
  return app;
}
