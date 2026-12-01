// notifications module: email rendering, queueing and the delivery log. In-app notifications come later.
import type { Sealer } from '../../core/crypto/crypto';
import type { Database } from '../../core/db/database';
import type { EmailTransport } from '../../core/email/transport';
import type { Logger } from '../../core/logger/logger';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import { QUEUES } from '../../core/queue/jobs';
import type { Queue } from '../../core/queue/queue';
import { createNotificationsPort } from './notifications.port';
import { createNotificationsService, type EmailJob } from './notifications.service';

export interface NotificationsDeps {
  database: Database;
  queue: Queue;
  sealer: Sealer;
  logger: Logger;
}

export function createNotificationsModule(deps: NotificationsDeps): {
  port: NotificationsPort;
  /** For the worker: sends queued emails through this transport. */
  registerJobs(transport: EmailTransport): Promise<void>;
} {
  const service = createNotificationsService(deps);
  return {
    port: createNotificationsPort(service),
    registerJobs: (transport) =>
      deps.queue.work<EmailJob>(QUEUES.emailSend, (job) => service.deliver(job, transport)),
  };
}
