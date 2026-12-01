import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { runMigrations } from '../src/core/db/migrate';

/** Brings the test database up to date once, before any test. */
export default async function setup() {
  const file = fileURLToPath(new URL('../.env.test', import.meta.url));
  if (!existsSync(file)) throw new Error('.env.test is missing. Run: npm run env:init && npm run db:setup');
  const env = parseEnv(readFileSync(file, 'utf8')) as Record<string, string>;
  const owner = env.DATABASE_MIGRATION_URL;
  const app = env.DATABASE_URL;
  if (!owner || !app) throw new Error('.env.test needs DATABASE_URL and DATABASE_MIGRATION_URL.');
  // Tests empty every table: never let that happen to another database.
  for (const address of [owner, app]) {
    if (!new URL(address).pathname.endsWith('_test')) throw new Error('The test database name must end in _test.');
  }
  await runMigrations(owner, app);
}
