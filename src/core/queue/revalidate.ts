import type { Tx } from '../db/database';
import { QUEUES } from './jobs';
import type { Queue } from './queue';

/** Cache tags of pages in `web` that show shop data. */
export type RevalidateTag = 'catalog' | 'offers' | 'content' | 'reviews';

/** Asks the worker, inside the caller's transaction, to refresh cached pages once the change is saved. */
export const queueRevalidate = (queue: Queue, tx: Tx, tags: RevalidateTag[]) =>
  queue.send(QUEUES.siteRevalidate, { tags }, { tx });
