/** The only file that sees every module. Modules are created and wired here. */
import type { Express } from 'express';
import { createAudit } from './core/audit/audit';
import { createAuth } from './core/auth/auth';
import type { Env } from './core/config/env';
import { createSealer } from './core/crypto/crypto';
import { createDatabase } from './core/db/database';
import { createEmailTransport, type EmailTransport } from './core/email/transport';
import { healthRoutes } from './core/health/health.routes';
import { createApp } from './core/http/app';
import { createLogger, type Logger } from './core/logger/logger';
import { QUEUES } from './core/queue/jobs';
import { createQueue } from './core/queue/queue';
import { createLimiters } from './core/rate-limit/limiters';
import { createCartModule } from './modules/cart';
import { createCatalogModule } from './modules/catalog';
import { createFilesModule } from './modules/files';
import { createLocalStorage } from './core/storage/local-storage';
import { createS3Storage } from './core/storage/s3-storage';
import type { Storage } from './core/storage/storage';
import { createInventoryModule } from './modules/inventory';
import { createRevalidateHandler } from './core/queue/revalidate-job';
import { createOrdersModule } from './modules/orders';
import { createPricingModule } from './modules/pricing';
import { createIdentityModule, type IdentityDeps } from './modules/identity';
import { createNotificationsModule } from './modules/notifications';

export interface Overrides {
  logger?: Logger;
  /** A stand-in for Google (tests). */
  googleClient?: IdentityDeps['google']['client'];
  /** A stand-in for the email server (tests). */
  emailTransport?: EmailTransport;
  /** A stand-in for the file store (tests). */
  storage?: Storage;
  /** How often the worker looks for jobs. */
  pollingIntervalSeconds?: number;
}

export function buildServices(env: Env, role: 'api' | 'worker' | 'script', overrides: Overrides = {}) {
  const logger = overrides.logger ?? createLogger(env.LOG_LEVEL);
  const database = createDatabase(env.DATABASE_URL, env.DATABASE_POOL_MAX, (code) =>
    logger.error({ errorCode: code }, 'a database connection was lost'),
  );
  const queue = createQueue({
    connectionString: env.DATABASE_URL,
    maxConnections: role === 'worker' ? 4 : 2,
    worker: role === 'worker',
    pollingIntervalSeconds: overrides.pollingIntervalSeconds,
    onError: () => logger.error('the job queue reported an error'),
  });
  const audit = createAudit();
  const secureCookies = env.NODE_ENV === 'production';
  const auth = createAuth({ csrfSecret: env.CSRF_SECRET, ipSecret: env.SESSION_SECRET, secureCookies });

  const notifications = createNotificationsModule({
    database,
    queue,
    logger,
    sealer: createSealer(env.SESSION_SECRET, 'email-job'),
  });
  const identity = createIdentityModule({
    database,
    audit,
    auth,
    logger,
    notifications: notifications.port,
    settings: {
      appBaseUrl: env.APP_BASE_URL,
      customerSessionDays: env.SESSION_TTL_CUSTOMER_DAYS,
      adminIdleMinutes: env.SESSION_IDLE_ADMIN_MINUTES,
      adminAbsoluteHours: env.SESSION_ABSOLUTE_ADMIN_HOURS,
      sessionSecret: env.SESSION_SECRET,
      secureCookies,
    },
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI,
      client: overrides.googleClient,
    },
  });
  auth.connect(identity.port);

  const localStorage =
    env.STORAGE_DRIVER === 'local' ? createLocalStorage(env.STORAGE_LOCAL_DIR, createSealer(env.SESSION_SECRET, 'local-files')) : undefined;
  const storage: Storage =
    overrides.storage ??
    localStorage ??
    createS3Storage({
      endpoint: env.S3_ENDPOINT!,
      region: env.S3_REGION,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      buckets: { public: env.S3_BUCKET_PUBLIC!, private: env.S3_BUCKET_PRIVATE! },
    });
  const files = createFilesModule({
    database,
    audit,
    auth,
    queue,
    logger,
    storage,
    localStorage: overrides.storage ? undefined : localStorage,
    publicBaseUrl: env.PUBLIC_ASSET_BASE_URL,
    maxBytes: env.UPLOAD_MAX_BYTES,
  });
  const inventory = createInventoryModule({ database, audit, auth });
  const catalog = createCatalogModule({ database, audit, auth, queue, files: files.port, inventory: inventory.port });
  const cart = createCartModule({ database, auth, catalog: catalog.port });
  const pricing = createPricingModule({ database, audit, auth, queue });

  const orders = createOrdersModule({
    database,
    audit,
    auth,
    catalog: catalog.port,
    inventory: inventory.port,
    pricing: pricing.port,
    cart: cart.port,
    identity: identity.port,
    notifications: notifications.port,
    queue,
    quoteSealer: createSealer(env.SESSION_SECRET, 'checkout-quote'),
    appBaseUrl: env.APP_BASE_URL,
    adminBaseUrl: env.ADMIN_BASE_URL,
    adminNotifyEmail: env.ADMIN_NOTIFY_EMAIL,
  });
  pricing.connect((userId, tx) => orders.port.countOrders(userId, tx));
  inventory.connect(catalog.port, orders.port);

  return {
    logger,
    database,
    queue,
    identity: identity.port,
    files: files.service,
    pricing: pricing.service,

    /** The HTTP application, with fresh request limits. */
    app(): Express {
      const limiters = createLimiters();
      return createApp({
        logger,
        production: env.NODE_ENV === 'production',
        allowedOrigins: [env.APP_BASE_URL, env.ADMIN_BASE_URL],
        trustProxy: env.TRUST_PROXY,
        open: [healthRoutes({ database: () => database.ping(), queue: () => queue.ping() })],
        rateLimit: limiters.general,
        uploads: files.uploadRoutes(),
        routers: [identity.routes(limiters), files.routes(limiters), ...files.readRoutes(limiters), catalog.routes(limiters), pricing.routes(limiters), inventory.routes(), cart.routes(limiters), orders.routes(limiters)],
      });
    },

    /** The worker's jobs. The queue must be started first. */
    async startJobs(): Promise<void> {
      await notifications.registerJobs(overrides.emailTransport ?? createEmailTransport(env, logger));
      await queue.work(QUEUES.sessionPurge, () => identity.port.purgeExpired());
      await queue.schedule(QUEUES.sessionPurge, '30 21 * * *');
      await queue.work<{ fileId: string }>(QUEUES.fileProcess, (job) => files.service.process(job.fileId));
      await queue.work(QUEUES.fileCleanup, async () => void (await files.service.cleanup()));
      await queue.schedule(QUEUES.fileCleanup, '15 22 * * *');
      await queue.work(
        QUEUES.siteRevalidate,
        createRevalidateHandler({ url: env.WEB_REVALIDATE_URL, secret: env.REVALIDATE_SECRET, logger }),
      );
    },

    async close(): Promise<void> {
      await queue.stop();
      await database.close();
    },
  };
}

export type Services = ReturnType<typeof buildServices>;
