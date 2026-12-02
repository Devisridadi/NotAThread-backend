/** Every queue and how it retries (ARCHITECTURE.md 2.8). `db:migrate` creates them. */

export const QUEUES = {
  emailSend: 'email.send',
  sessionPurge: 'session.purge',
  siteRevalidate: 'site.revalidate',
  fileProcess: 'file.process',
  fileCleanup: 'file.cleanup',
  quotationExpire: 'quotation.expire',
  receipt: 'receipt.generate',
  stockDigest: 'stock.low-digest',
  backup: 'db.backup',
  retention: 'data.retention',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface QueueSettings {
  retryLimit: number;
  retryDelay: number;
  expireInSeconds: number;
  deleteAfterSeconds: number;
}

const DAY = 24 * 60 * 60;

export const QUEUE_SETTINGS: Record<QueueName, QueueSettings> = {
  // The queue's own retries only cover a worker that stops mid-job. A failed send is scheduled again
  // by the handler, following EMAIL_RETRY_DELAYS_SECONDS.
  'email.send': { retryLimit: 3, retryDelay: 30, expireInSeconds: 120, deleteAfterSeconds: 7 * DAY },
  'session.purge': { retryLimit: 2, retryDelay: 600, expireInSeconds: 300, deleteAfterSeconds: DAY },
  'file.process': { retryLimit: 3, retryDelay: 20, expireInSeconds: 120, deleteAfterSeconds: DAY },
  'file.cleanup': { retryLimit: 2, retryDelay: 600, expireInSeconds: 600, deleteAfterSeconds: DAY },
  'quotation.expire': { retryLimit: 2, retryDelay: 600, expireInSeconds: 600, deleteAfterSeconds: DAY },
  'receipt.generate': { retryLimit: 3, retryDelay: 30, expireInSeconds: 120, deleteAfterSeconds: DAY },
  'stock.low-digest': { retryLimit: 2, retryDelay: 600, expireInSeconds: 300, deleteAfterSeconds: DAY },
  'db.backup': { retryLimit: 2, retryDelay: 1800, expireInSeconds: 3600, deleteAfterSeconds: 7 * DAY },
  'data.retention': { retryLimit: 2, retryDelay: 1800, expireInSeconds: 1800, deleteAfterSeconds: DAY },
  'site.revalidate': { retryLimit: 5, retryDelay: 30, expireInSeconds: 60, deleteAfterSeconds: DAY },
};

/** Waits before each new try after a failed send: 30 s, 2 min, 10 min, 1 h, 6 h. Then it is failed. */
export const EMAIL_RETRY_DELAYS_SECONDS: readonly number[] = [30, 120, 600, 3600, 21_600];
