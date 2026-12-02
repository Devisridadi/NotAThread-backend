// Restores a backup into an EMPTY database (docs/backups.md). It never overwrites tables that exist.
//   RESTORE_DATABASE_URL  the owner role of the empty database
//   npm run db:restore -- --from latest                     the newest backup in the file store
//   npm run db:restore -- --from backups/daily/nat-....dump  one backup in the file store
//   npm run db:restore -- --from D:\nat-backup\database.dump a dump on this computer
//   add --files D:\nat-backup\files                          to put the copied files back into the store
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { buildServices } from '../src/composition-root';
import { BACKUP_PREFIX, fetchBackup, latestBackupKey, restoreDatabase } from '../src/core/backup/backup';
import { loadEnv } from '../src/core/config/env';
import { assertEmpty } from '../src/core/backup/verify';
import { runMigrations } from '../src/core/db/migrate';
import { runScript } from './run-script';

const MIME: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };

await runScript(async () => {
  const { values } = parseArgs({ options: { from: { type: 'string' }, files: { type: 'string' } } });
  if (!values.from) throw new Error('Say what to restore: --from latest, a stored key, or a dump file.');
  const target = process.env.RESTORE_DATABASE_URL;
  if (!target) throw new Error('Set RESTORE_DATABASE_URL to the owner role of an empty database.');
  const env = loadEnv();
  await assertEmpty(target);

  const services = buildServices(env, 'script');
  const folder = await mkdtemp(join(tmpdir(), 'nat-restore-'));
  try {
    let file = resolve(values.from);
    if (values.from === 'latest' || values.from.startsWith(BACKUP_PREFIX)) {
      const key = values.from === 'latest' ? await latestBackupKey(services.storage) : values.from;
      if (!key) throw new Error('The file store holds no backup.');
      file = join(folder, 'database.dump');
      await fetchBackup(services.storage, key, file);
      console.log(`Restoring ${key}`);
    } else if (!existsSync(file)) throw new Error(`There is no file at ${file}.`);

    await restoreDatabase(target, file, env.PG_BIN_DIR);
    // Gives the app role its rights and applies any newer migrations.
    await runMigrations(target, env.DATABASE_URL);
    console.log('The database is restored.');

    if (values.files) {
      let count = 0;
      for (const bucket of ['public', 'private'] as const) {
        const base = resolve(values.files, bucket);
        if (!existsSync(base)) continue;
        for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          const path = join(entry.parentPath, entry.name);
          const key = relative(base, path).split(sep).join('/');
          await services.storage.write(bucket, key, await readFile(path), MIME[key.split('.').pop() ?? ''] ?? 'application/octet-stream');
          count += 1;
        }
      }
      console.log(`Files put back: ${count}.`);
    }
    console.log('Now point DATABASE_URL at this database and restart the API and the worker.');
  } finally {
    await rm(folder, { recursive: true, force: true });
    await services.close();
  }
});
