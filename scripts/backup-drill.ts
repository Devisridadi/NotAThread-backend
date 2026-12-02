// The restore drill (PRD 15): back up, restore into a new empty database, compare, then throw it away.
//   npm run db:drill
// Locally the scratch database is made with the portable PostgreSQL's superuser. Elsewhere give
// RESTORE_DATABASE_URL (the owner role of an empty database); it is left in place for you to remove.
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { buildServices } from '../src/composition-root';
import { fetchBackup, restoreDatabase } from '../src/core/backup/backup';
import { assertEmpty, readyFiles, tableCounts } from '../src/core/backup/verify';
import { loadEnv } from '../src/core/config/env';
import { runMigrations } from '../src/core/db/migrate';
import { runScript } from './run-script';

const SCRATCH = 'nat_restore_drill';

async function localScratch(ownerUrl: string): Promise<{ url: string; drop(): Promise<void> }> {
  const owner = new URL(ownerUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(owner.hostname)) throw new Error('Set RESTORE_DATABASE_URL to an empty database.');
  const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const passwordFile = resolve(process.env.NAT_POSTGRES_DIR ?? join(repo, '..', '_postgres'), 'superuser-password.txt');
  if (!existsSync(passwordFile)) throw new Error('Superuser password not found. Set RESTORE_DATABASE_URL to an empty database.');
  const admin = `postgres://postgres:${encodeURIComponent(readFileSync(passwordFile, 'utf8').trim())}@${owner.host}/postgres`;
  const run = async (statement: string) => {
    const client = new pg.Client({ connectionString: admin });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await run(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await run(`CREATE DATABASE ${SCRATCH} OWNER ${decodeURIComponent(owner.username)} TEMPLATE template0 ENCODING 'UTF8'`);
  await run(`GRANT CONNECT ON DATABASE ${SCRATCH} TO PUBLIC`);
  const url = new URL(ownerUrl);
  url.pathname = `/${SCRATCH}`;
  return { url: url.toString(), drop: () => run(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`) };
}

await runScript(async () => {
  const env = loadEnv();
  const given = process.env.RESTORE_DATABASE_URL;
  if (!given && !env.DATABASE_MIGRATION_URL) throw new Error('Set DATABASE_MIGRATION_URL, or RESTORE_DATABASE_URL.');
  const started = Date.now();
  const services = buildServices(env, 'script');
  const folder = await mkdtemp(join(tmpdir(), 'nat-drill-'));
  let scratch: { url: string; drop(): Promise<void> } | undefined;
  try {
    const before = await tableCounts(env.DATABASE_URL);
    const backup = await services.backUp();
    const file = join(folder, 'database.dump');
    await fetchBackup(services.storage, backup.key, file);
    scratch = given ? { url: given, drop: async () => undefined } : await localScratch(env.DATABASE_MIGRATION_URL!);
    await assertEmpty(scratch.url);
    await restoreDatabase(scratch.url, file, env.PG_BIN_DIR);
    await runMigrations(scratch.url, env.DATABASE_URL);
    const after = await tableCounts(scratch.url);
    // The backup itself may queue nothing, but a running app can add rows meanwhile: those are shown.
    const different = Object.keys({ ...before, ...after }).filter((name) => (after[name] ?? -1) < (before[name] ?? 0));
    const files = await readyFiles(scratch.url);
    const stored = { public: new Set(await services.storage.list('public', '')), private: new Set(await services.storage.list('private', '')) };
    const missing = files.filter((item) => !stored[item.bucket].has(item.key));

    const rows = Object.values(after).reduce((sum, value) => sum + value, 0);
    console.log(`Backup ${backup.key}: ${Math.ceil(backup.bytes / 1024)} KB`);
    console.log(`Restored ${Object.keys(after).length} tables, ${rows} rows, in ${Math.round((Date.now() - started) / 1000)} s.`);
    console.log(`Ready files named in the database: ${files.length}; missing from the file store: ${missing.length}.`);
    if (different.length > 0) {
      for (const name of different) console.log(`  ${name}: ${before[name] ?? 0} before, ${after[name] ?? 'missing'} after`);
      throw new Error('The restored database has fewer records than the original. The drill failed.');
    }
    console.log('Restore drill passed: every table came back with all its rows.');
  } finally {
    await scratch?.drop();
    await rm(folder, { recursive: true, force: true });
    await services.close();
  }
});
