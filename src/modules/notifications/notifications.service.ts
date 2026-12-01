/**
 * Email delivery. A request is recorded and queued inside the caller's transaction; the worker sends
 * it and keeps the delivery log. The job holds the message facts encrypted, because they can include
 * a password reset link.
 */
import type { Sealer } from '../../core/crypto/crypto';
import type { Database } from '../../core/db/database';
import type { EmailTransport } from '../../core/email/transport';
import { scrub, type Logger } from '../../core/logger/logger';
import type { EmailRequest, NotificationsPort } from '../../core/ports/notifications.port';
import { EMAIL_RETRY_DELAYS_SECONDS, QUEUES } from '../../core/queue/jobs';
import type { Queue } from '../../core/queue/queue';
import * as repository from './notifications.repository';
import { render, subjectOf } from './notifications.templates';

const KEEP_PAYLOAD_SECONDS = 2 * 24 * 60 * 60;

export interface EmailJob {
  deliveryId: string;
  sealed: string;
}

type EmailContent = Pick<EmailRequest, 'template' | 'data'>;

interface Deps {
  database: Database;
  queue: Queue;
  sealer: Sealer;
  logger: Logger;
}

export function createNotificationsService({ database, queue, sealer, logger }: Deps) {
  const queueEmail: NotificationsPort['queueEmail'] = async (tx, request) => {
    const deliveryId = await repository.insertDelivery(tx.db, {
      template: request.template,
      toEmail: request.to,
      subject: subjectOf[request.template],
      relatedEntityType: request.relatedEntityType,
      relatedEntityId: request.relatedEntityId,
    });
    const content: EmailContent = { template: request.template, data: request.data };
    const job: EmailJob = { deliveryId, sealed: sealer.seal(content, KEEP_PAYLOAD_SECONDS) };
    await queue.send(QUEUES.emailSend, job, { tx });
  };

  async function deliver(job: EmailJob, transport: EmailTransport): Promise<void> {
    const delivery = await repository.findDelivery(database.db, job.deliveryId);
    // Already sent or given up: a repeated job does nothing.
    if (!delivery || delivery.status !== 'queued') return;

    const give = (lastError: string) =>
      repository.updateDelivery(database.db, delivery.id, { status: 'failed', lastError });
    const content = sealer.open<EmailContent>(job.sealed);
    if (!content) return give('The queued message could not be read.');
    if (Date.parse(content.data.expiresAt) <= Date.now()) return give('The link ran out before the email could be sent.');

    const attempts = delivery.attempts + 1;
    try {
      await transport.send({ to: delivery.toEmail, ...render(content) });
    } catch (error) {
      const delay = EMAIL_RETRY_DELAYS_SECONDS[attempts - 1];
      const lastError = scrub(error instanceof Error ? error.message : 'The email could not be sent.');
      await database.withTx(async (tx) => {
        await repository.updateDelivery(tx.db, delivery.id, {
          attempts,
          lastError,
          status: delay === undefined ? 'failed' : 'queued',
        });
        if (delay !== undefined) await queue.send(QUEUES.emailSend, job, { tx, startAfterSeconds: delay });
      });
      logger.warn({ deliveryId: delivery.id, attempts, willRetry: delay !== undefined }, 'email was not sent');
      return;
    }
    await repository.updateDelivery(database.db, delivery.id, {
      status: 'sent',
      attempts,
      lastError: null,
      sentAt: new Date(),
    });
    logger.info({ deliveryId: delivery.id, template: delivery.template }, 'email sent');
  }

  return { queueEmail, deliver };
}
