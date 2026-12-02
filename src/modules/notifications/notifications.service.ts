/**
 * Email delivery. A request is recorded and queued inside the caller's transaction; the worker sends
 * it and keeps the delivery log. The job holds the message facts encrypted, because they can include
 * a password reset link.
 */
import type { Sealer } from '../../core/crypto/crypto';
import type { Database, Tx } from '../../core/db/database';
import { conflict, notFound } from '../../core/errors/app-error';
import type { EmailTransport } from '../../core/email/transport';
import { scrub, type Logger } from '../../core/logger/logger';
import type { EmailContent, NotificationsPort } from '../../core/ports/notifications.port';
import { EMAIL_RETRY_DELAYS_SECONDS, QUEUES } from '../../core/queue/jobs';
import type { Queue } from '../../core/queue/queue';
import type { Notification } from '@nat/contracts/entities';
import type { EmailLogEntry, EmailStatus } from '@nat/contracts/notifications';
import * as repository from './notifications.repository';
import { render, subjectFor } from './notifications.templates';

/** Long enough for the retries and for the admin to send a failed one again. */
const KEEP_PAYLOAD_SECONDS = 30 * 24 * 60 * 60;

export interface EmailJob {
  deliveryId: string;
  sealed: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toNotification = (row: repository.NotificationRow): Notification => ({
  id: row.id,
  type: row.type,
  title: row.title,
  body: row.body,
  linkPath: row.linkPath,
  readAt: row.readAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

const mask = (email: string) => {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, Math.min(3, Math.max(1, name.length - 1)))}•••@${domain}`;
};

const toEntry = (row: repository.DeliveryRow): EmailLogEntry => ({
  id: row.id,
  at: row.createdAt.toISOString(),
  template: row.template,
  to: mask(row.toEmail),
  subject: row.subject,
  status: row.status,
  attempts: row.attempts,
  error: row.lastError,
  relatedRef: /NAT-(ORD|CUS)-\d{6,}/.exec(row.subject)?.[0] ?? null,
  canRetry: (row.status === 'failed' || row.status === 'bounced') && row.sealedPayload !== null,
});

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
      subject: subjectFor(request),
      relatedEntityType: request.relatedEntityType,
      relatedEntityId: request.relatedEntityId,
    });
    const content = { template: request.template, data: request.data } as EmailContent;
    const job: EmailJob = { deliveryId, sealed: sealer.seal(content, KEEP_PAYLOAD_SECONDS) };
    await repository.updateDelivery(tx.db, deliveryId, { sealedPayload: job.sealed });
    await queue.send(QUEUES.emailSend, job, { tx });
  };

  const notify: NotificationsPort['notify'] = (tx, request) => repository.insertNotification(tx.db, request);

  async function deliver(job: EmailJob, transport: EmailTransport): Promise<void> {
    const delivery = await repository.findDelivery(database.db, job.deliveryId);
    // Already sent or given up: a repeated job does nothing.
    if (!delivery || delivery.status !== 'queued') return;

    const give = (lastError: string) =>
      repository.updateDelivery(database.db, delivery.id, { status: 'failed', lastError });
    const content = sealer.open<EmailContent>(job.sealed);
    if (!content) return give('The queued message could not be read.');
    if ('expiresAt' in content.data && Date.parse(content.data.expiresAt) <= Date.now()) return give('The link ran out before the email could be sent.');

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
      sealedPayload: null,
      sentAt: new Date(),
    });
    logger.info({ deliveryId: delivery.id, template: delivery.template }, 'email sent');
  }

  /** An email that did not arrive can be sent again, as long as its words are still kept and its link still works. */
  async function retry(id: string, record: (tx: Tx, row: { id: string; template: string }) => Promise<void>): Promise<EmailLogEntry> {
    if (!UUID.test(id)) throw notFound('That email was not found.');
    return database.withTx(async (tx) => {
      const delivery = await repository.lockDelivery(tx.db, id);
      if (!delivery) throw notFound('That email was not found.');
      if (delivery.status !== 'failed' && delivery.status !== 'bounced') throw conflict('Only an email that failed can be sent again.');
      const content = sealer.open<EmailContent>(delivery.sealedPayload ?? undefined);
      if (!content) throw conflict('The words of this email are no longer kept, so it cannot be sent again.');
      if ('expiresAt' in content.data && Date.parse(content.data.expiresAt) <= Date.now()) throw conflict('The link in this email has run out. Ask for a new one.');
      await repository.updateDelivery(tx.db, id, { status: 'queued', lastError: null });
      await queue.send(QUEUES.emailSend, { deliveryId: id, sealed: delivery.sealedPayload! } satisfies EmailJob, { tx });
      await record(tx, delivery);
      return toEntry((await repository.findDelivery(tx.db, id))!);
    });
  }

  return {
    queueEmail,
    notify,
    deliver,
    retry,
    async list(userId: string, page: number, pageSize: number) {
      const { rows, total } = await repository.pageNotifications(database.db, userId, page, pageSize);
      return { items: rows.map(toNotification), total };
    },
    unread: (userId: string) => repository.countUnread(database.db, userId),
    markAllRead: (userId: string) => repository.markAllRead(database.db, userId),
    async markRead(userId: string, id: string) {
      if (!UUID.test(id) || !(await repository.markRead(database.db, userId, id))) throw notFound('That notification was not found.');
    },
    async deliveries(status: EmailStatus | undefined, page: number, pageSize: number) {
      const { rows, total } = await repository.pageDeliveries(database.db, status, page, pageSize);
      return { items: rows.map(toEntry), total };
    },
  };
}
