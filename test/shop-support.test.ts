/** Settings, the page-refresh call and the limits on public shop reads. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/core/config/env';
import { createLogger } from '../src/core/logger/logger';
import { createRevalidateHandler, REVALIDATE_HEADER } from '../src/core/queue/revalidate-job';
import { Browser, createHarness, type Harness } from './helpers';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/x', SESSION_SECRET: 's'.repeat(32), CSRF_SECRET: 'c'.repeat(32) };

describe('settings', () => {
  it('need every storage setting when files are kept in R2', () => {
    expect(() => loadEnv({ ...base, STORAGE_DRIVER: 'r2' })).toThrow(/S3_ENDPOINT[\s\S]*S3_BUCKET_PRIVATE/);
    const env = loadEnv({
      ...base,
      STORAGE_DRIVER: 'r2',
      S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
      S3_ACCESS_KEY_ID: 'k',
      S3_SECRET_ACCESS_KEY: 's',
      S3_BUCKET_PUBLIC: 'p',
      S3_BUCKET_PRIVATE: 'q',
    });
    expect(env).toMatchObject({ STORAGE_DRIVER: 'r2', UPLOAD_MAX_BYTES: 5 * 1024 * 1024, S3_REGION: 'auto' });
    expect(loadEnv(base)).toMatchObject({ STORAGE_DRIVER: 'local', PUBLIC_ASSET_BASE_URL: '/api/v1/assets' });
  });

  it('take the page-refresh address and secret together, or neither', () => {
    expect(() => loadEnv({ ...base, WEB_REVALIDATE_URL: 'http://localhost:3000/api/revalidate' })).toThrow(/set both/);
    expect(() => loadEnv({ ...base, REVALIDATE_SECRET: 'r'.repeat(32) })).toThrow(/set both/);
    expect(() => loadEnv({ ...base, REVALIDATE_SECRET: 'short', WEB_REVALIDATE_URL: 'http://localhost:3000/api/revalidate' })).toThrow();
  });
});

describe('the page-refresh job', () => {
  const logger = createLogger('silent');
  it('tells the web app which pages changed, with the shared secret', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const handler = createRevalidateHandler({ url: 'http://web.test/api/revalidate', secret: 'x'.repeat(32), logger, fetcher });
    await handler({ tags: ['catalog'] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://web.test/api/revalidate');
    expect((calls[0]!.init.headers as Record<string, string>)[REVALIDATE_HEADER]).toBe('x'.repeat(32));
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ tags: ['catalog'] });
  });

  it('is tried again when the web app refuses, and does nothing when it is not set up', async () => {
    const refusing = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    await expect(createRevalidateHandler({ url: 'http://web.test/x', secret: 'x'.repeat(32), logger, fetcher: refusing })({ tags: ['catalog'] })).rejects.toThrow(/401/);
    await expect(createRevalidateHandler({ logger })({ tags: ['catalog'] })).resolves.toBeUndefined();
  });
});

describe('limits', () => {
  let harness: Harness;
  beforeAll(async () => {
    harness = await createHarness();
  });
  afterAll(() => harness.close());

  it('give public shop reads their own wide limit, since the web server asks for many visitors', async () => {
    const visitor = new Browser(harness);
    let refused = 0;
    for (let index = 0; index < 330; index += 1) if ((await visitor.get('/collections')).status === 429) refused += 1;
    expect(refused).toBe(0);
    const other = new Browser(harness);
    let limited = 0;
    for (let index = 0; index < 330; index += 1) if ((await other.get('/auth/providers')).status === 429) limited += 1;
    expect(limited).toBeGreaterThan(0);
  });
});
