import { PgBoss } from 'pg-boss';
import type { Tx } from '../db/database';
import { QUEUE_SETTINGS, QUEUES, type QueueName } from './jobs';

export const QUEUE_SCHEMA = 'pgboss';

export interface SendOptions {
  startAfterSeconds?: number;
  /** Adds the job inside this transaction: it exists only if the transaction commits. */
  tx?: Tx;
}

export interface Queue {
  start(): Promise<void>;
  stop(): Promise<void>;
  send(name: QueueName, data: object, options?: SendOptions): Promise<void>;
  /** One job at a time. A thrown error lets the queue try the job again. */
  work<T extends object>(name: QueueName, handler: (data: T) => Promise<void>): Promise<void>;
  /** Runs `name` on a cron schedule (UTC). */
  schedule(name: QueueName, cron: string): Promise<void>;
  ping(): Promise<void>;
}

interface QueueOptions {
  connectionString: string;
  maxConnections: number;
  /** True in the worker: it does the queue's housekeeping and runs schedules. */
  worker: boolean;
  pollingIntervalSeconds?: number;
  onError: (message: string) => void;
}

/** pg-boss on the application database (D3). The tables are installed by `db:migrate`. */
export function createQueue(options: QueueOptions): Queue {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    max: options.maxConnections,
    schema: QUEUE_SCHEMA,
    // The app role may not change the database structure.
    migrate: false,
    createSchema: false,
    reindex: false,
    supervise: options.worker,
    schedule: options.worker,
  });
  boss.on('error', (error) => options.onError(error.message));
  let started = false;

  return {
    async start() {
      await boss.start();
      started = true;
    },
    async stop() {
      if (!started) return;
      started = false;
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
    async send(name, data, { startAfterSeconds, tx } = {}) {
      const id = await boss.send(name, data, {
        ...(startAfterSeconds ? { startAfter: startAfterSeconds } : {}),
        ...(tx ? { db: { executeSql: (text: string, values?: unknown[]) => tx.query(text, values) } } : {}),
      });
      if (!id) throw new Error(`The job for ${name} was not queued.`);
    },
    async work(name, handler) {
      await boss.work(name, { pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 }, async (jobs) => {
        for (const job of jobs) await handler(job.data as never);
      });
    },
    async schedule(name, cron) {
      await boss.schedule(name, cron);
    },
    async ping() {
      if (!started) throw new Error('The queue is not started.');
      await boss.getQueue(QUEUES.emailSend);
    },
  };
}

/** Installs or updates the queue tables and queues. Run as the database owner. */
export async function installQueue(ownerConnectionString: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: ownerConnectionString,
    max: 2,
    schema: QUEUE_SCHEMA,
    supervise: false,
    schedule: false,
  });
  boss.on('error', () => undefined);
  await boss.start();
  try {
    for (const name of Object.values(QUEUES)) {
      await boss.createQueue(name, QUEUE_SETTINGS[name]);
      await boss.updateQueue(name, QUEUE_SETTINGS[name]);
    }
  } finally {
    await boss.stop({ graceful: true, timeout: 10_000 });
  }
}
