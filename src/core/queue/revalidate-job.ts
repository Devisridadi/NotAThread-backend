import type { Logger } from '../logger/logger';

export const REVALIDATE_HEADER = 'x-revalidate-secret';

interface Options {
  url?: string;
  secret?: string;
  logger: Logger;
  fetcher?: typeof fetch;
}

/** The worker's side of `site.revalidate`: tells `web` to drop cached pages with these tags. */
export function createRevalidateHandler({ url, secret, logger, fetcher = fetch }: Options) {
  return async (job: { tags: string[] }): Promise<void> => {
    if (!url || !secret) {
      logger.debug('no web address to refresh is set; cached pages will refresh on their own');
      return;
    }
    const response = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [REVALIDATE_HEADER]: secret },
      body: JSON.stringify({ tags: job.tags }),
      signal: AbortSignal.timeout(10_000),
    });
    // A thrown error lets the queue try again.
    if (!response.ok) throw new Error(`The web app answered ${response.status} to a refresh request.`);
  };
}
