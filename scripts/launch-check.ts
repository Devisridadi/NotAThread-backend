// Says what still stands between this setup and a public launch. Run it with the production settings.
//   npm run launch:check
// It only reads. It ends with an error while anything marked STOP remains.
import pg from 'pg';
import { buildServices } from '../src/composition-root';
import { backupTime, latestBackupKey } from '../src/core/backup/backup';
import { loadEnv } from '../src/core/config/env';
import { launchChecks } from '../src/core/launch/checks';
import { runScript } from './run-script';

await runScript(async () => {
  const env = loadEnv();
  const services = buildServices(env, 'script');
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  try {
    await client.connect();
    const latest = await latestBackupKey(services.storage);
    const results = await launchChecks(env, client, latest ? backupTime(latest) : null);
    for (const item of results) console.log(`${item.ok ? 'ok  ' : item.level === 'stop' ? 'STOP' : 'warn'}  ${item.text}`);
    const stops = results.filter((item) => !item.ok && item.level === 'stop').length;
    console.log(stops === 0 ? 'Nothing blocks the launch here. Follow docs/launch.md for the rest.' : `${stops} things must be fixed before launch.`);
    if (stops > 0) process.exitCode = 1;
  } finally {
    await client.end();
    await services.close();
  }
});
