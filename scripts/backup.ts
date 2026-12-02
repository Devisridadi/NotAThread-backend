// Backs the database up now, into the private file store (the same job the worker runs every night).
//   npm run db:backup
//   npm run db:backup -- --folder D:\nat-backup    also copy the dump and every stored file into a folder
//                                                  on this computer (keep one such copy off the host)
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildServices } from '../src/composition-root';
import { BACKUP_PREFIX, fetchBackup } from '../src/core/backup/backup';
import { loadEnv } from '../src/core/config/env';
import { runScript } from './run-script';

await runScript(async () => {
  const { values } = parseArgs({ options: { folder: { type: 'string' } } });
  const services = buildServices(loadEnv(), 'script');
  try {
    const result = await services.backUp();
    console.log(`Backed up to ${result.key} (${Math.ceil(result.bytes / 1024)} KB). Old copies removed: ${result.removed}.`);
    if (!values.folder) return;
    const folder = resolve(values.folder);
    await mkdir(folder, { recursive: true });
    await fetchBackup(services.storage, result.key, join(folder, 'database.dump'));
    let files = 0;
    for (const bucket of ['public', 'private'] as const) {
      for (const key of await services.storage.list(bucket, '')) {
        if (key.startsWith(BACKUP_PREFIX) || key.startsWith('incoming/')) continue;
        const body = await services.storage.read(bucket, key);
        if (!body) continue;
        const target = join(folder, 'files', bucket, key);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, body);
        files += 1;
      }
    }
    console.log(`Full copy in ${folder}: database.dump and ${files} files. It holds personal data: keep it private.`);
  } finally {
    await services.close();
  }
});
