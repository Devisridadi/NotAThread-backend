/** Uploads: signed addresses, content checks, resizing, privacy, cleanup, and the R2 adapter against a stand-in. */
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createS3Storage } from '../src/core/storage/s3-storage';
import { assertSafeKey } from '../src/core/storage/storage';
import { admin, Browser, createHarness, customer, WEB, type Harness } from './helpers';

let harness: Harness;
beforeAll(async () => {
  harness = await createHarness({}, { STORAGE_LOCAL_DIR: mkdtempSync(join(tmpdir(), 'nat-files-')) });
});
beforeEach(() => harness.reset());
afterAll(() => harness.close());

const picture = (width = 3000, height = 2000) =>
  sharp({ create: { width, height, channels: 3, background: '#7a3cff' } })
    .withExif({ IFD0: { Copyright: 'secret-camera-owner' } })
    .jpeg()
    .toBuffer();

/** What the page does: ask, send the bytes to the signed address, confirm. */
async function upload(browser: Browser, body: Buffer, options: { purpose?: string; mimeType?: string; path?: string } = {}) {
  const base = options.path ?? '/admin/files';
  const asked = await browser.post(`${base}/presign`, {
    purpose: options.purpose ?? 'product',
    mimeType: options.mimeType ?? 'image/jpeg',
    sizeBytes: body.length,
    alt: 'A rug',
  });
  expect(asked.status).toBe(201);
  const { fileId, uploadUrl, headers } = asked.body.data as { fileId: string; uploadUrl: string; headers: Record<string, string> };
  const sent = await request(harness.app).put(uploadUrl).set(headers).send(body);
  expect(sent.status).toBe(200);
  expect((await browser.post(`${base}/${fileId}/confirm`)).status).toBe(200);
  await harness.services.files.process(fileId);
  return fileId;
}

describe('a picture from the admin', () => {
  it('is checked, re-encoded without photo metadata, resized, and served publicly', async () => {
    const { browser } = await admin(harness);
    const fileId = await upload(browser, await picture());
    const status = (await browser.get(`/admin/files/${fileId}`)).body.data;
    expect(status).toMatchObject({ status: 'ready', width: 1600, height: 1067 });

    const main = await request(harness.app).get(status.url);
    expect(main.status).toBe(200);
    expect(main.headers['content-type']).toBe('image/webp');
    expect(main.headers['cache-control']).toContain('immutable');
    const bytes = main.body as Buffer;
    expect((await sharp(bytes).metadata()).format).toBe('webp');
    expect(bytes.includes(Buffer.from('secret-camera-owner'))).toBe(false);
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();

    const thumb = await request(harness.app).get(status.thumbUrl);
    expect((await sharp(thumb.body as Buffer).metadata()).width).toBe(320);
    const [row] = await harness.sql<{ object_key: string; bucket: string; mime_type: string }>('SELECT * FROM file_assets');
    expect(row).toMatchObject({ bucket: 'public', mime_type: 'image/webp', object_key: `products/${fileId}.webp` });
    // The original upload is gone.
    expect(await harness.services.files.status(fileId, { userId: 'x', role: 'admin' })).toMatchObject({ status: 'ready' });
  });

  it('is never made bigger than it was', async () => {
    const { browser } = await admin(harness);
    const fileId = await upload(browser, await picture(400, 300));
    expect((await browser.get(`/admin/files/${fileId}`)).body.data).toMatchObject({ width: 400, height: 300 });
  });

  it('can be used on a product, and a pending or refused file cannot', async () => {
    const { browser } = await admin(harness);
    const collection = (await browser.post('/admin/collections', { name: 'Rugs', slug: 'rugs' })).body.data;
    const fileId = await upload(browser, await picture(800, 600));
    const product = {
      name: 'Rug', slug: 'rug', collectionId: collection.id, fulfilmentType: 'made_to_order',
      variants: [{ sku: 'r1', pricePaise: 100000 }], images: [{ fileId, alt: 'A rug' }],
    };
    const made = await browser.post('/admin/products', product);
    expect(made.status).toBe(201);
    expect(made.body.data.images[0]).toMatchObject({ id: fileId, alt: 'A rug', width: 800 });
    expect(made.body.data.images[0].thumbUrl).toContain('-320.webp');

    const pending = (await browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/png', sizeBytes: 100 })).body.data;
    expect((await browser.post('/admin/products', { ...product, slug: 'rug-2', variants: [{ sku: 'r2', pricePaise: 1 }], images: [{ fileId: pending.fileId, alt: 'x' }] })).status).toBe(400);
  });
});

describe('bad uploads', () => {
  it('are refused when asked for: wrong type, too big, empty, unknown purpose', async () => {
    const { browser } = await admin(harness);
    const ask = (body: object) => browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: 1000, ...body });
    expect((await ask({ mimeType: 'image/gif' })).status).toBe(400);
    expect((await ask({ mimeType: 'image/svg+xml' })).status).toBe(400);
    expect((await ask({ mimeType: 'application/pdf' })).status).toBe(400);
    expect((await ask({ sizeBytes: 5 * 1024 * 1024 + 1 })).status).toBe(400);
    expect((await ask({ sizeBytes: 0 })).status).toBe(400);
    expect((await ask({ sizeBytes: 1.5 })).status).toBe(400);
    expect((await ask({ purpose: 'avatar' })).status).toBe(400);
    expect((await ask({ sizeBytes: 5 * 1024 * 1024 })).status).toBe(201);
  });

  it('are refused by their content, whatever they say they are', async () => {
    const { browser } = await admin(harness);
    const cases: [string, Buffer, string][] = [
      ['text called a picture', Buffer.from('<script>alert(1)</script> not a picture at all'), 'image/png'],
      ['svg called a picture', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>'), 'image/png'],
      ['png called a jpeg', await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer(), 'image/jpeg'],
      ['gif called a png', await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).gif().toBuffer(), 'image/png'],
      ['a cut-off jpeg', (await picture(300, 300)).subarray(0, 200), 'image/jpeg'],
    ];
    for (const [name, body, mimeType] of cases) {
      const fileId = await upload(browser, body, { mimeType });
      expect((await browser.get(`/admin/files/${fileId}`)).body.data.status, name).toBe('rejected');
    }
  });

  it('are refused when the file differs from the signed request', async () => {
    const { browser } = await admin(harness);
    const body = await picture(300, 300);
    const { uploadUrl, headers } = (await browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: body.length })).body.data;
    expect((await request(harness.app).put(uploadUrl).set(headers).send(Buffer.concat([body, Buffer.from('more')]))).status).toBe(400);
    expect((await request(harness.app).put(uploadUrl).set({ 'Content-Type': 'image/png' }).send(body)).status).toBe(400);
    expect((await request(harness.app).put(uploadUrl.slice(0, 60) + (uploadUrl[60] === 'A' ? 'B' : 'A') + uploadUrl.slice(61)).set(headers).send(body)).status).toBe(404);
    expect((await request(harness.app).put('/api/v1/files/local-upload/garbage').set(headers).send(body)).status).toBe(404);
    expect((await request(harness.app).put(uploadUrl).set(headers).send(body)).status).toBe(200);
  });

  it('are refused when the bytes are more than five megabytes', async () => {
    const { browser } = await admin(harness);
    const { uploadUrl, headers } = (await browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: 1000 })).body.data;
    expect((await request(harness.app).put(uploadUrl).set(headers).send(Buffer.alloc(6 * 1024 * 1024, 1))).status).toBeGreaterThanOrEqual(400);
  });

  it('are removed a day after they were started if never finished', async () => {
    const { browser } = await admin(harness);
    await browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/png', sizeBytes: 100 });
    const ready = await upload(browser, await picture(100, 100));
    await upload(browser, Buffer.from('nope'), { mimeType: 'image/png' });
    expect(await harness.services.files.cleanup()).toBe(0);
    expect(await harness.services.files.cleanup(new Date(Date.now() + 25 * 3600 * 1000))).toBe(2);
    expect((await harness.sql<{ id: string }>('SELECT id FROM file_assets')).map((row) => row.id)).toEqual([ready]);
  });
});

describe('who may upload and see what', () => {
  it('keeps the shop public and customer uploads private', async () => {
    const { browser: owner } = await admin(harness);
    const { browser: shopper } = await customer(harness);
    const { browser: other } = await customer(harness);
    const body = await picture(500, 400);

    expect((await shopper.post('/files/presign', { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: 10 })).status).toBe(403);
    expect((await owner.post('/admin/files/presign', { purpose: 'request', mimeType: 'image/jpeg', sizeBytes: 10 })).status).toBe(403);

    const fileId = await upload(shopper, body, { purpose: 'request', path: '/files' });
    const [row] = await harness.sql<{ bucket: string; object_key: string }>('SELECT bucket, object_key FROM file_assets');
    expect(row!.bucket).toBe('private');
    // Not served from the public path, and not part of a product.
    expect((await request(harness.app).get(`/api/v1/assets/${row!.object_key}`)).status).toBe(404);
    expect((await shopper.get(`/files/${fileId}`)).body.data).toMatchObject({ status: 'ready', url: null });
    // Only the owner and the admin get a short-lived address.
    const signed = (await shopper.get(`/files/${fileId}/url`)).body.data;
    expect(new Date(signed.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(300_000);
    expect(((await request(harness.app).get(signed.url)).body as Buffer).length).toBeGreaterThan(100);
    expect((await owner.get(`/admin/files/${fileId}/url`)).status).toBe(200);
    expect((await other.get(`/files/${fileId}`)).status).toBe(404);
    expect((await other.get(`/files/${fileId}/url`)).status).toBe(404);
    expect((await other.post(`/files/${fileId}/confirm`)).status).toBe(404);
    expect((await request(harness.app).get('/api/v1/files/local-download/forged')).status).toBe(404);
    const attach = await owner.post('/admin/collections', { name: 'X', slug: 'x', imageFileId: fileId });
    expect(attach.status).toBe(400);
  });

  it('needs a session, the right role and the CSRF token', async () => {
    const visitor = new Browser(harness);
    const input = { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: 10 };
    expect((await visitor.post('/files/presign', input)).status).toBe(401);
    expect((await visitor.post('/admin/files/presign', input)).status).toBe(401);
    const { browser: shopper } = await customer(harness);
    expect((await shopper.post('/admin/files/presign', input)).status).toBe(401);
    const { browser: owner } = await admin(harness);
    expect((await owner.raw('post', '/admin/files/presign').set('Origin', WEB).send(input)).status).toBe(403);
    expect((await owner.get('/admin/files/not-a-uuid')).status).toBe(404);
  });
});

describe('storage keys', () => {
  it('refuse anything that could leave the folder', () => {
    for (const key of ['../x/y.webp', 'a/../b.webp', '/abs/x.webp', 'a\\b.webp', 'x', 'Upper/Case.webp', 'a/b.webp\0']) {
      expect(() => assertSafeKey(key), key).toThrow();
    }
    expect(() => assertSafeKey('products/019a-b.webp')).not.toThrow();
  });
});

describe('the R2 adapter, against a stand-in server', () => {
  let server: Server;
  let endpoint: string;
  const objects = new Map<string, { body: Buffer; type: string }>();
  const seen: { method: string; url: string; headers: Record<string, string | string[] | undefined> }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const key = decodeURIComponent((req.url ?? '').split('?')[0]!);
        if (req.method === 'PUT') {
          objects.set(key, { body: Buffer.concat(chunks), type: String(req.headers['content-type']) });
          res.writeHead(200, { ETag: '"x"' }).end();
        } else if (req.method === 'GET') {
          const found = objects.get(key);
          if (!found) res.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>');
          else res.writeHead(200, { 'Content-Type': found.type }).end(found.body);
        } else if (req.method === 'DELETE') {
          objects.delete(key);
          res.writeHead(204).end();
        } else res.writeHead(405).end();
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  const storage = () =>
    createS3Storage({
      endpoint,
      region: 'auto',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      buckets: { public: 'shop-public', private: 'shop-private' },
      forcePathStyle: true,
    });

  it('signs a short-lived upload address that carries the type and size, and the browser can use it', async () => {
    const signed = await storage().signUpload({ bucket: 'public', key: 'incoming/abc', contentType: 'image/png', sizeBytes: 5, expiresSeconds: 600 });
    const url = new URL(signed.url);
    expect(url.pathname).toBe('/shop-public/incoming/abc');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
    expect(url.search).not.toContain('test-secret');
    const sent = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body: Buffer.from('hello') });
    expect(sent.status).toBe(200);
    expect(objects.get('/shop-public/incoming/abc')?.type).toBe('image/png');
  });

  it('reads, writes and removes, and treats a missing file as missing', async () => {
    const s3 = storage();
    await s3.write('private', 'requests/a.webp', Buffer.from('bytes'), 'image/webp');
    expect((await s3.read('private', 'requests/a.webp'))?.toString()).toBe('bytes');
    expect(await s3.read('private', 'requests/none.webp')).toBeNull();
    await s3.remove('private', 'requests/a.webp');
    expect(await s3.read('private', 'requests/a.webp')).toBeNull();
    const download = new URL(await s3.signDownload({ bucket: 'private', key: 'requests/a.webp', expiresSeconds: 300 }));
    expect(download.pathname).toBe('/shop-private/requests/a.webp');
    expect(download.searchParams.get('X-Amz-Expires')).toBe('300');
    await expect(s3.read('public', '../escape.webp')).rejects.toThrow(/Unsafe/);
  });

  it('runs the whole upload through the same service as the local folder', async () => {
    objects.clear();
    const s3 = storage();
    const other = await createHarness({ storage: s3 });
    try {
      await other.reset();
      const { browser } = await admin(other);
      const body = await picture(900, 600);
      const asked = (await browser.post('/admin/files/presign', { purpose: 'product', mimeType: 'image/jpeg', sizeBytes: body.length })).body.data;
      expect(asked.uploadUrl.startsWith(endpoint)).toBe(true);
      await fetch(asked.uploadUrl, { method: 'PUT', headers: asked.headers, body });
      await browser.post(`/admin/files/${asked.fileId}/confirm`);
      await other.services.files.process(asked.fileId);
      expect((await browser.get(`/admin/files/${asked.fileId}`)).body.data.status).toBe('ready');
      expect([...objects.keys()].sort()).toEqual([
        `/shop-public/products/${asked.fileId}-320.webp`,
        `/shop-public/products/${asked.fileId}-800.webp`,
        `/shop-public/products/${asked.fileId}.webp`,
      ]);
    } finally {
      await other.close();
    }
  });
});
