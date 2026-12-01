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
import { createIdentityModule, type IdentityDeps } from './modules/identity';
import { createNotificationsModule } from './modules/notifications';

export interface Overrides {
  logger?: Logger;
  /** A stand-in for Google (tests). */
  googleClient?: IdentityDeps['google']['client'];
  /** A stand-in for the email server (tests). */
  emailTransport?: EmailTransport;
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

  return {
    logger,
    database,
    queue,
    identity: identity.port,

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
        routers: [identity.routes(limiters)],
      });
    },

    /** The worker's jobs. The queue must be started first. */
    async startJobs(): Promise<void> {
      await notifications.registerJobs(overrides.emailTransport ?? createEmailTransport(env, logger));
      await queue.work(QUEUES.sessionPurge, () => identity.port.purgeExpired());
      await queue.schedule(QUEUES.sessionPurge, '30 21 * * *');
    },

    async close(): Promise<void> {
      await queue.stop();
      await database.close();
    },
  };
}

export type Services = ReturnType<typeof buildServices>;
