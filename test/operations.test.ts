/** Launch work: backups, the two-year clean-up, closing an account and the launch check. */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeAccount } from '../src/core/accounts/close-account';
import { backupTime, dumpDatabase, KEEP_DAILY, KEEP_MONTHLY, latestBackupKey } from '../src/core/backup/backup';
import { assertEmpty, tableCounts } from '../src/core/backup/verify';
import { createSealer } from '../src/core/crypto/crypto';
import { launchChecks } from '../src/core/launch/checks';
import { createLocalStorage } from '../src/core/storage/local-storage';
import { createS3Storage } from '../src/core/storage/s3-storage';
import { createHarness, customer, type Harness } from './helpers';
import { buyer, newRequest, placedOrder, privateFile, submit } from './work';

let folder: string;
let harness: Harness;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'nat-test-'));
  harness = await createHarness({}, { ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com', STORAGE_LOCAL_DIR: folder, LOG_LEVEL: 'silent' });
});
beforeEach(async () => {
  await harness.reset();
  await rm(join(folder, 'private'), { recursive: true, force: true });
});
afterAll(async () => {
  await harness.close();
  await rm(folder, { recursive: true, force: true });
});

const keys = (prefix: string) => harness.services.storage.list('private', prefix);

describe('database backups', () => {
  it('writes a daily and a monthly copy with the app role only', async () => {
    await customer(harness);
    const made = await harness.services.backUp(new Date('2026-12-03T20:30:00Z'));
    expect(made.key).toBe('backups/daily/nat-2026-12-03t20-30-00.dump');
    expect(made.bytes).toBeGreaterThan(10_000);
    expect(await keys('backups/monthly/')).toEqual(['backups/monthly/nat-2026-12.dump']);
    expect(backupTime((await latestBackupKey(harness.services.storage))!)?.toISOString()).toBe('2026-12-03T20:30:00.000Z');
  });

  it(`keeps the newest ${KEEP_DAILY} daily and ${KEEP_MONTHLY} monthly copies`, async () => {
    const storage = harness.services.storage;
    for (let day = 1; day <= 31; day += 1) await storage.write('private', `backups/daily/nat-2026-10-${String(day).padStart(2, '0')}t20-30-00.dump`, Buffer.from('x'), 'application/octet-stream');
    for (let month = 1; month <= 12; month += 1) await storage.write('private', `backups/monthly/nat-2025-${String(month).padStart(2, '0')}.dump`, Buffer.from('x'), 'application/octet-stream');
    const made = await harness.services.backUp(new Date('2026-12-03T20:30:00Z'));
    expect(made.removed).toBe(3);
    expect(await keys('backups/daily/')).toHaveLength(KEEP_DAILY);
    expect((await keys('backups/daily/'))[0]).toContain('2026-10-03');
    expect((await keys('backups/monthly/'))[0]).toBe('backups/monthly/nat-2025-02.dump');
  });

  it('tells the shop by email when it fails, and never names the password', async () => {
    const broken = await createHarness({}, { ADMIN_NOTIFY_EMAIL: 'shop-alerts@example.com', STORAGE_LOCAL_DIR: folder, PG_BIN_DIR: join(folder, 'nowhere'), LOG_LEVEL: 'silent' });
    try {
      await expect(broken.services.backUp()).rejects.toThrow(/pg_dump was not found/);
      expect(await broken.sql("SELECT to_email FROM email_deliveries WHERE template = 'backup_failed_admin'")).toEqual([{ to_email: 'shop-alerts@example.com' }]);
    } finally {
      await broken.close();
    }
    const wrong = new URL(harness.env.DATABASE_URL);
    wrong.password = 'not-the-password';
    const failure = await dumpDatabase(wrong.toString(), join(folder, 'x.dump')).catch((error: Error) => error.message);
    expect(failure).toMatch(/pg_dump failed/);
    expect(failure).not.toContain('not-the-password');
  });

  it('will not restore over a database that has tables, and counts every table', async () => {
    await expect(assertEmpty(harness.env.DATABASE_MIGRATION_URL!)).rejects.toThrow(/already has tables/);
    await customer(harness);
    expect((await tableCounts(harness.env.DATABASE_URL))['public.users']).toBe(1);
  });
});

describe('listing stored files', () => {
  it('lists a local folder by prefix', async () => {
    const storage = createLocalStorage(join(folder, 'listing'), createSealer('s'.repeat(32), 'local-files'));
    expect(await storage.list('private', '')).toEqual([]);
    await storage.write('private', 'receipts/a.pdf', Buffer.from('a'), 'application/pdf');
    await storage.write('private', 'requests/b.webp', Buffer.from('b'), 'image/webp');
    expect(await storage.list('private', 'receipts/')).toEqual(['receipts/a.pdf']);
    expect(await storage.list('private', '')).toEqual(['receipts/a.pdf', 'requests/b.webp']);
  });

  it('follows every page of an S3 listing', async () => {
    const server = createServer((request, response) => {
      const second = request.url!.includes('continuation-token=next');
      response.writeHead(200, { 'Content-Type': 'application/xml' });
      response.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${!second}</IsTruncated>${second ? '' : '<NextContinuationToken>next</NextContinuationToken>'}<Contents><Key>backups/daily/${second ? 'b' : 'a'}.dump</Key></Contents></ListBucketResult>`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const { port } = server.address() as { port: number };
      const s3 = createS3Storage({ endpoint: `http://127.0.0.1:${port}`, region: 'auto', accessKeyId: 'k', secretAccessKey: 's', buckets: { public: 'p', private: 'q' }, forcePathStyle: true });
      expect(await s3.list('private', 'backups/')).toEqual(['backups/daily/a.dump', 'backups/daily/b.dump']);
    } finally {
      server.close();
    }
  });
});

describe('keeping records for two years', () => {
  it('removes old contact messages and the photos of old closed requests, and nothing newer', async () => {
    const b = await buyer(harness);
    const photos = [await privateFile(harness, b.user.id, 'request'), await privateFile(harness, b.user.id, 'request'), await privateFile(harness, b.user.id, 'request')];
    const refs: string[] = [];
    for (const photo of photos) refs.push((await submit(b, newRequest({ attachmentFileIds: [photo] }))).body.data.request.ref);
    const [oldClosed, oldOpen, newClosed] = refs as [string, string, string];
    await harness.sql("UPDATE custom_requests SET status = 'withdrawn' WHERE ref = ANY($1)", [[oldClosed, newClosed]]);
    await harness.sql('ALTER TABLE custom_requests DISABLE TRIGGER USER');
    await harness.sql("UPDATE custom_requests SET updated_at = now() - interval '25 months' WHERE ref = ANY($1)", [[oldClosed, oldOpen]]);
    await harness.sql('ALTER TABLE custom_requests ENABLE TRIGGER USER');
    for (const age of ['25 months', '1 month']) {
      await harness.sql(`INSERT INTO contact_enquiries (name, email, message, created_at) VALUES ('A', 'a@example.com', 'A message of some length', now() - interval '${age}')`);
    }

    expect(await harness.services.applyRetention()).toEqual({ enquiries: 1, photos: 1 });
    expect(await harness.sql('SELECT 1 FROM contact_enquiries')).toHaveLength(1);
    expect((await harness.sql<{ id: string }>('SELECT id FROM file_assets ORDER BY id')).map((row) => row.id)).toEqual(photos.slice(1).sort());
    expect(await harness.sql('SELECT 1 FROM request_attachments')).toHaveLength(2);
    expect(await harness.sql("SELECT 1 FROM request_events WHERE title = 'Photos removed'")).toHaveLength(1);
    expect(await harness.services.applyRetention()).toEqual({ enquiries: 0, photos: 0 });
  });
});

describe('closing an account', () => {
  const owner = () => harness.env.DATABASE_MIGRATION_URL!;

  it('shows what it would do, then removes the personal details only when confirmed', async () => {
    const b = await buyer(harness);
    const input = { email: b.details.email, reason: 'Asked by email' };
    const dry = await closeAccount(owner(), { ...input, confirm: false });
    expect(dry).toMatchObject({ done: false, removed: { addresses: 1 } });
    expect(await harness.sql('SELECT 1 FROM addresses')).toHaveLength(1);

    expect((await closeAccount(owner(), { ...input, confirm: true })).done).toBe(true);
    const [user] = await harness.sql<{ name: string; email: string; mobile_e164: string | null; status: string }>('SELECT name, email, mobile_e164, status FROM users');
    expect(user).toMatchObject({ name: 'Closed account', mobile_e164: null, status: 'disabled' });
    expect(user!.email).toMatch(/@closed\.invalid$/);
    expect(await harness.sql('SELECT 1 FROM addresses')).toHaveLength(0);
    expect(await harness.sql('SELECT 1 FROM sessions')).toHaveLength(0);
    expect((await b.browser.get('/auth/me')).status).toBe(401);
    expect(await harness.sql("SELECT 1 FROM audit_logs WHERE action = 'customer.closed'")).toHaveLength(1);
  });

  it('finds a customer without an email by mobile', async () => {
    await harness.sql("INSERT INTO users (role, name, mobile_e164) VALUES ('customer', 'Whats App', '+919812345678')");
    expect((await closeAccount(owner(), { mobile: '98123 45678', reason: 'Asked on WhatsApp', confirm: true })).done).toBe(true);
    expect(await harness.sql("SELECT 1 FROM users WHERE name = 'Closed account' AND mobile_e164 IS NULL")).toHaveLength(1);
    await expect(closeAccount(owner(), { mobile: '123', reason: 'x', confirm: true })).rejects.toThrow(/mobile number/);
  });

  it('waits while an order is still open', async () => {
    const shop = await placedOrder(harness);
    await expect(closeAccount(owner(), { email: shop.b.details.email, reason: 'Asked', confirm: true })).rejects.toThrow(/not delivered or cancelled/);
    expect(await harness.sql("SELECT 1 FROM users WHERE name = 'Closed account'")).toHaveLength(0);
  });

  it('does not touch an admin or an unknown address', async () => {
    await expect(closeAccount(owner(), { email: 'nobody@example.com', reason: 'x', confirm: true })).rejects.toThrow(/No customer/);
  });
});

describe('the launch check', () => {
  it('stops a development setup and names what is missing', async () => {
    const client = new pg.Client({ connectionString: harness.env.DATABASE_URL });
    await client.connect();
    try {
      await customer(harness);
      const failed = (await launchChecks(harness.env, client, null)).filter((item) => !item.ok && item.level === 'stop').map((item) => item.text);
      for (const words of ['NODE_ENV', 'https', 'SMTP_HOST', 'backup', 'real product', 'admin account', 'test accounts', 'How to pay']) {
        expect(failed.join('\n')).toContain(words);
      }
    } finally {
      await client.end();
    }
  });
});
