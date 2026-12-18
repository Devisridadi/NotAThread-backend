/** The only file that sees every module. Modules are created and wired here. */
import type { Express } from 'express';
import { createAudit } from './core/audit/audit';
import { backupToStorage } from './core/backup/backup';
import { createAuth } from './core/auth/auth';
import type { Env } from './core/config/env';
import { createSealer } from './core/crypto/crypto';
import { createDatabase } from './core/db/database';
import { createEmailTransport, type EmailTransport } from './core/email/transport';
import { healthRoutes } from './core/health/health.routes';
import { createApp } from './core/http/app';
import { createLogger, describeError, type Logger } from './core/logger/logger';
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
import { createRequestsModule } from './modules/requests';
import { createReviewsModule } from './modules/reviews';
import { createContentModule } from './modules/content';
import { createReportingModule } from './modules/reporting';
import type { ReviewsPort } from './core/ports/reviews.port';
import type { CatalogPort } from './core/ports/catalog.port';
import { createPaymentsModule } from './modules/payments';
import type { AlertsPort } from './core/ports/alerts.port';
import { createIdentityModule, type IdentityDeps } from './modules/identity';
import { createNotificationsModule } from './modules/notifications';

/** How long contact messages and the photos of closed requests are kept (privacy policy). */
const RETENTION_YEARS = 2;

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
  // On a host with no separate worker the API also runs the jobs (RUN_JOBS_IN_API).
  const runsJobs = role === 'worker' || (role === 'api' && env.RUN_JOBS_IN_API);
  const queue = createQueue({
    connectionString: env.DATABASE_URL,
    maxConnections: runsJobs ? 4 : 2,
    worker: runsJobs,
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
    audit,
    auth,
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
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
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

  const later: { reviews?: ReviewsPort } = {};
  const content = createContentModule({
    database,
    audit,
    auth,
    queue,
    files: files.port,
    catalog: (): CatalogPort => catalog.port,
    reviews: () => later.reviews!,
    notifications: notifications.port,
    fallbackNotifyEmail: env.ADMIN_NOTIFY_EMAIL,
    adminBaseUrl: env.ADMIN_BASE_URL,
  });
  const alerts: AlertsPort = content.alerts;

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
    storage,
    quoteSealer: createSealer(env.SESSION_SECRET, 'checkout-quote'),
    appBaseUrl: env.APP_BASE_URL,
    adminBaseUrl: env.ADMIN_BASE_URL,
    alerts,
  });
  const payments = createPaymentsModule({
    database,
    audit,
    auth,
    orders: orders.port,
    identity: identity.port,
    notifications: notifications.port,
    appBaseUrl: env.APP_BASE_URL,
  });
  orders.connect(payments.port);

  const reviews = createReviewsModule({
    database,
    audit,
    auth,
    queue,
    catalog: catalog.port,
    files: files.port,
    identity: identity.port,
    orders: orders.port,
    notifications: notifications.port,
    alerts,
    adminBaseUrl: env.ADMIN_BASE_URL,
  });

  later.reviews = reviews.port;

  const requests = createRequestsModule({
    database,
    audit,
    auth,
    catalog: catalog.port,
    files: files.port,
    identity: identity.port,
    orders: orders.port,
    notifications: notifications.port,
    alerts,
    appBaseUrl: env.APP_BASE_URL,
    adminBaseUrl: env.ADMIN_BASE_URL,
  });
  pricing.connect((userId, tx) => orders.port.countOrders(userId, tx));
  inventory.connect(catalog.port, orders.port);

  /** One email a day listing what is low, when there is anything and the alert is on. */
  async function sendStockDigest(): Promise<boolean> {
    const to = await alerts.adminEmail('lowStock');
    const lines = to ? await inventory.port.lowStock() : [];
    if (!to || lines.length === 0) return false;
    await database.withTx((tx) =>
      notifications.port.queueEmail(tx, {
        template: 'low_stock_admin',
        to,
        data: { subject: `Low stock: ${lines.length} to look at`, lines: lines.slice(0, 50), linkUrl: new URL('/inventory', env.ADMIN_BASE_URL).toString(), linkLabel: 'Open inventory' },
        relatedEntityType: 'stock',
        relatedEntityId: 'daily',
      }),
    );
    return true;
  }

  /** The nightly database copy. A failure is told to the shop by email, then tried again. */
  async function backUp(now?: Date) {
    try {
      const result = await backupToStorage({ databaseUrl: env.DATABASE_URL, storage, binDir: env.PG_BIN_DIR, now });
      logger.info({ key: result.key, bytes: result.bytes, removed: result.removed }, 'the database was backed up');
      return result;
    } catch (error) {
      logger.error({ error: describeError(error) }, 'the database backup failed');
      const to = await alerts.adminEmail('system');
      if (to) {
        await database.withTx((tx) =>
          notifications.port.queueEmail(tx, {
            template: 'backup_failed_admin',
            to,
            data: { subject: 'The database backup failed', lines: ['Last night’s backup did not finish. It is tried again twice.', 'If this email repeats, check the worker log and docs/backups.md.'] },
            relatedEntityType: 'system',
            relatedEntityId: 'backup',
          }),
        );
      }
      throw error;
    }
  }

  /** What the privacy policy says about keeping contact messages and request photos. */
  async function applyRetention(now = new Date()) {
    const before = new Date(now);
    before.setUTCFullYear(before.getUTCFullYear() - RETENTION_YEARS);
    const result = { enquiries: await content.purgeOldEnquiries(before), photos: await requests.purgeOldPhotos(before) };
    logger.info(result, 'old records were removed');
    return result;
  }

  return {
    backUp,
    applyRetention,
    storage,
    sendStockDigest,
    generateReceipt: orders.generateReceipt,
    logger,
    database,
    queue,
    identity: identity.port,
    files: files.service,
    pricing: pricing.service,
    expireQuotations: (now?: Date) => requests.expireDue(now),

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
        routers: [identity.routes(limiters), files.routes(limiters), ...files.readRoutes(limiters), catalog.routes(limiters), pricing.routes(limiters), inventory.routes(), cart.routes(limiters), orders.routes(limiters), requests.routes(limiters), payments.routes(), notifications.routes(), reviews.routes(limiters), content.routes(limiters), createReportingModule({ database, auth }).routes()],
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
      await queue.work(QUEUES.quotationExpire, async () => void (await requests.expireDue()));
      await queue.schedule(QUEUES.quotationExpire, '5 * * * *');
      await queue.work<{ orderId: string }>(QUEUES.receipt, (job) => orders.generateReceipt(job.orderId));
      await queue.work(QUEUES.stockDigest, async () => void (await sendStockDigest()));
      // 8 in the morning in India.
      await queue.schedule(QUEUES.stockDigest, '30 2 * * *');
      await queue.work(QUEUES.retention, async () => void (await applyRetention()));
      await queue.schedule(QUEUES.retention, '0 21 * * *');
      if (env.BACKUP_ENABLED) {
        await queue.work(QUEUES.backup, async () => void (await backUp()));
        // 2 in the morning in India.
        await queue.schedule(QUEUES.backup, '30 20 * * *');
      }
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
