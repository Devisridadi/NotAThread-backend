// notifications module: email rendering, queueing, the delivery log and customer notifications.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Sealer } from '../../core/crypto/crypto';
import type { Database } from '../../core/db/database';
import type { EmailTransport } from '../../core/email/transport';
import type { Logger } from '../../core/logger/logger';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import { QUEUES } from '../../core/queue/jobs';
import type { Queue } from '../../core/queue/queue';
import { createNotificationsPort } from './notifications.port';
import { notificationsRoutes } from './notifications.routes';
import { createNotificationsService, type EmailJob } from './notifications.service';

export interface NotificationsDeps {
  database: Database;
  queue: Queue;
  sealer: Sealer;
  logger: Logger;
  audit: Audit;
  auth: Auth;
}

export function createNotificationsModule(deps: NotificationsDeps): {
  port: NotificationsPort;
  routes(): Router;
  /** For the worker: sends queued emails through this transport. */
  registerJobs(transport: EmailTransport): Promise<void>;
} {
  const service = createNotificationsService(deps);
  return {
    port: createNotificationsPort(service),
    routes: () => notificationsRoutes(deps, service),
    registerJobs: (transport) => deps.queue.work<EmailJob>(QUEUES.emailSend, (job) => service.deliver(job, transport)),
  };
}
